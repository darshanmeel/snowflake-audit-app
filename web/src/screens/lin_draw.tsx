// web/src/screens/lin_draw.tsx -- the lineage diagram: three bands (upstream, the picked objects, downstream), one box
// per object with its kind, freshness and the numbered ticked columns that pass it, and lines in those columns' colours.
// Hover lights one path, click focuses a box, double-click makes it the centre.
import React from "react";
import { fmtInt } from "../format";
import { KINDS } from "./lin_look";
import { n1, shortName } from "./topic_kit";
import type { Fresh } from "./lin_data";

export interface DNode { id: string; level: number; label?: string; sub: string; kind: string; dots: number[]; fresh: Fresh; group?: boolean; title?: string; dropped?: boolean; shared?: number }
// dotted: a write only joined or filtered on its source
export interface DEdge { from: string; to: string; cols: number[]; dashed: boolean; amber: boolean; dotted?: boolean }
/** Ten colours a ticked column can take; past ten they repeat and the number tells them apart. */
export const COL_COLOURS = ["var(--p1)", "var(--p3)", "var(--p6)", "var(--p5)", "var(--p4)", "var(--p2)", "var(--crit)", "var(--p8)", "var(--ok)", "var(--p7)"];
export const colColour = (i: number) => COL_COLOURS[i % COL_COLOURS.length];
const FRESH_WORD: Record<string, string> = { current: "current", recent: "recent", stale: "stale", old: "old" };
const BW = 210, BH = 58, GAP = 22, STEP = 330, TOP = 60, PAD = 18;
const kindColour = (k: string) => (KINDS.find(([x]) => x === k) || KINDS[KINDS.length - 1])[2];
const kindWord = (k: string) => (KINDS.find(([x]) => x === k) || KINDS[KINDS.length - 1])[1].toLowerCase();

interface Placed extends DNode { x: number; y: number; more?: number }
/** Columns by level; in each, boxes sit level with what they link to nearer the centre, so lines run straight. */
function place(nodes: DNode[], edges: DEdge[], per: number): { placed: Placed[]; levels: number[]; rows: number } {
  const levels = [...new Set(nodes.map((n) => n.level))].sort((a, b) => a - b), pos = new Map<string, number>(), lanes = new Map<number, Placed[]>();
  const order = [0, ...levels.filter((l) => l > 0), ...levels.filter((l) => l < 0).reverse()];
  order.forEach((l) => {
    const all = nodes.filter((n) => n.level === l);
    const mid = (n: DNode) => { const ks = edges.map((e) => (l < 0 ? (e.from === n.id ? e.to : null) : (e.to === n.id ? e.from : null))).filter((x): x is string => x != null && pos.has(x)).map((x) => pos.get(x)!); return ks.length ? ks.reduce((a, b) => a + b, 0) / ks.length : 1e9; };
    const kept = [...all].sort((a, b) => mid(a) - mid(b) || a.id.localeCompare(b.id)).slice(0, per).map((n) => ({ ...n, x: 0, y: 0 }) as Placed);
    if (all.length > per) kept.push({ id: `more@${l}`, level: l, sub: "in the list below", kind: "OTHER", dots: [], fresh: "", x: 0, y: 0, more: all.length - per });
    kept.forEach((n, i) => pos.set(n.id, i));
    lanes.set(l, kept);
  });
  const rows = Math.max(1, ...[...lanes.values()].map((x) => x.length));
  levels.forEach((l, i) => (lanes.get(l) || []).forEach((n, j, a) => { n.x = PAD + i * STEP; n.y = TOP + ((rows - a.length) * (BH + GAP)) / 2 + j * (BH + GAP); }));
  return { placed: [...lanes.values()].flat(), levels, rows };
}

/** The objects between the picked ones taken out, their lines joined across them, dashed. */
function foldBetween(nodes: DNode[], edges: DEdge[], hide: Set<string>): { nodes: DNode[]; edges: DEdge[] } {
  const out = new Map<string, DEdge[]>(), joined = new Map<string, DEdge>();
  edges.forEach((e) => out.set(e.from, [...(out.get(e.from) || []), e]));
  nodes.filter((n) => !hide.has(n.id)).forEach((s0) => {
    const stack: [string, number[], boolean][] = (out.get(s0.id) || []).map((e) => [e.to, e.cols, e.dashed]), seen = new Set<string>();
    while (stack.length) {
      const [at, cs, dashed] = stack.pop()!;
      if (seen.has(at)) continue;
      seen.add(at);
      if (!hide.has(at)) { const k = `${s0.id}>${at}`, was = joined.get(k); joined.set(k, { from: s0.id, to: at, cols: [...new Set([...(was?.cols || []), ...cs])], dashed: was ? was.dashed && dashed : dashed, amber: false }); continue; }
      (out.get(at) || []).forEach((e) => stack.push([e.to, e.cols.filter((c) => cs.length === 0 || cs.includes(c)), true]));
    }
  });
  return { nodes: nodes.filter((n) => !hide.has(n.id)), edges: [...joined.values()] };
}

/** Where each box is drawn: the picked ones and what lies on a path between them keep their levels, in the middle
 * band; every other object goes outside it, upstream if it feeds a picked one, downstream if fed by one, counted from
 * the nearest picked one. So an object beside a picked table never sits among the picked. */
export function bandLevels(nodes: DNode[], edges: DEdge[], picked: string[]): DNode[] {
  const pl = nodes.filter((n) => picked.includes(n.id)).map((n) => n.level);
  if (pl.length < 2 || Math.min(...pl) === Math.max(...pl)) return nodes;
  const lo = Math.min(...pl), hi = Math.max(...pl);
  const dist = (fwd: boolean) => {
    const d = new Map<string, number>(picked.map((s) => [s, 0]));
    let edge = [...picked];
    while (edge.length) { const nx: string[] = []; edges.forEach((e) => { const [a, b] = fwd ? [e.from, e.to] : [e.to, e.from]; if (edge.includes(a) && !d.has(b)) { d.set(b, d.get(a)! + 1); nx.push(b); } }); edge = nx; }
    return d;
  };
  const down = dist(true), up = dist(false);
  return nodes.map((n) => {
    if (picked.includes(n.id)) return n;
    const between = down.has(n.id) && up.has(n.id) && n.level > lo && n.level < hi;
    if (between) return n;
    const d = down.get(n.id), u = up.get(n.id);
    return { ...n, level: d != null && (u == null || d <= u) ? hi + d : u != null ? lo - u : n.level };
  });
}

export function Diagram({ nodes: given, edges: allEdges, picked, focus, hoverCol, onFocus, onCentre, onOpenGroup, colsTotal = 0, sensitive, per = 12 }: {
  nodes: DNode[]; edges: DEdge[]; picked: string[]; focus: string | null; hoverCol: number | null;
  onFocus: (id: string) => void; onCentre: (id: string) => void; onOpenGroup?: (id: string) => void; colsTotal?: number; sensitive?: Set<string>; per?: number }) {
  const [hover, setHover] = React.useState<string | null>(null), [scale, setScale] = React.useState(1), [fold, setFold] = React.useState(false);
  const all = bandLevels(given, allEdges, picked);
  // the middle band runs from the leftmost to the rightmost picked object, with whatever lies between them
  const pl = all.filter((n) => picked.includes(n.id)).map((n) => n.level), lo = pl.length ? Math.min(...pl) : 0, hi = pl.length ? Math.max(...pl) : 0;
  const between = all.filter((n) => n.level > lo && n.level < hi && !picked.includes(n.id));
  const { nodes, edges } = fold && between.length ? foldBetween(all, allEdges, new Set(between.map((n) => n.id))) : { nodes: all, edges: allEdges };
  const { placed, levels, rows } = place(nodes, edges, per), at = new Map(placed.map((n) => [n.id, n]));
  const W = PAD * 2 + (levels.length - 1) * STEP + BW, H = TOP + rows * (BH + GAP) + 8;
  // what lights up: one column's hops, or every path through the box under the pointer (or the focused one)
  const lit = React.useMemo(() => {
    if (hoverCol != null) { const es = edges.filter((e) => e.cols.includes(hoverCol)); return { e: new Set(es), n: new Set(es.flatMap((e) => [e.from, e.to])) }; }
    const from = hover || focus;
    if (!from) return null;
    const n = new Set([from]), walk = (fwd: boolean) => { let edge = [from]; for (let i = 0; i < 40 && edge.length; i++) { const nx: string[] = []; edges.forEach((e) => { const [a, b] = fwd ? [e.from, e.to] : [e.to, e.from]; if (edge.includes(a) && !n.has(b)) { n.add(b); nx.push(b); } }); edge = nx; } };
    walk(true); walk(false);
    return { e: new Set(edges.filter((e) => n.has(e.from) && n.has(e.to))), n };
  }, [edges, hover, focus, hoverCol]);
  const band = (from: number, to: number) => { const xs = placed.filter((n) => n.level >= from && n.level <= to).map((n) => n.x); return xs.length ? [Math.min(...xs) - PAD / 2, Math.max(...xs) + BW + PAD / 2] : null; };
  const up = band(-999, lo - 1), me = band(lo, hi), down = band(hi + 1, 999);
  const count = (f: (l: number) => boolean) => nodes.filter((n) => f(n.level)).length, deep = (f: (l: number) => boolean, from: number) => Math.max(0, ...nodes.filter((n) => f(n.level)).map((n) => Math.abs(n.level - from)));
  const bands: [number[] | null, string, string, string][] = [
    [up, "k-ldb-up", "Upstream: where it comes from", count((l) => l < lo) ? `${n1(count((l) => l < lo), "object")}, ${n1(deep((l) => l < lo, lo), "level")}` : "nothing upstream"],
    [me, "k-ldb-me", picked.length > 1 ? `Selected · ${picked.length}${between.length ? ` + ${between.length} between` : ""}` : "This object",
      picked.length === 1 ? shortName(picked[0]) : hi > lo ? `${n1(hi - lo, "level")} apart${fold && between.length ? ", the objects between folded" : ""}` : ""],
    [down, "k-ldb-down", "Downstream: what it feeds", count((l) => l > hi) ? `${n1(count((l) => l > hi), "object")}, ${n1(deep((l) => l > hi, hi), "level")}` : "nothing downstream"]];
  return (
    <div className="k-ld">
      <div className="k-ld-tools" role="group" aria-label="Zoom">
        <button type="button" className="k-btn k-sm2" onClick={() => setScale((s) => Math.max(0.4, s / 1.25))}>Zoom out</button>
        <button type="button" className="k-btn k-sm2" onClick={() => setScale((s) => Math.min(2, s * 1.25))}>Zoom in</button>
        <button type="button" className="k-btn k-sm2" onClick={() => setScale(1)}>Actual size</button>
        {between.length > 0 && <button type="button" className="k-btn k-sm2" aria-pressed={fold} onClick={() => setFold((x) => !x)}>{fold ? `Show the ${n1(between.length, "object")} between` : `Fold the ${fmtInt(between.length)} between`}</button>}
      </div>
      <div className="k-ld-view">
        <svg width={W * scale} height={H * scale} viewBox={`0 0 ${W} ${H}`} role="group" aria-label={`Lineage: ${n1(nodes.length, "object")}`} onMouseLeave={() => setHover(null)}>
          {bands.map(([b, cls, head, sub]) => b && (
            <g key={cls} className={cls}><rect x={b[0]} y={0} width={b[1] - b[0]} height={H} rx={8} />
              <text className="k-ld-bh" x={b[0] + 10} y={18}>{head}</text><text className="k-ld-bs" x={b[0] + 10} y={34}>{sub}</text></g>))}
          {levels.map((l, i) => {
            // picked columns read "step k of n"; the rest of the middle band none; outside it, the level
            const k = [...new Set(pl)].sort((a, b) => a - b).indexOf(l);
            const word = l < lo ? n1(lo - l, "step") + " before" : l > hi ? n1(l - hi, "step") + " after" : picked.length > 1 && k >= 0 ? `step ${k + 1} of ${new Set(pl).size}` : "";
            return word && <text key={l} className="k-ld-lv" x={PAD + i * STEP} y={50}>{word.toUpperCase()}</text>; })}
          {edges.map((e) => {
            const a = at.get(e.from), b = at.get(e.to);
            if (!a || !b || b.x <= a.x) return null;
            const on = !lit || lit.e.has(e), cols = e.cols.length ? e.cols : [-1];
            return cols.map((c, k) => {
              const off = (k - (cols.length - 1) / 2) * 3, y1 = a.y + BH / 2 + off, y2 = b.y + BH / 2 + off;
              const mid = e.amber && k === 0 ? <circle key={`${e.from}>${e.to}>dot`} className="k-ld-amber" cx={(a.x + BW + b.x) / 2} cy={(y1 + y2) / 2} r={5}><title>The source was loaded after this target: the target may be behind</title></circle> : null;
              return [mid, <path key={`${e.from}>${e.to}>${c}`} className={`k-ld-e${e.dotted ? " k-dot" : e.dashed ? " k-dash" : ""}${e.amber ? " k-amber" : ""}${on ? (lit ? " k-hot" : "") : " k-dim"}`}
                style={c >= 0 ? { stroke: colColour(c) } : undefined} d={`M${a.x + BW} ${y1}C${a.x + BW + 60} ${y1} ${b.x - 60} ${y2} ${b.x} ${y2}`}>
                <title>{`${shortName(e.from)} → ${shortName(e.to)}${e.dotted ? ", joined or filtered on by a write" : e.dashed ? ", through a view, declared, or through hidden objects" : ", copied"}${e.amber ? ": the source was loaded after this target" : ""}`}</title></path>];
            });
          })}
          {placed.map((n) => {
            const on = !lit || lit.n.has(n.id), isMe = picked.includes(n.id), fresh = FRESH_WORD[n.fresh], side = isMe ? "me" : n.level < lo ? "up" : n.level > hi ? "down" : "mid";
            const act = n.more ? {} : { role: "button", tabIndex: 0, onMouseEnter: () => setHover(n.id), onFocus: () => setHover(n.id),
              onClick: () => (n.group && onOpenGroup ? onOpenGroup(n.id) : onFocus(n.id)), onDoubleClick: () => !n.group && onCentre(n.id),
              onKeyDown: (ev: React.KeyboardEvent) => { if (ev.key === "Enter") onFocus(n.id); } };
            const name = n.more ? `other ${fmtInt(n.more)}` : n.label ?? shortName(n.id);
            return (
              <g key={n.id} className={`k-ld-b k-side-${side}${isMe ? " k-me" : ""}${focus === n.id ? " k-focus" : ""}${n.group ? " k-group" : ""}${on ? "" : " k-dim"}`} transform={`translate(${n.x} ${n.y})`} {...act}>
                <title>{`${n.title || n.id}${sensitive?.has(n.id) ? " · holds sensitive columns" : ""}`}</title>
                {/* filled by its kind, bordered by its side: upstream, the picked ones, downstream */}
                <rect className="k-ld-r" width={BW} height={BH} rx={6} style={n.more || n.group ? undefined : { fill: `color-mix(in srgb, ${kindColour(n.kind)} 14%, var(--sheet))` }} />
                {isMe && <g className="k-ld-tag" transform={`translate(${BW / 2 - 40} -9)`}><rect width={80} height={15} rx={4} /><text x={40} y={11} textAnchor="middle" style={{ fill: "#fff", fontSize: 9, fontWeight: 700 }}>{picked.length > 1 ? "PICKED" : "THIS OBJECT"}</text></g>}
                {!isMe && (n.shared ?? 0) > 1 && <g className="k-ld-tag k-ld-shared" transform={`translate(${BW - 70} -9)`}><title>{`In the lineage of ${n.shared} picked tables`}</title><rect width={62} height={15} rx={7} /><text x={31} y={11} textAnchor="middle" style={{ fill: "#fff", fontSize: 9, fontWeight: 700 }}>{`shared · ${n.shared}`}</text></g>}
                <text className="k-ld-n" x={12} y={18}>{sensitive?.has(n.id) ? "🔒 " : ""}{name.length > 24 ? `${name.slice(0, 23)}…` : name}</text>
                <text className="k-ld-s" x={12} y={34}>{n.more ? n.sub : n.group ? n.sub : `${kindWord(n.kind)}${n.sub ? `, ${n.sub}` : ""}`}</text>
                {fresh && <g className={`k-ld-f k-f-${n.fresh}`} transform={`translate(${BW - 70} -8)`}><rect width={64} height={17} rx={8} /><circle cx={10} cy={8.5} r={3.5} /><text x={38} y={12.5} textAnchor="middle">{fresh}</text></g>}
                {n.dots.length > 0 && n.dots.length <= 4 && n.dots.map((c, k) => (
                  <g key={c} transform={`translate(${14 + k * 18} 47)`}><circle r={7} style={{ fill: colColour(c) }} /><text className="k-ld-dn" y={3.5} textAnchor="middle">{c + 1}</text></g>))}
                {n.dots.length > 4 && <g transform="translate(10 41)">{n.dots.slice(0, 10).map((c, k) => <rect key={c} x={k * 15} width={13} height={11} rx={2} style={{ fill: colColour(c) }}><title>{`column ${c + 1}`}</title></rect>)}
                  <text className="k-ld-s" x={Math.min(10, n.dots.length) * 15 + 4} y={10}>{`${n.dots.length} of ${colsTotal || n.dots.length}`}</text></g>}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
