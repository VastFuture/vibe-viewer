#!/usr/bin/env node
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import { startServer } from "../dist/server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootAbs = path.resolve(__dirname, "..");

console.log("--- Running vibeview integration self-tests ---");

const d2Renderer = async (code) => {
  if (code === "missing") throw Object.assign(new Error("D2 CLI 未安装"), { statusCode: 503 });
  if (code === "bad") throw Object.assign(new Error("syntax error"), { statusCode: 422 });
  return `<svg data-source="${code}"></svg>`;
};

const { port, close } = await startServer({ rootAbs, d2Renderer });
const baseUrl = `http://127.0.0.1:${port}`;

try {
  // Test 1: /api/config GET
  const configRes = await fetch(`${baseUrl}/api/config`);
  assert.equal(configRes.status, 200, "/api/config should return 200");
  const config = await configRes.json();
  assert.ok(Array.isArray(config.extensions), "extensions should be array");
  assert.ok(config.extensions.includes(".md"), "extensions should include .md");
  assert.ok(config.extensions.includes(".html"), "extensions should include .html");
  assert.ok(config.extensions.includes(".png"), "extensions should include .png");
  assert.ok(config.extensions.includes(".canvas"), "extensions should include .canvas");
  console.log("✓ Test 1 passed: /api/config returned valid defaults (including .html and .png)");

  // Test 2: /api/tree GET includes markdown, png, svg
  const treeRes = await fetch(`${baseUrl}/api/tree`);
  assert.equal(treeRes.status, 200, "/api/tree should return 200");
  const tree = await treeRes.json();
  assert.equal(tree.rootAbs, rootAbs);
  
  function findItem(items, name) {
    for (const it of items) {
      if (it.name === name) return it;
      if (it.children) {
        const sub = findItem(it.children, name);
        if (sub) return sub;
      }
    }
    return null;
  }

  const mdItem = findItem(tree.items, "README.md");
  assert.ok(mdItem, "Tree should contain README.md");
  const pngItem = findItem(tree.items, "roadmap-timeline.png");
  assert.ok(pngItem, "Tree should contain roadmap-timeline.png");
  console.log("✓ Test 2 passed: /api/tree successfully listed markdown and image files");

  // Test 3: /api/file GET for Markdown file
  const mdFileRes = await fetch(`${baseUrl}/api/file?path=${encodeURIComponent(mdItem.absPath)}`);
  assert.equal(mdFileRes.status, 200);
  const mdFile = await mdFileRes.json();
  assert.equal(mdFile.fileType, "markdown");
  assert.ok(mdFile.content.length > 0, "Markdown content should not be empty");
  console.log("✓ Test 3 passed: /api/file correctly identified and read Markdown file");

  // Test 4: /api/file GET for Image file
  const imgFileRes = await fetch(`${baseUrl}/api/file?path=${encodeURIComponent(pngItem.absPath)}`);
  assert.equal(imgFileRes.status, 200);
  const imgFile = await imgFileRes.json();
  assert.equal(imgFile.fileType, "image");
  assert.equal(imgFile.content, "", "Image file should not return utf8 string content");
  assert.ok(imgFile.size > 0, "Image size should be > 0");
  console.log("✓ Test 4 passed: /api/file correctly handled Image file without memory bloat");

  // Test 5: /raw endpoint for image
  const rawRes = await fetch(`${baseUrl}/raw?path=${encodeURIComponent(pngItem.absPath)}`);
  assert.equal(rawRes.status, 200);
  const rawBlob = await rawRes.blob();
  assert.ok(rawBlob.size > 0);
  console.log("✓ Test 5 passed: /raw endpoint streamed image data correctly");

  // Test 6: Create a temp HTML file and test reading it
  const tempHtmlPath = path.join(rootAbs, "temp_test_preview.html");
  await fs.writeFile(tempHtmlPath, "<!doctype html><h1>Test HTML</h1>", "utf8");
  try {
    const htmlFileRes = await fetch(`${baseUrl}/api/file?path=${encodeURIComponent(tempHtmlPath)}`);
    assert.equal(htmlFileRes.status, 200);
    const htmlFile = await htmlFileRes.json();
    assert.equal(htmlFile.fileType, "html");
    assert.ok(htmlFile.content.includes("Test HTML"));
    console.log("✓ Test 6 passed: HTML file detected and read with fileType='html'");
  } finally {
    await fs.unlink(tempHtmlPath).catch(() => {});
  }

  // Test 7: JSON Canvas file type + save endpoint
  const tempCanvasPath = path.join(rootAbs, "temp_test_board.canvas");
  const board = {
    nodes: [{ id: "a", type: "text", x: 0, y: 0, width: 200, height: 100, text: "hello" }],
    edges: [],
  };
  await fs.writeFile(tempCanvasPath, JSON.stringify(board, null, "\t"), "utf8");
  try {
    const cfRes = await fetch(`${baseUrl}/api/file?path=${encodeURIComponent(tempCanvasPath)}`);
    assert.equal(cfRes.status, 200);
    const cfBody = await cfRes.json();
    assert.equal(cfBody.fileType, "canvas");
    assert.ok(cfBody.content.includes("hello"));

    const modified = { ...board, nodes: [{ ...board.nodes[0], x: 42 }] };
    const saveRes = await fetch(`${baseUrl}/api/save-canvas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: tempCanvasPath, content: JSON.stringify(modified, null, "\t") }),
    });
    assert.equal(saveRes.status, 200, "save-canvas should succeed for valid canvas path");
    const savedText = await fs.readFile(tempCanvasPath, "utf8");
    assert.ok(savedText.includes("42"), "save-canvas should write new content");

    const outsideRes = await fetch(`${baseUrl}/api/save-canvas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: path.join(rootAbs, "..", "evil.canvas"), content: "{}" }),
    });
    assert.equal(outsideRes.status, 403, "save-canvas must reject paths outside root");

    const wrongExtRes = await fetch(`${baseUrl}/api/save-canvas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: tempCanvasPath.replace(".canvas", ".md"), content: "{}" }),
    });
    assert.equal(wrongExtRes.status, 400, "save-canvas must reject non-canvas extensions");
    console.log("✓ Test 7 passed: .canvas detected as fileType='canvas' and save endpoint validates path + extension");
  } finally {
    await fs.unlink(tempCanvasPath).catch(() => {});
  }

  // Test 8: /api/config POST dynamic extension update
  const updateRes = await fetch(`${baseUrl}/api/config`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ extensions: ".md, .customext" }),
  });
  assert.equal(updateRes.status, 200);
  const updatedConfig = await updateRes.json();
  assert.ok(updatedConfig.extensions.includes(".customext"));
  assert.ok(!updatedConfig.extensions.includes(".html"), "HTML should be excluded after narrowing down extensions");
  console.log("✓ Test 8 passed: /api/config POST dynamically updated extensions");

  // Test 9: D2 rendering endpoint
  const d2Res = await fetch(`${baseUrl}/api/render/d2`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: "x -> y" }),
  });
  assert.equal(d2Res.status, 200);
  const d2Body = await d2Res.json();
  assert.ok(d2Body.svg.includes("<svg"));

  const importRes = await fetch(`${baseUrl}/api/render/d2`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: "x: @import" }),
  });
  assert.equal(importRes.status, 400, "D2 imports must be rejected");

  const spreadImportRes = await fetch(`${baseUrl}/api/render/d2`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: "x: { ...@shared }" }),
  });
  assert.equal(spreadImportRes.status, 400, "D2 spread imports must be rejected");

  const compactImportRes = await fetch(`${baseUrl}/api/render/d2`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: "x;@secret" }),
  });
  assert.equal(compactImportRes.status, 400, "D2 compact imports must be rejected");

  const oversizedRes = await fetch(`${baseUrl}/api/render/d2`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: "x".repeat(101 * 1024) }),
  });
  assert.equal(oversizedRes.status, 413, "D2 source over 100 KB must be rejected");

  const missingRes = await fetch(`${baseUrl}/api/render/d2`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: "missing" }),
  });
  assert.equal(missingRes.status, 503);
  console.log("✓ Test 9 passed: /api/render/d2 validates input and maps renderer errors");

  // Test 10: excess D2 renders wait instead of failing with 429
  const fakeBinDir = await fs.mkdtemp(path.join(os.tmpdir(), "vibeview-d2-bin-"));
  const fakeD2Path = path.join(fakeBinDir, "d2");
  const startLogPath = path.join(fakeBinDir, "started.log");
  const releasePath = path.join(fakeBinDir, "release");
  const originalPath = process.env.PATH;
  let queuedServer;
  try {
    await fs.writeFile(fakeD2Path, `#!/usr/bin/env node
const fs = require("node:fs");
let code = "";
process.stdin.on("data", chunk => code += chunk);
process.stdin.on("end", () => {
  fs.appendFileSync(process.env.FAKE_D2_START_LOG, code + "\\n");
  const timer = setInterval(() => {
    if (!fs.existsSync(process.env.FAKE_D2_RELEASE)) return;
    clearInterval(timer);
    process.stdout.write("<svg></svg>");
  }, 10);
});
`, { mode: 0o755 });
    process.env.PATH = `${fakeBinDir}${path.delimiter}${originalPath ?? ""}`;
    process.env.FAKE_D2_START_LOG = startLogPath;
    process.env.FAKE_D2_RELEASE = releasePath;
    queuedServer = await startServer({ rootAbs });
    const queuedBaseUrl = `http://127.0.0.1:${queuedServer.port}`;
    const responsePromise = Promise.all(Array.from({ length: 6 }, (_, index) =>
      fetch(`${queuedBaseUrl}/api/render/d2`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: `x${index} -> y${index}` }),
      })
    ));

    const deadline = Date.now() + 5_000;
    let started = [];
    while (Date.now() < deadline) {
      const log = await fs.readFile(startLogPath, "utf8").catch(() => "");
      started = log.trim().split("\n").filter(Boolean);
      if (started.length === 4) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(started.length, 4, "only four D2 processes may run concurrently");
    await new Promise(resolve => setTimeout(resolve, 100));
    const stillStarted = (await fs.readFile(startLogPath, "utf8")).trim().split("\n").filter(Boolean);
    assert.equal(stillStarted.length, 4, "excess D2 renders must remain queued");

    await fs.writeFile(releasePath, "");
    const responses = await responsePromise;
    assert.deepEqual(responses.map((response) => response.status), Array(6).fill(200));
    console.log("✓ Test 10 passed: excess D2 renders wait for an available process slot");
  } finally {
    await queuedServer?.close();
    process.env.PATH = originalPath;
    delete process.env.FAKE_D2_START_LOG;
    delete process.env.FAKE_D2_RELEASE;
    await fs.rm(fakeBinDir, { recursive: true, force: true });
  }

  console.log("\n🎉 ALL SELF-TESTS PASSED SUCCESSFULLY!");
} finally {
  await close();
}
