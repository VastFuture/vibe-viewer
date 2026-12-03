import http from "node:http";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { buildTree, readMarkdownFile, isMarkdownPath, isSubpath, DEFAULT_EXTENSIONS, normalizeExtensions } from "./api.js";
import { createWatcher } from "./watcher.js";
import { D2RenderError, renderD2, stopD2Renders, validateD2Source } from "./d2.js";

interface ServerOpts {
  rootAbs: string;
  extensions?: string[];
  d2Renderer?: (code: string) => Promise<string>;
}

export async function startServer({ rootAbs, extensions, d2Renderer = renderD2 }: ServerOpts) {
  const rootNorm = path.resolve(rootAbs);
  let exts = extensions?.length ? normalizeExtensions(extensions) : [...DEFAULT_EXTENSIONS];

  const distDir = path.dirname(fileURLToPath(import.meta.url));
  const publicDir = path.join(distDir, "public");

  const app = express();
  app.use(express.json({ limit: "150kb" }));
  const server = http.createServer(app);

  const sockets = new Set<import("node:net").Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  const wss = new WebSocketServer({ server, path: "/ws" });
  const clients = new Set<WebSocket>();

  function broadcast(msg: Record<string, unknown>) {
    const s = JSON.stringify(msg);
    console.log(`[ws] broadcast ${msg.type} → ${clients.size} clients`);
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(s);
    }
  }

  wss.on("connection", (ws) => {
    clients.add(ws);
    console.log(`[ws] client connected (${clients.size} total)`);
    ws.on("close", () => {
      clients.delete(ws);
      console.log(`[ws] client disconnected (${clients.size} remaining)`);
    });
  });

  const watcher = createWatcher({ rootAbs: rootNorm, extensions: exts, broadcast });

  app.get("/api/config", (_req, res) => {
    res.json({
      rootAbs: rootNorm,
      rootName: path.basename(rootNorm),
      extensions: exts,
    });
  });

  app.post("/api/config", (req, res) => {
    const rawExts = req.body?.extensions;
    if (rawExts) {
      exts = normalizeExtensions(rawExts);
      watcher.setExtensions(exts);
      broadcast({ type: "tree-changed" });
    }
    res.json({
      rootAbs: rootNorm,
      rootName: path.basename(rootNorm),
      extensions: exts,
    });
  });

  app.get("/api/tree", async (_req, res) => {
    try {
      const tree = await buildTree(rootNorm, exts);
      res.json(tree);
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.get("/api/file", async (req, res) => {
    const p = String(req.query.path ?? "");
    if (!p) return res.status(400).json({ error: "缺少 path 参数" });

    const absPath = path.resolve(p);
    if (!isMarkdownPath(absPath, exts))
      return res.status(400).json({ error: "不支持的文件格式" });

    try {
      const file = await readMarkdownFile(absPath, rootNorm, exts);
      watcher.addFile(absPath);
      res.json(file);
    } catch (err) {
      res.status(404).json({ error: String(err) });
    }
  });

  app.post("/api/save-canvas", async (req, res) => {
    const p = String(req.body?.path ?? "");
    const content = req.body?.content;
    if (!p || typeof content !== "string") {
      return res.status(400).json({ error: "缺少 path 或 content" });
    }
    const absPath = path.resolve(p);
    if (!absPath.toLowerCase().endsWith(".canvas")) {
      return res.status(400).json({ error: "只允许保存 .canvas 文件" });
    }
    if (!isSubpath(rootNorm, absPath)) {
      return res.status(403).json({ error: "path 不在根目录内" });
    }
    try {
      await fs.writeFile(absPath, content, "utf8");
      watcher.addFile(absPath);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.post("/api/render/d2", async (req, res) => {
    try {
      const code = validateD2Source(req.body?.code);
      const svg = await d2Renderer(code);
      res.json({ svg });
    } catch (err) {
      const statusCode = err instanceof D2RenderError
        ? err.statusCode
        : typeof (err as { statusCode?: unknown })?.statusCode === "number"
          ? (err as { statusCode: number }).statusCode
          : 500;
      const message = err instanceof Error ? err.message : String(err);
      res.status(statusCode).json({ error: message });
    }
  });

  app.get("/raw", async (req, res) => {
    const p = String(req.query.path ?? "");
    if (!p) return res.status(400).send("缺少 path 参数");

    const absPath = path.resolve(p);
    if (!path.isAbsolute(absPath)) return res.status(400).send("path 必须是绝对路径");

    try {
      await fs.access(absPath);
    } catch {
      return res.status(404).send("文件不存在");
    }

    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(absPath);
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    const status = Number((err as { status?: unknown })?.status);
    if (status === 413) {
      res.status(413).json({ error: "请求体过大" });
      return;
    }
    next(err);
  });

  app.use(express.static(publicDir));
  app.get(/.*/, (_req, res) => {
    res.sendFile(path.join(publicDir, "index.html"));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    port,
    async close() {
      stopD2Renders();
      await watcher.close();
      try { wss.close(); } catch {}
      for (const ws of clients) {
        try { ws.terminate(); } catch {}
      }
      clients.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const s of sockets) {
          try { s.destroy(); } catch {}
        }
      });
    },
  };
}
