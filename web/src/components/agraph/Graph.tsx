// From the Snowflake access explorer (same author, MIT OR Apache-2.0): its graph, unchanged but for the lazy fetch.
// Lane graph: dagre lays it out (one lane per depth, left to right, stepped lines through the lane gaps), React Flow draws it.
// Crowded lanes fold (database roles per database, group roles); folded and combined boxes open on click, big ones
// by schema / type first. Hover (or keyboard focus, or a first tap on a touch screen) shows what a box or line is in
// words and lights up every path through it; Enter / Space or a second tap opens it. With onOnly / onPick a click (or
// Enter) picks any box, combined ones too, instead, and a bar above offers Show only this (the server redraws the lines
// through it; the keyboard lands on Whole graph), Open and Whole graph (Escape). A tall drawing starts centred on the selected box; up to 6 lanes it is shrunk to fit when
// that keeps the labels readable.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BaseEdge, EdgeLabelRenderer, Handle, Position, ReactFlow, Controls, getSmoothStepPath,
  type Edge, type EdgeProps, type Node, type NodeProps, type ReactFlowInstance, type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
// Our lineage never makes lazy boxes (every box comes with its members), so there is nothing to fetch.
const get = <T,>(_path: string, _q: Record<string, string>): Promise<T> => Promise.reject(new Error("not loaded"));
import type { Graph as G, GraphEdge, GraphGroup, GraphNode } from "./types";
import { EDGE, FRESH, KIND_LABEL, OTYPE, SERIES, TOKENS, edgeColor, kindStyle, type ThemeName, type Tokens } from "./theme";
import { GROUP_KINDS, buckets, edgeTip, expand, foldRoles, related } from "./graphs";
import { layout, nodeSize, roundPath, type Layout, type Pt, badgeLines } from "./layout";
import { SEVERITY_ORDER } from "./Legend";
import { Legend } from "./Legend";

export interface GraphProps {
  graph: G;
  theme?: ThemeName;
  onNodeClick?: (n: GraphNode) => void;
  onRules?: (id: string) => void; // a click on a box's rule badge
  legend?: boolean;
  maxHeight?: number;
  minZoom?: number; // never drawn smaller than this (labels stay readable): wider graphs pan sideways instead
  focus?: string | null; // a picked box: everything not on a path through it fades (as on hover)
  hi?: Set<string>; // node and edge ids drawn red (risky paths)
  flow?: boolean; // line width grows with edge.count (people flowing through it)
  fade?: Set<string>; // node ids drawn faded: kept only to join what a filter matched
  // a click (or Enter) picks a box instead of opening it: a bar offers Show only this (onOnly(id): the page asks the
  // server again with focus=<id>), Open for a combined box, Open its page (onNodeClick); onOnly(null): the whole graph
  onOnly?: (id: string | null) => void;
  onPick?: (n: GraphNode) => void; // a box picked (the access graph's side panel)
}

const SEV = ["Critical", "High", "Medium", "Low"] as const;

// ty: filled by object type, side: border by side of the object picked (lineage)
type NData = { n: GraphNode; t: Tokens; lines: string[]; subs: string[]; selected: boolean; dim: boolean; red: boolean; ty: string | null; side: Side };
type Side = "up" | "down" | "main" | "between" | null;
const sideOf = (label: string | undefined): Side => (!label ? null : /^Between/.test(label) ? "between" : /before/.test(label) ? "up" : /after/.test(label) ? "down" : "main");
type EData = { e: GraphEdge; t: Tokens; pts?: Pt[]; at?: Pt; dim: boolean; hot: boolean; red: boolean; flow: boolean };
type Tip = { text: string; x: number; y: number };

const PAD = 16;
const FIT_ZOOM = 0.68; // smallest zoom a whole graph is shrunk to (mono labels stay readable)
const isBox = (n: GraphNode) => !!n.group || GROUP_KINDS.has(n.kind);

/** First view of a drawing: the zoom that fits the width (never below minZoom); up to 6 lanes, the zoom that fits
 * it all when that is at least FIT_ZOOM; else, when it is taller than the panel, centred on the selected box. */
export function startView(lay: { width: number; height: number; lanes: unknown[]; nodes: Map<string, { x: number; y: number; w: number; h: number }> },
  width: number, maxHeight: number, minZoom: number, selected: string | null): { view: Viewport; height: number } {
  const zw = Math.max(minZoom, Math.min(1, (width - 2 * PAD) / Math.max(1, lay.width)));
  const fit = Math.min(zw, (maxHeight - 2 * PAD) / Math.max(1, lay.height));
  const zoom = lay.lanes.length <= 6 && lay.height * zw + 2 * PAD > maxHeight && fit >= FIT_ZOOM ? fit : zw;
  const height = Math.min(maxHeight, Math.ceil(lay.height * zoom + 2 * PAD));
  const p = selected ? lay.nodes.get(selected) : undefined;
  const cx = (w: number, at: number, size: number) => Math.min(PAD, Math.max(w - PAD - size * zoom, w / 2 - at * zoom));
  const x = lay.width * zoom <= width - 2 * PAD ? Math.max(PAD, (width - lay.width * zoom) / 2) : p ? cx(width, p.x + p.w / 2, lay.width) : PAD;
  const y = lay.height * zoom + 2 * PAD <= maxHeight || !p ? PAD : cx(height, p.y + p.h / 2, lay.height);
  return { view: { x, y, zoom }, height };
}

export function Graph({ graph, theme = "light", onNodeClick, onRules, legend = true, maxHeight = 640, minZoom = 0.8, focus = null, hi, flow = false, onOnly, onPick, fade }: GraphProps) {
  const t = TOKENS[theme];
  const [open, setOpen] = useState<Map<string, string>>(new Map()); // opened box -> its label (for the chips)
  const [got, setGot] = useState<Record<string, GraphGroup>>({}); // lazy boxes fetched: graph.src + group=<box>
  const [fetching, setFetching] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [pick, setPick] = useState<GraphNode | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const whole = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false); // Show only this removed its own button: the focused graph puts the keyboard on Whole graph
  useEffect(() => { if (refocus.current && graph.focus) { refocus.current = false; whole.current?.focus({ preventScroll: true }); } }, [graph]);
  useEffect(() => { setOpen(new Map()); setGot({}); setFailed(null); setPick(null); setHover(null); }, [graph]);
  const full = useMemo(() => (Object.keys(got).length ? { ...graph, groups: { ...graph.groups, ...got } } : graph), [graph, got]);
  const folded = useMemo(() => foldRoles(full), [full]);
  const shown = useMemo(() => expand(folded, new Set(open.keys())), [folded, open]);
  const [laid, setLaid] = useState<{ g: G; lay: Layout } | null>(null);
  useEffect(() => {
    let live = true;
    layout(shown).then((l) => live && setLaid({ g: shown, lay: l }));
    return () => { live = false; };
  }, [shown]);
  const lay = laid?.lay ?? null;
  const busy = !laid || laid.g !== shown || !!fetching; // a layout or a box's members on the way: the old drawing stays

  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0); // 0 until measured: the first view is worked out for the real width
  useEffect(() => {
    if (!box.current) return;
    setWidth(box.current.clientWidth || 800);
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width || 800));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const [tip, setTip] = useState<Tip | null>(null);
  const mark = focus ?? pick?.id ?? null;
  const byId = useMemo(() => new Map(shown.nodes.map((n) => [n.id, n])), [shown]);
  // a box gone from the drawing (opened, narrowed) never sends its mouse-leave: its hover must not fade the rest
  const lit = (hover && (byId.has(hover) || shown.edges.some((e) => e.id === hover)) ? hover : null) ?? (mark && shown.nodes.some((n) => n.id === mark) ? mark : null);
  const hot = useMemo(() => (lit ? related(shown, lit) : null), [shown, lit]);
  const { nodes, edges } = useMemo(() => toFlow(shown, lay, t, hot, mark, hi, flow, fade), [shown, lay, t, hot, mark, hi, flow, fade]);

  // the panel is as tall as the drawing; a resize keeps the reader's pan and zoom once they moved it
  const sel = useMemo(() => { // the picked box, else the start of the walk (the one box of the first lane)
    if (focus ?? graph.selected) return focus ?? graph.selected ?? null;
    const first = Math.min(...shown.nodes.map((n) => n.lane));
    const lane0 = shown.nodes.filter((n) => n.lane === first);
    return lane0.length === 1 ? lane0[0].id : null;
  }, [focus, graph.selected, shown]);
  const start = lay && width ? startView(lay, width, maxHeight, minZoom, sel) : null;
  const height = start?.height ?? 120;
  const pans = !!lay && !!start && (lay.width * start.view.zoom > width - 2 * PAD || lay.height * start.view.zoom + 2 * PAD > maxHeight);
  const rf = useRef<ReactFlowInstance | null>(null);
  const moved = useRef(false);
  const startKey = start ? `${start.view.x}:${start.view.y}:${start.view.zoom}` : "";
  useEffect(() => { if (start && rf.current && !moved.current) rf.current.setViewport(start.view); }, [startKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const touch = useRef(false); // the last pointer was a finger: a first tap explains, a second one opens
  const tapped = useRef<string | null>(null);

  // ids the server knows (focus= takes them); boxes made here (folded roles, buckets of an opened box) only open
  const known = useMemo(() => new Set([...graph.nodes.map((n) => n.id), ...Object.keys(full.groups),
    ...Object.values(full.groups).flatMap((g) => g.nodes.map((n) => n.id))]), [graph, full]);
  const opens = (n: GraphNode) => n.action?.kind === "expand" || (!!shown.groups[n.id] && isBox(n));
  const click = (n: GraphNode, key = false) => {
    if (onOnly && known.has(n.id) && n.id !== graph.focus?.id) {  // a click shows only the lines through it, at once
      onPick?.(n);
      refocus.current = key;
      onOnly(n.id);
      return;
    }
    if (onPick && known.has(n.id)) { onPick(n); if (!opens(n)) return; }
    act(n);
  };
  const act = (n: GraphNode) => {
    if (opens(n)) {
      const label = n.sub ? `${n.label} · ${n.sub}` : n.label;
      setHover(null);
      setTip(null);
      if (shown.groups[n.id]?.lazy && graph.src) {
        if (fetching) return;
        setFetching(label);
        setFailed(null);
        get<GraphGroup>("graph", { ...graph.src, group: n.id }).then(
          (g: GraphGroup) => { setGot((m) => ({ ...m, [n.id]: g })); setOpen((m) => new Map(m).set(n.id, label)); },
          (e: Error) => setFailed(`${label}: ${e.message}`),
        ).finally(() => setFetching(null));
        return;
      }
      setOpen((m) => new Map(m).set(n.id, label));
      return;
    }
    onNodeClick?.(n);
  };
  const place = (ev: React.MouseEvent, text: string) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || !text) return setTip(null);
    const x = ev.clientX - r.left;
    setTip({ text, x: x > r.width - 300 ? x - 296 : x + 14, y: ev.clientY - r.top + 14 });
  };
  const nodeTip = (n: GraphNode) => {
    const grp = shown.groups[n.id];
    return [n.name === n.label || isBox(n) ? n.label : n.name, isBox(n) ? n.sub : KIND_LABEL[n.kind] ?? n.raw_kind ?? n.kind,
      n.badge && isBox(n) ? `By grants: ${n.badge}` : "", isBox(n) ? "" : n.tip,
      n.rules.length ? ["Rules broken (click the badge):", ...n.rules.map((r) => `  ${r.num} · ${r.severity} · ${r.title}`)].join("\n") : "",
      grp ? (onOnly && known.has(n.id) ? "Click to show only what passes through it" : onPick && known.has(n.id) ? "Click to pick it" : `Click to open${buckets(grp.nodes) ? ", grouped" : ""}`) : ""]
      .filter(Boolean).join("\n");
  };
  const tapOrClick = (ev: React.MouseEvent, n: GraphNode) => {
    if (touch.current && tapped.current !== n.id) { tapped.current = n.id; setHover(n.id); place(ev, nodeTip(n)); return; }
    tapped.current = null;
    if (onRules && (ev.target as HTMLElement).closest(".ae-node-rules")) onRules(n.id); else click(n);
  };
  const keyNode = (ev: React.KeyboardEvent | React.FocusEvent, open: boolean) => {
    const el = (ev.target as HTMLElement).closest?.(".react-flow__node");
    const n = el && byId.get(el.getAttribute("data-id") ?? "");
    if (!n || !box.current) return;
    if (open) { ev.preventDefault(); click(n, true); return; }
    const r = el.getBoundingClientRect(), b = box.current.getBoundingClientRect();
    setHover(n.id);
    const x = r.right - b.left + 8;
    setTip({ text: nodeTip(n), x: x > b.width - 300 ? Math.max(4, r.left - b.left - 296) : x, y: r.top - b.top });
  };
  const drop = (id: string) => setOpen((m) => {
    const c = new Map(m);
    for (const k of c.keys()) if (k === id || k.startsWith(id + "/")) c.delete(k);
    return c;
  });

  const escape = () => {
    setHover(null);
    setTip(null);
    if (graph.focus) onOnly?.(null);
  };

  return (
    <div className="ae-graph-wrap">
      {graph.focus && onOnly && (
        <div className="ae-graph-bar" ref={bar} role="toolbar" aria-label="Shown box" onKeyDown={(e) => { if (e.key === "Escape") escape(); }}>
          <span>Only the lines through <b className="ae-mono">{graph.focus.label}</b>
            {graph.focus.access && <span className="ae-muted"> · {graph.focus.access.people} {graph.focus.access.people === 1 ? "person has" : "people have"} access: {graph.focus.access.levels.map((l) => `${l.n} ${l.word}`).join(" · ")}</span>}</span>
          {graph.focus.access && onNodeClick && <button type="button" className="ae-link" onClick={() => onNodeClick({ id: graph.focus!.id, label: graph.focus!.label, kind: "object", action: { kind: "page", page: "object", params: { name: graph.focus!.id } } } as unknown as GraphNode)}>Who has access →</button>}
          <button type="button" className="ae-btn ae-btn-primary" ref={whole} onClick={() => onOnly(null)} title="Back to the whole graph (Escape)">Show all</button>
        </div>
      )}
      <div className="ae-graph" ref={box} style={{ height, background: t.panel }} aria-busy={busy}
        onMouseLeave={() => { setHover(null); setTip(null); }}
        onPointerDown={(e) => { touch.current = e.pointerType === "touch"; }}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") keyNode(e, true); else if (e.key === "Escape") escape(); }}
        onFocus={(e) => keyNode(e, false)}>
        {lay && start && (
          <ReactFlow
            key={`${lay.width}:${lay.height}:${shown.nodes.length}`}
            nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES}
            defaultViewport={start.view} fitViewOptions={{ padding: 0.04 }} minZoom={0.2} maxZoom={2}
            nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} nodesFocusable edgesFocusable={false}
            panOnScroll={false} zoomOnScroll={false} zoomOnPinch preventScrolling={false}
            proOptions={{ hideAttribution: true }}
            onInit={(i) => { rf.current = i; moved.current = false; }}
            onMoveStart={(ev) => { if (ev) moved.current = true; }}
            onNodeClick={(ev, node) => { if (node.type === "ae") tapOrClick(ev, (node.data as NData).n); }}
            onEdgeClick={(ev, edge) => { if (touch.current) { setHover(edge.id); place(ev, edgeTip((edge.data as EData).e, byId, shown.groups)); } }}
            onNodeMouseEnter={(ev, node) => { if (node.type === "ae") { setHover(node.id); place(ev, nodeTip((node.data as NData).n)); } }}
            onNodeMouseMove={(ev, node) => node.type === "ae" && place(ev, nodeTip((node.data as NData).n))}
            onNodeMouseLeave={() => { setHover(null); setTip(null); }}
            onEdgeMouseEnter={(ev, edge) => { setHover(edge.id); place(ev, edgeTip((edge.data as EData).e, byId, shown.groups)); }}
            onEdgeMouseMove={(ev, edge) => place(ev, edgeTip((edge.data as EData).e, byId, shown.groups))}
            onEdgeMouseLeave={() => { setHover(null); setTip(null); }}
          >
            <Controls showInteractive={false} position="bottom-right" orientation="horizontal" />
          </ReactFlow>
        )}
        {pans && <div className="ae-graph-hint" style={{ color: t.muted }}>Drag to see the rest</div>}
        {busy && <div className="ae-graph-busy" role="status"><span className="ae-spin" aria-hidden />{fetching ? `Opening ${fetching}…` : `Laying out ${shown.nodes.length} boxes…`}</div>}
        {tip && (
          <div className="ae-graph-tip" style={{ left: tip.x, top: tip.y, background: t.ink, color: t.panel }}>
            {tip.text.split("\n").map((l, i) => <div key={i} className={i ? "" : "ae-graph-tip-head"}>{l}</div>)}
          </div>
        )}
      </div>
      {open.size > 0 && (
        <div className="ae-graph-open">
          Opened:
          {[...open].map(([id, label]) => (
            <button key={id} className="ae-chip" onClick={() => drop(id)} title="Fold again">
              {label} <span aria-hidden>×</span>
            </button>
          ))}
        </div>
      )}
      {failed && <div className="ae-graph-note" role="alert">Could not open {failed}</div>}
      {graph.note && <div className="ae-graph-note">{graph.note}</div>}
      {legend && <Legend legend={mergeLegend(shown)} theme={theme} severities={SEVERITY_ORDER.filter((v: string) => shown.nodes.some((n) => n.rules.some((r) => r.severity === v)))} />}
    </div>
  );
}

function mergeLegend(g: G): G["legend"] {
  const kinds = [...new Set([...g.legend.kinds, ...g.nodes.map((n) => (n.group && !GROUP_KINDS.has(n.kind) ? "fold" : n.kind))])];
  const edges = [...new Set([...g.legend.edges, ...g.edges.map((e) => e.cls)])];
  const marks = [...new Set([...g.legend.marks, ...g.nodes.flatMap((n) => n.marks)])];
  return { ...g.legend, kinds, edges, marks, rules: g.legend.rules || g.nodes.some((n) => n.rules.length > 0), back: g.edges.some((e) => e.back) };
}

function toFlow(g: G, lay: Layout | null, t: Tokens, hot: Set<string> | null, focus: string | null, hi: Set<string> | undefined,
  flow: boolean, fade?: Set<string>): { nodes: Node[]; edges: Edge[] } {
  if (!lay) return { nodes: [], edges: [] };
  // a shaded, named area behind each part: lineage upstream / this object / downstream; access graphs people / roles /
  // objects; with how many boxes (a folded box counts its members), so the shape reads at a glance
  const size = (n: GraphNode) => g.groups[n.id]?.count ?? 1;
  const OBJ = new Set(["object", "schema_group", "database_group", "type_group"]);
  const catOf = (i: number, label: string): string => {
    if (g.level === "lineage") return sideOf(label) ?? "main";
    const ns = g.nodes.filter((n) => n.lane === i);
    return ns.length && ns.every((n) => n.kind === "user") ? "people" : ns.length && ns.every((n) => OBJ.has(n.kind)) ? "objects" : "roles";
  };
  const cats: { cat: string; lanes: typeof lay.lanes }[] = [];
  for (const l of lay.lanes) {
    const cat = catOf(l.index, l.label);
    if (cats.length && cats[cats.length - 1].cat === cat) cats[cats.length - 1].lanes.push(l);
    else cats.push({ cat, lanes: [l] });
  }
  const bands: Node[] = cats.length < 2 && g.level !== "lineage" ? [] : cats.map(({ cat, lanes }) => {
    const x = Math.min(...lanes.map((l) => l.x)) - 10, w = Math.max(...lanes.map((l) => l.x + l.w)) + 10 - x;
    const n = g.nodes.filter((m) => lanes.some((l) => l.index === m.lane)).reduce((s, m) => s + size(m), 0);
    const picks = g.nodes.filter((m) => m.pick).length;
    return { id: `band:${cat}:${lanes[0].index}`, type: "band", position: { x, y: -6 },
      data: { side: cat, t, w, h: lay.height + 34, n, word: cat === "main" && picks > 1 ? "Picked" : undefined }, selectable: false, draggable: false,
      focusable: false, zIndex: -1, style: { width: w, height: lay.height + 34 } } as Node;
  });
  const title = new Map(bands.map((b) => { // the band's name on its first lane's header, where it is always in view
    const d = b.data as { side: string; n: number; word?: string };
    const first = cats.find((x) => `band:${x.cat}:${x.lanes[0].index}` === b.id)!.lanes[0].index;
    return [first, [`${d.word ?? (BAND[d.side] ?? BAND.roles)[2]} · ${d.n}`, d.side]] as const;
  }));
  const nodes: Node[] = [...bands, ...lay.lanes.map((l) => ({
    id: `lane:${l.index}:label`, type: "lane", position: { x: l.x, y: 0 },
    data: { label: l.label, w: l.w, t, way: g.level !== "lineage" || /^Between/.test(l.label) ? null : /before/.test(l.label) ? "up" : /after/.test(l.label) ? "down" : null, band: title.get(l.index) },
    selectable: false, draggable: false, style: { width: l.w },
  }))];
  const picks = g.nodes.some((m) => m.pick); // the Column lineage page: only the picked boxes are drawn as the main ones
  for (const n of g.nodes) {
    const p = lay.nodes.get(n.id);
    if (!p) continue;
    nodes.push({
      id: n.id, type: "ae", position: { x: p.x, y: p.y }, width: p.w, height: p.h,
      ariaLabel: `${n.name === n.label ? n.label : n.name}, ${KIND_LABEL[n.kind] ?? n.kind}${n.action || g.groups[n.id] ? ": Enter opens it" : ""}`,
      data: { n, t, lines: nodeSize(n).lines, subs: nodeSize(n).subs, selected: (focus ?? g.selected) === n.id, dim: (!!hot && !hot.has(n.id)) || (!hot && !!fade?.has(n.id)), red: !!hi?.has(n.id), ty: g.level === "lineage" ? n.type : null,
        side: g.level !== "lineage" ? null : n.id === g.selected || n.pick ? "main" : ((x: Side) => (x === "main" && picks ? "between" : x))(sideOf(g.lanes[n.lane]?.label)) } satisfies NData,
    });
  }
  const edges: Edge[] = g.edges.filter((e) => lay.nodes.has(e.source) && lay.nodes.has(e.target)).map((e) => ({
    id: e.id, source: e.source, target: e.target, type: "ae",
    data: { e, t, pts: lay.routes.get(e.id), at: lay.labels.get(e.id), dim: !!hot && !hot.has(e.id), hot: !!hot?.has(e.id), red: !!hi?.has(e.id), flow } satisfies EData,
  }));
  return { nodes, edges };
}

function LaneLabel({ data }: NodeProps) {
  const d = data as { label: string; w: number; t: Tokens; way?: "up" | "down" | null; band?: readonly [string, string] };
  const [ink, line] = d.way === "up" ? [d.t.warn_ink, d.t.warn_ink] : d.way === "down" ? [d.t.accent, d.t.accent] : [d.t.muted, d.t.line];
  return <div className="ae-lane" style={{ width: d.w, color: ink, borderColor: line }}>
    {d.band && <b className="ae-lane-band" style={{ color: d.t[(BAND[d.band[1]] ?? BAND.roles)[1]] as string }}>{d.band[0]}</b>}{d.label}</div>;
}

function AeNode({ data }: NodeProps) {
  const { n, t, lines, subs, selected, dim, red, ty, side } = data as NData;
  const bad = n.kind === "admin" || n.marks.includes("bad");
  const k = kindStyle(t, bad ? "admin" : n.kind), o = ty ? OTYPE[t === TOKENS.dark ? "dark" : "light"][ty] : undefined;
  const s0 = o ? { ...k, bg: o[0], border: o[1], text: o[2] } : k;
  const s = side ? { ...s0, border: side === "up" ? t.warn_ink : side === "down" ? t.accent : side === "between" ? t.ink2 : t.ink, dash: "solid" } : s0;
  const group = isBox(n) || n.marks.includes("stack");
  const dbRole = n.kind === "database_role";
  const style: React.CSSProperties = {
    background: dbRole ? "transparent" : s.bg, color: s.text, borderColor: s.border,
    borderStyle: dbRole ? "none" : s.dash, borderWidth: dbRole ? 0 : side === "main" ? 3.5 : side ? 2.5 : 1.5,
    borderRadius: s.radius, opacity: dim ? 0.2 : n.marks.includes("disabled") ? 0.6 : 1,
    outline: selected ? `2px solid ${t.accent}` : red ? `2px solid ${t.bad_ink}` : undefined, outlineOffset: 3,
    // a combined box is a small stack of cards
    boxShadow: group ? `4px 4px 0 -1.5px ${s.bg}, 4px 4px 0 0 ${s.border}, 8px 8px 0 -1.5px ${s.bg}, 8px 8px 0 0 ${s.border}` : undefined,
  };
  return (
    <div className={`ae-node ae-node-${n.kind}${group ? " ae-node-box" : ""}`} style={style}>
      {side === "main" && <span className="ae-node-main" style={{ background: t.ink, color: t.panel }}>this object</span>}
      {(n.shared ?? 0) > 1 && <span className="ae-node-shared" style={{ background: t.accent, color: t.panel }} title={`In the lineage of ${n.shared} picked tables`}>{`shared · ${n.shared}`}</span>}
      {n.fresh && <span className="ae-node-fresh" style={{ background: t.panel, borderColor: t.line_strong, color: t.ink2 }}
        title={n.fresh.last ? `Last load ${n.fresh.last} (${FRESH[n.fresh.age][1]})` : "No load seen in the lineage window"}>
        <i style={{ background: n.fresh.age === "none" ? "transparent" : t[FRESH[n.fresh.age][0]] as string, borderColor: t[FRESH[n.fresh.age][0]] as string }} />{n.fresh.age === "none" ? "no load" : n.fresh.age}</span>}
      {n.dots && n.dots.length > 0 && <span className="ae-node-dots">{n.dots.length <= 4
        ? n.dots.map((k) => <span key={k} className="ae-dot" style={{ background: SERIES[(k - 1) % SERIES.length] }}>{k}</span>)
        : <span className="ae-stripe">{n.dots.map((k) => <span key={k} style={{ background: SERIES[(k - 1) % SERIES.length] }} title={`column ${k}`} />)}</span>}</span>}
      {dbRole && <DbRoleShape s={s} />}
      <Handle type="target" position={Position.Left} className="ae-handle" />
      <div className="ae-node-label" style={{ textDecoration: n.marks.includes("disabled") ? "line-through" : undefined }}>
        {n.marks.includes("sensitive") && <Lock color={t.bad_ink} />}
        {lines.map((l, i) => <div key={i}>{l}</div>)}
      </div>
      {subs.map((l, i) => <div key={i} className="ae-node-sub" style={{ color: dbRole ? s.border : t.muted }}>{l}</div>)}
      {badgeLines(n.badge).map((l, i) => <div key={i} className="ae-node-badge" style={{ color: group ? s.text : t.muted }}>{l}</div>)}
      {n.rules.length > 0 && (() => {
        const worst = SEV.find((v) => n.rules.some((r) => r.severity === v)) ?? "Low";
        return <span className={`ae-node-rules ae-sevpill ae-sev-${worst}`}>{n.rules.length}</span>;
      })()}
      <Handle type="source" position={Position.Right} className="ae-handle" />
    </div>
  );
}

/** Database role: grey-blue box with a folded tab corner (top right). */
function DbRoleShape({ s }: { s: { bg: string; border: string } }) {
  return (
    <svg className="ae-dbrole" preserveAspectRatio="none" viewBox="0 0 100 100" aria-hidden>
      <path d="M2 2 H86 L98 14 V98 H2 Z" fill={s.bg} stroke={s.border} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <path d="M86 2 V14 H98" fill="none" stroke={s.border} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Lock({ color }: { color: string }) {
  return (
    <svg className="ae-lock" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.4" aria-label="sensitive">
      <rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

function AeEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps) {
  const { e, t, pts, at, dim, hot, red, flow } = data as EData;
  const cls = e.back ? "back" : e.cls;
  const [, w0, dash, double] = EDGE[cls] ?? EDGE.inherit;
  const w = (hot ? w0 + 1 : w0) + (flow && (e.count ?? 0) > 1 ? Math.min(4, Math.log2(e.count ?? 1)) : 0);
  const color = red ? t.bad_ink : e.color ? (t[e.color as keyof Tokens] as string) ?? edgeColor(t, cls)
    : e.ks?.length === 1 && cls !== "late" ? SERIES[(e.ks[0] - 1) % SERIES.length] : edgeColor(t, cls);
  // several ticked columns on one hop: a line each, side by side, in their colours
  const many = !red && !e.color && cls !== "late" && (e.ks?.length ?? 0) > 1 && (e.ks?.length ?? 0) <= 6 ? e.ks! : null;
  // back edges (to an earlier lane) are not routed by the layout: a rounded step line
  const [path, lx, ly] = pts ? [roundPath(pts), at?.x ?? 0, at?.y ?? 0]
    : getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 8, offset: 18 });
  const op = dim ? 0.12 : 1;
  return (
    <g style={{ opacity: op, transition: "opacity .15s" }}>
      {double ? (
        <>
          <BaseEdge id={id} path={path} style={{ stroke: color, strokeWidth: w + 2, strokeDasharray: dash }} />
          <path d={path} fill="none" stroke={t.panel} strokeWidth={Math.max(1, w - 1.5)} strokeDasharray={dash} />
        </>
      ) : many ? (
        <>
          <BaseEdge id={id} path={path} style={{ stroke: "transparent", strokeWidth: w + many.length * 3 }} />
          {many.map((k, i) => <path key={k} d={path} fill="none" stroke={SERIES[(k - 1) % SERIES.length]} strokeWidth={2.2} strokeDasharray={dash}
            style={{ transform: `translate(0px, ${(i - (many.length - 1) / 2) * 3}px)` }} />)}
        </>
      ) : (
        <BaseEdge id={id} path={path} style={{ stroke: color, strokeWidth: w, strokeDasharray: dash }} />
      )}
      {(e.count ?? 0) > 1 && (
        <EdgeLabelRenderer>
          <div className="ae-edge-label"
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)`, color, background: t.panel, borderColor: color, opacity: op }}>
            {e.count}
          </div>
        </EdgeLabelRenderer>
      )}
    </g>
  );
}

/** The shaded area behind one side of a lineage: upstream, this object (or the picked ones), downstream. */
const BAND: Record<string, [keyof Tokens, keyof Tokens, string]> = {
  up: ["warn_bg", "warn_ink", "Upstream"], main: ["sunk", "ink", "This object"], down: ["accent_soft", "accent", "Downstream"],
  between: ["low_bg", "ink2", "Between the picked"],
  people: ["lvl_read_bg", "accent", "People"], roles: ["sunk", "muted", "Roles"], objects: ["low_bg", "ink2", "Objects"],
};

function Band({ data }: NodeProps) {
  const d = data as { side: string; t: Tokens; w: number; h: number; n: number; word?: string };
  const [bg, ink, word] = BAND[d.side] ?? BAND.roles;
  return <div className="ae-band" aria-label={`${d.word ?? word}: ${d.n}`} style={{ width: d.w, height: d.h, background: d.t[bg] as string, borderColor: d.t[ink] as string }} />;
}

const NODE_TYPES = { ae: AeNode, lane: LaneLabel, band: Band };
const EDGE_TYPES = { ae: AeEdge };
