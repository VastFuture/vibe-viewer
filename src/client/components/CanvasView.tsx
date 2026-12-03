import { Fragment, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  NodeResizer,
  Panel,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { MarkdownFile } from "../../server/api.js";
import type { Settings } from "../state/store.js";
import { renderMarkdown } from "../markdown.js";

/* ── JSON Canvas 数据结构（jsoncanvas.org 规范） ── */
interface RawNode {
  id: string;
  type: "text" | "group" | "file" | "link";
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  url?: string;
  label?: string;
}
interface RawEdge {
  id?: string;
  fromNode: string;
  toNode: string;
  fromSide?: string;
  toSide?: string;
  label?: string;
  color?: string;
}

// Obsidian 内置色板 1~6 的近似色值
const CANVAS_COLORS: Record<string, string> = {
  "1": "#e93147", "2": "#ec7500", "3": "#e0ac00",
  "4": "#08b94e", "5": "#00bfbc", "6": "#7852ee",
};

function colorOf(c?: string): string | undefined {
  if (!c) return undefined;
  return CANVAS_COLORS[c] ?? (/^#[0-9a-f]{6}$/i.test(c) ? c : undefined);
}

const SettingsCtx = createContext<Settings | null>(null);
const OpsCtx = createContext<{ onEditText: (id: string, text: string) => void; onEditGeometry: () => void }>({
  onEditText: () => {},
  onEditGeometry: () => {},
});

const SIDES = [
  ["top", Position.Top], ["right", Position.Right],
  ["bottom", Position.Bottom], ["left", Position.Left],
] as const;

// 每个节点四条边各挂 source/target 锚点，供已有连线吸附；视觉上隐藏
function Ports() {
  return (
    <>
      {SIDES.map(([side, pos]) => (
        <Fragment key={side}>
          <Handle id={side} type="source" position={pos} className="canvas-port" isConnectable={false} />
          <Handle id={side} type="target" position={pos} className="canvas-port" isConnectable={false} />
        </Fragment>
      ))}
    </>
  );
}

function cardVars(color?: string) {
  const c = colorOf(color);
  return c ? { ["--card-color" as string]: c } : undefined;
}

function TextNode({ id, data, selected }: NodeProps) {
  const d = data as RawNode;
  const settings = useContext(SettingsCtx);
  const { onEditText, onEditGeometry } = useContext(OpsCtx);
  const [editing, setEditing] = useState(false);
  const html = useMemo(
    () => renderMarkdown(d.text ?? "", { settings: settings!, highlighter: null }),
    [d.text, settings],
  );

  return (
    <div className="canvas-card canvas-card--text" style={cardVars(d.color)} title="双击编辑文字">
      <Ports />
      <NodeResizer isVisible={selected} minWidth={140} minHeight={60} onResizeEnd={onEditGeometry} />
      {editing ? (
        <textarea
          className="canvas-card__editor nodrag"
          autoFocus
          defaultValue={d.text ?? ""}
          onBlur={(e) => {
            onEditText(id, e.target.value);
            setEditing(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setEditing(false);
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.target as HTMLTextAreaElement).blur();
          }}
        />
      ) : (
        <div className="md canvas-card__body nowheel" onDoubleClick={() => setEditing(true)} dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </div>
  );
}

function GroupNode({ data, selected }: NodeProps) {
  const d = data as RawNode;
  const { onEditGeometry } = useContext(OpsCtx);
  return (
    <div className="canvas-group" style={cardVars(d.color)}>
      <Ports />
      <NodeResizer isVisible={selected} minWidth={120} minHeight={60} onResizeEnd={onEditGeometry} />
      {d.label ? <div className="canvas-group__label">{d.label}</div> : null}
    </div>
  );
}

function FileNode({ data, selected }: NodeProps) {
  const d = data as RawNode;
  const { onEditGeometry } = useContext(OpsCtx);
  // shortcut: file 卡片仅显示文件名，不做库内文件跳转，需要时再升级
  return (
    <div className="canvas-card canvas-card--file" style={cardVars(d.color)}>
      <Ports />
      <NodeResizer isVisible={selected} minWidth={120} minHeight={50} onResizeEnd={onEditGeometry} />
      <div className="canvas-card__row">📄 {d.file ?? ""}</div>
    </div>
  );
}

function LinkNode({ data, selected }: NodeProps) {
  const d = data as RawNode;
  const { onEditGeometry } = useContext(OpsCtx);
  return (
    <div className="canvas-card canvas-card--link" style={cardVars(d.color)}>
      <Ports />
      <NodeResizer isVisible={selected} minWidth={120} minHeight={50} onResizeEnd={onEditGeometry} />
      <div className="canvas-card__row">
        🔗 <a href={d.url ?? "#"} target="_blank" rel="noreferrer">{d.text || d.url || ""}</a>
      </div>
    </div>
  );
}

const nodeTypes = {
  "canvas-text": TextNode,
  "canvas-group": GroupNode,
  "canvas-file": FileNode,
  "canvas-link": LinkNode,
};

function toFlowNode(raw: RawNode): Node {
  return {
    id: String(raw.id),
    type: `canvas-${raw.type}` in nodeTypes ? `canvas-${raw.type}` : "canvas-text",
    position: { x: Number(raw.x) || 0, y: Number(raw.y) || 0 },
    width: Number(raw.width) || undefined,
    height: Number(raw.height) || undefined,
    zIndex: raw.type === "group" ? -1 : 0,
    data: { ...raw },
  };
}

function toFlowEdge(raw: RawEdge): Edge {
  const color = colorOf(raw.color);
  return {
    id: String(raw.id ?? `${raw.fromNode}->${raw.toNode}`),
    source: String(raw.fromNode),
    target: String(raw.toNode),
    sourceHandle: raw.fromSide ?? undefined,
    targetHandle: raw.toSide ?? undefined,
    label: raw.label || undefined,
    style: { stroke: color ?? "var(--text-muted)", strokeWidth: 1.8 },
    labelStyle: { fill: "var(--text)", fontSize: 12 },
    labelBgStyle: { fill: "var(--bg-panel)", fillOpacity: 0.9 },
  };
}

function dimOf(node: Node, raw: RawNode, key: "width" | "height"): number {
  const v = Number((node as Record<string, unknown>)[key] ?? (node.style as Record<string, unknown> | null)?.[key] ?? node.measured?.[key] ?? raw[key]);
  return Number.isFinite(v) && v > 0 ? Math.round(v) : Number(raw[key]) || 0;
}

export function CanvasView({ file, settings }: { file: MarkdownFile; settings: Settings }) {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "error">("saved");

  const parsedRef = useRef<{ nodes: RawNode[]; edges: RawEdge[] } | null>(null);
  const nodesRef = useRef<Node[]>([]);
  const fileIdRef = useRef<string | null>(null);
  const lastSavedRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragCaptureRef = useRef<Map<string, { x: number; y: number }> | null>(null);

  const doSaveRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => { nodesRef.current = nodes; }, [nodes]);

  /* (重新)从文件内容构建画布 */
  useEffect(() => {
    if (!file?.content) return;
    const sameFile = fileIdRef.current === file.absPath;
    // 自己保存触发的 WS 回声、或有未保存修改时，不覆盖本地状态
    if (sameFile && (dirtyRef.current || lastSavedRef.current === file.content)) return;
    let doc: { nodes: RawNode[]; edges: RawEdge[] };
    try {
      doc = JSON.parse(file.content);
    } catch {
      return;
    }
    if (!Array.isArray(doc.nodes) || !Array.isArray(doc.edges)) return;
    fileIdRef.current = file.absPath;
    dirtyRef.current = false;
    lastSavedRef.current = null;
    parsedRef.current = doc;
    setNodes(doc.nodes.map(toFlowNode));
    setEdges(doc.edges.map(toFlowEdge));
  }, [file, setNodes, setEdges]);

  /* 序列化回 JSON Canvas 并保存（位置/尺寸/文字改动写回原结构，其余字段原样保留） */
  const doSave = useCallback(async () => {
    const doc = parsedRef.current;
    if (!doc || !file?.absPath) return;
    const byId = new Map(nodesRef.current.map((n) => [n.id, n]));
    setSaveState("saving");
    doc.nodes = doc.nodes.map((raw) => {
      const rf = byId.get(String(raw.id));
      if (!rf) return raw;
      const next: RawNode = {
        ...raw,
        x: rf.position.x,
        y: rf.position.y,
        width: dimOf(rf, raw, "width"),
        height: dimOf(rf, raw, "height"),
      };
      if (raw.type === "text") next.text = String((rf.data as RawNode).text ?? "");
      return next;
    });
    const content = JSON.stringify(doc, null, "\t") + "\n";
    lastSavedRef.current = content;
    try {
      const res = await fetch("/api/save-canvas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: file.absPath, content }),
      });
      if (!res.ok) throw new Error(String(res.status));
      dirtyRef.current = false;
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
  }, [file?.absPath]);
  doSaveRef.current = doSave;

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    setSaveState("dirty");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void doSaveRef.current(), 600);
  }, []);

  // 卸载前未保存的修改立即落盘，防止丢字
  useEffect(() => () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (dirtyRef.current) void doSaveRef.current();
  }, []);

  const onEditText = useCallback((id: string, text: string) => {
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, text } } : n)));
    scheduleSave();
  }, [setNodes, scheduleSave]);

  /* 拖动 group 时带着组内所有子节点一起走（Obsidian 行为） */
  const onNodeDragStart = useCallback((_e: unknown, node: Node) => {
    if (node.type !== "canvas-group" || !parsedRef.current) return;
    const g = node.data as RawNode;
    const captured = new Map([[node.id, { ...node.position }]]);
    for (const n of nodesRef.current) {
      if (n.id === node.id) continue;
      const raw = n.data as RawNode;
      const cx = n.position.x + dimOf(n, raw, "width") / 2;
      const cy = n.position.y + dimOf(n, raw, "height") / 2;
      if (cx >= g.x && cx <= g.x + g.width && cy >= g.y && cy <= g.y + g.height) {
        captured.set(n.id, { ...n.position });
      }
    }
    dragCaptureRef.current = captured;
  }, []);

  const onNodeDrag = useCallback((_e: unknown, node: Node) => {
    const captured = dragCaptureRef.current;
    if (!captured?.has(node.id)) return;
    const orig = captured.get(node.id)!;
    const dx = node.position.x - orig.x;
    const dy = node.position.y - orig.y;
    if (!dx && !dy) return;
    setNodes((ns) =>
      ns.map((n) => {
        const o = captured.get(n.id);
        return o ? { ...n, position: { x: o.x + dx, y: o.y + dy } } : n;
      }),
    );
  }, [setNodes]);

  const onMoveEnd = useCallback(() => scheduleSave(), [scheduleSave]);

  const editCtx = useMemo(() => ({ onEditText, onEditGeometry: scheduleSave }), [onEditText, scheduleSave]);

  return (
    <SettingsCtx.Provider value={settings}>
      <OpsCtx.Provider value={editCtx}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
          minZoom={0.05}
          maxZoom={2}
          deleteKeyCode={null}
          nodesConnectable={false}
          elevateNodesOnSelect={false}
          onNodeDragStart={onNodeDragStart}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onMoveEnd}
        >
          <Background gap={24} />
          <MiniMap pannable zoomable />
          <Controls />
          <Panel position="bottom-left" className="canvas-save-state">
            {saveState === "saved" ? "✓ 已保存"
              : saveState === "saving" ? "保存中…"
              : saveState === "error" ? "保存失败（改动已保留，再编辑一次会重试）"
              : "有修改 · 自动保存中"}
          </Panel>
        </ReactFlow>
      </OpsCtx.Provider>
    </SettingsCtx.Provider>
  );
}
