// Node sizes and the dagre layout (MIT). dagre runs on the main thread: no Worker, no eval (Streamlit in Snowflake's
// CSP blocks both). It is loaded on the first graph: the local build keeps it in its own file, so pages without a
// graph never fetch it; the Streamlit build inlines it (one JS file).
import type { Graph, GraphNode } from "./types";

const CH = 7.2; // mono char width at 12px
const PAD = 26;
export const LANE_GAP = 72;
const ROW_GAP = 16;
export const TOP = 40; // room for lane headers
const MAX_W = 250;

/** Up to 3 lines of about `cap` chars, broken after '_' or '.' (as ui.wrap). */
export function wrap(s: string, cap = 26, n = 3): string[] {
  const out: string[] = [];
  while (s.length > cap && out.length < n - 1) {
    let cut = Math.max(s.lastIndexOf("_", cap), s.lastIndexOf(".", cap)) + 1;
    if (cut <= 0) {
      const after = [s.indexOf("_", cap), s.indexOf(".", cap)].filter((i) => i > 0).map((i) => i + 1);
      cut = after.length ? Math.min(...after) : s.length;
    }
    if (cut >= s.length) break;
    out.push(s.slice(0, cut));
    s = s.slice(cut);
  }
  return [...out, s];
}

/** Badge lines: "D1 · also D2, D3 · also grant holder" puts each part after the first "·" group on its own line. */
export const badgeLines = (b: string) => (b ? b.split(" · also grant holder").concat(b.includes("also grant holder") ? ["also grant holder"] : []).filter(Boolean) : []);

/** A subtitle ("table · SALES.CORE") on up to 2 lines that fit a box, broken after " · " or ".", never mid-word. */
export function subLines(s: string, cap = 34): string[] {
  if (s.length <= cap) return s ? [s] : [];
  const cut = Math.max(s.lastIndexOf(" · ", cap), s.lastIndexOf(".", cap));
  if (cut <= 0) return [s];
  const head = s.slice(0, s[cut] === "." ? cut + 1 : cut), tail = s.slice(s[cut] === "." ? cut + 1 : cut + 3);
  return [head, tail.length > cap ? tail.slice(0, cap - 1) + "…" : tail];
}

export function nodeSize(n: GraphNode): { w: number; h: number; lines: string[]; subs: string[] } {
  const lines = wrap(n.label);
  const subs = subLines(n.sub ?? "");
  const bl = badgeLines(n.badge);
  const longest = Math.max(...lines.map((l) => l.length), ...subs.map((l) => l.length * 0.85), ...bl.map((l) => l.length * 0.85));
  const w = Math.min(MAX_W, Math.max(n.kind === "user" ? 120 : 140, longest * CH + PAD + (n.marks.includes("sensitive") ? 18 : 0)));
  const h = 20 + lines.length * 16 + subs.length * 14 + (subs.length ? 1 : 0) + bl.length * 14;
  return { w, h, lines, subs };
}

type Dagre = typeof import("@dagrejs/dagre");
let dagre: Promise<Dagre> | null = null;
const getDagre = () => (dagre ??= import("@dagrejs/dagre").then((m) => ((m as unknown as { default?: Dagre }).default ?? m) as Dagre));

export interface Pt { x: number; y: number }
export interface Placed { id: string; x: number; y: number; w: number; h: number }
export interface Layout {
  nodes: Map<string, Placed>;
  routes: Map<string, Pt[]>; // forward edges: a stepped route through the gaps between lanes, start to end
  labels: Map<string, Pt>; // where an edge's count sits: the middle of its longest stretch no other edge shares
  lanes: { index: number; label: string; x: number; w: number }[];
  width: number;
  height: number;
}

const KIND_ORDER = ["user", "admin", "functional", "group", "technical", "database_role", "object"];

/** dagre, left to right: each line's minlen is its lane distance, so a box lands on its lane's rank; dagre orders the
 * boxes of a rank to cut crossings, with the input order (kind, database, name) as the tie-break, so alike boxes sit
 * together, and a long line gets a path through the lanes it skips. x comes from the lane (every box of a lane gets the
 * lane's width: lines leave a lane at one x, then step through the gap to the next); y from dagre, packed again only
 * where two boxes of a lane would overlap. */
export async function layout(g: Graph): Promise<Layout> {
  const size = new Map(g.nodes.map((n) => [n.id, nodeSize(n)]));
  const laneW = new Map<number, number>();
  for (const n of g.nodes) laneW.set(n.lane, Math.max(laneW.get(n.lane) ?? 0, size.get(n.id)!.w));
  for (const n of g.nodes) size.get(n.id)!.w = laneW.get(n.lane)!;
  const laneOf = new Map(g.nodes.map((n) => [n.id, n.lane]));
  const forward = g.edges.filter((e) => laneOf.has(e.source) && laneOf.has(e.target) && laneOf.get(e.source)! < laneOf.get(e.target)!);
  const rank = (n: GraphNode) => KIND_ORDER.indexOf(n.kind) + 1 || KIND_ORDER.length;
  const order = [...g.nodes].sort((a, b) =>
    a.lane - b.lane || rank(a) - rank(b) || (a.db ?? "").localeCompare(b.db ?? "") || a.label.localeCompare(b.label));
  try {
    const d = await getDagre();
    const dg = new d.graphlib.Graph({ multigraph: true });
    dg.setGraph({ rankdir: "LR", nodesep: ROW_GAP, ranksep: LANE_GAP, marginx: 0, marginy: 0, ranker: "network-simplex" });
    dg.setDefaultEdgeLabel(() => ({}));
    for (const n of order) dg.setNode(n.id, { width: size.get(n.id)!.w, height: size.get(n.id)!.h });
    for (const e of forward) dg.setEdge(e.source, e.target, { minlen: laneOf.get(e.target)! - laneOf.get(e.source)!, weight: 1 }, e.id);
    d.layout(dg);
    const lanes = [...laneW.keys()].sort((a, b) => a - b);
    const laneX = new Map<number, number>();
    let x = 0;
    for (const l of lanes) { laneX.set(l, x); x += laneW.get(l)! + LANE_GAP; }
    // dagre's y; x by lane. A lane whose boxes dagre put on different ranks is packed again top to bottom, so no two
    // of them overlap.
    const nodes = new Map<string, Placed>();
    for (const l of lanes) {
      const ns = order.filter((n) => n.lane === l).map((n) => ({ n, p: dg.node(n.id) as { y: number } })).sort((a, b) => a.p.y - b.p.y);
      let bottom = -Infinity;
      for (const { n, p } of ns) {
        const s = size.get(n.id)!;
        const y = Math.max(p.y - s.h / 2, bottom + ROW_GAP);
        nodes.set(n.id, { id: n.id, x: laneX.get(l)!, y, w: s.w, h: s.h });
        bottom = y + s.h;
      }
    }
    const pointsOf = (e: { source: string; target: string; id: string }) =>
      ((dg.edge({ v: e.source, w: e.target, name: e.id }) as { points?: Pt[] } | undefined)?.points ?? []).slice(1, -1);
    const top = Math.min(...[...nodes.values()].map((p) => p.y), ...forward.flatMap((e) => pointsOf(e).map((p) => p.y)));
    for (const p of nodes.values()) p.y += TOP - top;
    const routes = new Map<string, Pt[]>();
    for (const e of forward) {
      const a = nodes.get(e.source)!, b = nodes.get(e.target)!;
      const mids = pointsOf(e);
      // through the lanes it skips: at dagre's heights there, shifted like the boxes; a step in each gap
      const ys = [a.y + a.h / 2, ...mids.map((p) => p.y + TOP - top), b.y + b.h / 2];
      const xs = [a.x + a.w];
      for (let l = laneOf.get(e.source)! + 1; l < laneOf.get(e.target)!; l++) if (laneX.has(l)) xs.push(laneX.get(l)! - LANE_GAP / 2, laneX.get(l)! + laneW.get(l)! + LANE_GAP / 2);
      const pts: Pt[] = [{ x: a.x + a.w, y: ys[0] }];
      const gap = (k: number) => (k === 0 ? a.x + a.w + LANE_GAP / 2 : xs[2 * k] ?? b.x - LANE_GAP / 2); // after the k-th lane skipped
      const hops = Math.max(1, ys.length - 1);
      for (let k = 0; k < hops; k++) {
        const gx = k === hops - 1 ? b.x - LANE_GAP / 2 : gap(k);
        pts.push({ x: gx, y: ys[k] }, { x: gx, y: ys[k + 1] });
      }
      pts.push({ x: b.x, y: ys[ys.length - 1] });
      routes.set(e.id, pts.filter((p, i) => i === 0 || p.x !== pts[i - 1].x || p.y !== pts[i - 1].y));
    }
    return finish(g, nodes, routes);
  } catch {
    return finish(g, columns(g, size), new Map()); // dagre failed: plain columns, curved lines
  }
}

function columns(g: Graph, size: Map<string, { w: number; h: number }>): Map<string, Placed> {
  const out = new Map<string, Placed>();
  const lanes = [...new Set(g.nodes.map((n) => n.lane))].sort((a, b) => a - b);
  let x = 0;
  for (const l of lanes) {
    let y = TOP;
    let w = 0;
    for (const n of g.nodes.filter((m) => m.lane === l)) {
      const s = size.get(n.id)!;
      out.set(n.id, { id: n.id, x, y, w: s.w, h: s.h });
      y += s.h + ROW_GAP;
      w = Math.max(w, s.w);
    }
    x += w + LANE_GAP;
  }
  return out;
}

function finish(g: Graph, nodes: Map<string, Placed>, routes: Map<string, Pt[]>): Layout {
  const label = new Map(g.lanes.map((l) => [l.index, l.label]));
  const span = new Map<number, [number, number]>();
  for (const n of g.nodes) {
    const p = nodes.get(n.id);
    if (!p) continue;
    const [a, b] = span.get(n.lane) ?? [Infinity, -Infinity];
    span.set(n.lane, [Math.min(a, p.x), Math.max(b, p.x + p.w)]);
  }
  const all = [...nodes.values()];
  const pts = [...routes.values()].flat();
  return {
    nodes, routes, labels: labelSpots(routes),
    lanes: [...span].sort((a, b) => a[0] - b[0]).map(([l, [a, b]]) => ({ index: l, label: label.get(l) ?? `Depth ${l}`, x: a, w: b - a })),
    width: Math.max(0, ...all.map((p) => p.x + p.w), ...pts.map((p) => p.x)),
    height: Math.max(TOP, ...all.map((p) => p.y + p.h), ...pts.map((p) => p.y)) + 4,
  };
}

/** Where each route's count label goes: the middle of its longest horizontal stretch that no other route covers
 * (bundled routes share their trunks), else the middle of its first segment. */
export function labelSpots(routes: Map<string, Pt[]>): Map<string, Pt> {
  const flat = (pts: Pt[]) => pts.slice(1).map((b, i) => [pts[i], b] as const).filter(([a, b]) => Math.abs(a.y - b.y) < 0.5 && a.x !== b.x)
    .map(([a, b]) => ({ y: a.y, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x) }));
  const segs = new Map([...routes].map(([id, pts]) => [id, flat(pts)]));
  const atY = new Map<number, { id: string; y: number; lo: number; hi: number }[]>(); // segments by row: no all-pairs scan
  for (const [id, ss] of segs) for (const s of ss) { const k = Math.round(s.y); atY.set(k, [...(atY.get(k) ?? []), { id, ...s }]); }
  const near = (y: number, id: string) => [-1, 0, 1].flatMap((d) => atY.get(Math.round(y) + d) ?? []).filter((o) => o.id !== id);
  const out = new Map<string, Pt>();
  for (const [id, pts] of routes) {
    let best: { y: number; lo: number; hi: number } | null = null;
    for (const s of segs.get(id)!) {
      // free stretches of s: s minus every other route's overlapping segment on the same y
      let free = [[s.lo, s.hi]];
      for (const o of near(s.y, id)) {
        if (Math.abs(o.y - s.y) >= 0.5) continue;
        free = free.flatMap(([a, b]) => [[a, Math.min(b, o.lo)], [Math.max(a, o.hi), b]].filter(([x, y]) => y - x > 0));
      }
      for (const [a, b] of free) if (!best || b - a > best.hi - best.lo) best = { y: s.y, lo: a, hi: b };
    }
    out.set(id, best && best.hi - best.lo >= 16 ? { x: (best.lo + best.hi) / 2, y: best.y }
      : { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 });
  }
  return out;
}

/** SVG path through orthogonal points with rounded corners (radius r, smaller on short segments). */
export function roundPath(pts: Pt[], r = 8): string {
  if (pts.length < 2) return "";
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
    const k = Math.min(r, Math.hypot(b.x - a.x, b.y - a.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2);
    const to = (p: Pt, q: Pt) => {
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      return { x: p.x + ((q.x - p.x) / len) * k, y: p.y + ((q.y - p.y) / len) * k };
    };
    const p1 = to(b, a);
    const p2 = to(b, c);
    d += ` L${p1.x},${p1.y} Q${b.x},${b.y} ${p2.x},${p2.y}`;
  }
  const z = pts[pts.length - 1];
  return `${d} L${z.x},${z.y}`;
}
