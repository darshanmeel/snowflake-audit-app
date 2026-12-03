// web/src/screens/lin_diagram.tsx -- Objects > Lineage > Look at one object: pick one or more tables, tick none (table
// lineage) or up to N columns (column lineage across every table they pass), and read it as a map or as levels.
// The picked tables and columns live in the link (lt, lc), so a copied link opens the same picture.
import React from "react";
import { fmtDayShort, fmtInt } from "../format";
import { useFindingAgg } from "../components/hooks";
import { CxTable } from "../components/cx";
import { LoadingRows } from "../components/kit";
import { useSrc } from "./totals";
import { openProfile } from "../components/profile";
import { HashState } from "../components/hash_state";
import { CsvButton } from "../components/csv";
import type { Link } from "../components/area_lineage_explorer";
import { Gone } from "./cost_kit";
import { SubTab, n1, shortName } from "./topic_kit";
import { LookSearch, Seg } from "./look_parts";
import { KINDS, ROLL, dbOf, kindKey, kindOf, schemaOf, useLinksOf } from "./lin_look";
import { chainsOf, freshOf, lastLoads, levelsOf, useColumnPaths, useTableColumns } from "./lin_data";
import type { ColHop, Fresh } from "./lin_data";
import { Diagram, bandLevels, colColour } from "./lin_draw";
import type { DEdge, DNode } from "./lin_draw";
import { LineageSql } from "./lin_sql";
import { ExplorerGraph } from "./lin_agraph";
import type { ScreenProps } from "./registry";
import type { Row } from "../types";

const DEC = "sf_lin_declared_links", COP = "sf_lin_copied_links", FAR = 20, BIG = 40;
const split = (s: string) => { const i = s.lastIndexOf("|"); return { t: s.slice(0, i), c: s.slice(i + 1) }; };
const fromHash = (k: string) => (HashState.get().get(k) || "").split(",").map((x) => x.trim()).filter(Boolean);
const FRESH_HELP: [Fresh, string][] = [["current", "≤1d"], ["recent", "≤7d"], ["stale", "≤30d"], ["old", ""]];

/** The diagram's objects and lines in table mode, from the object links. */
function tableGraph(picked: string[], links: Link[], max: number, kinds: Map<string, string>, asOf: string | null) {
  const level = levelsOf(picked, links, max), loads = lastLoads(links);
  const nodes: DNode[] = [...level].map(([id, l]) => ({ id, level: l, kind: kinds.get(id) || (picked.includes(id) ? "TABLE" : "OTHER"), dots: [], fresh: freshOf(loads.get(id), asOf),
    sub: loads.get(id) ? `last load ${fmtDayShort(loads.get(id)!.slice(0, 10))}` : "" }));
  const edges: DEdge[] = links.filter((l) => level.has(l.from) && level.has(l.to)).map((l) => ({ from: l.from, to: l.to, cols: [], dashed: !l.copied, dotted: !!l.joined && !l.copied && !l.declared,
    amber: !!(l.copied && loads.get(l.from) && loads.get(l.to) && loads.get(l.from)! > loads.get(l.to)!) }));
  return { nodes, edges };
}

/** The diagram's objects and lines in column mode: one box per object a ticked column passes, its numbers as dots. */
function columnGraph(picked: string[], hops: ColHop[], max: number, kinds: Map<string, string>, asOf: string | null) {
  const pairs = new Map<string, DEdge>(), dots = new Map<string, Set<number>>(), loads = new Map<string, string>();
  hops.forEach((h) => {
    const k = `${h.from}>${h.to}`, e = pairs.get(k) || { from: h.from, to: h.to, cols: [], dashed: h.how === "view", amber: false };
    h.cols.forEach((c) => { if (!e.cols.includes(c)) e.cols.push(c); [h.from, h.to].forEach((n) => dots.set(n, (dots.get(n) || new Set()).add(c))); });
    pairs.set(k, e);
    if (h.how === "copied" && h.last && (!loads.has(h.to) || h.last > loads.get(h.to)!)) loads.set(h.to, h.last);
  });
  const edges = [...pairs.values()].filter((e) => e.from !== e.to);
  const level = levelsOf(picked, edges.map((e) => ({ from: e.from, to: e.to, declared: e.dashed, copied: !e.dashed, columns: 0, writers: 0, last: null })), max);
  edges.forEach((e) => { e.amber = !e.dashed && !e.dotted && !!(loads.get(e.from) && loads.get(e.to) && loads.get(e.from)! > loads.get(e.to)!); });
  const nodes: DNode[] = [...level].map(([id, l]) => ({ id, level: l, kind: kinds.get(id) || (picked.includes(id) ? "TABLE" : "OTHER"), dots: [...(dots.get(id) || [])].sort((a, b) => a - b),
    fresh: freshOf(loads.get(id), asOf), sub: loads.get(id) ? `last load ${fmtDayShort(loads.get(id)!.slice(0, 10))}` : "" }));
  return { nodes, edges: edges.filter((e) => level.has(e.from) && level.has(e.to)) };
}

/** Past ROLL objects: one box per schema at each level, or per database past ROLL schemas. */
function rolled(nodes: DNode[], edges: DEdge[], picked: string[]) {
  const by = (lvl: "schema" | "database") => {
    const key = (n: DNode) => (picked.includes(n.id) ? n.id : `${lvl === "schema" ? schemaOf(n.id) : dbOf(n.id)}@${n.level}`), groups = new Map<string, DNode>(), of = new Map<string, string>();
    nodes.forEach((n) => { const g = key(n); of.set(n.id, g); const x = groups.get(g); if (picked.includes(n.id)) groups.set(g, n);
      else groups.set(g, x ? { ...x, title: `${x.title} · ${n.id}`.slice(0, 400), sub: `${n1(Number(x.sub.split(" ")[0]) + 1, "object")}` }
        : { id: g, level: n.level, label: g.slice(0, g.lastIndexOf("@")), sub: "1 object", kind: "OTHER", dots: [], fresh: "", group: true, title: n.id }); });
    const seen = new Set<string>(), es: DEdge[] = [];
    edges.forEach((e) => { const f = of.get(e.from)!, t = of.get(e.to)!; if (f !== t && !seen.has(`${f}>${t}`)) { seen.add(`${f}>${t}`); es.push({ ...e, from: f, to: t, amber: false }); } });
    return { nodes: [...groups.values()], edges: es, level: lvl };
  };
  const s = by("schema");
  return s.nodes.length > ROLL ? by("database") : s;
}

/** A dropdown of checkboxes: several values at once, with counts, a search and all / none. */
function MultiPick({ label, items, sel, onChange }: { label: string; items: [string, number][]; sel: Set<string>; onChange: (s: Set<string>) => void }) {
  const [q, setQ] = React.useState(""), list = items.filter(([k]) => !q.trim() || k.toLowerCase().includes(q.trim().toLowerCase()));
  const flip = (k: string) => { const n = new Set(sel); if (n.has(k)) n.delete(k); else n.add(k); onChange(n); };
  return (
    <details className="k-mpick">
      <summary className="k-in">{`${label}: ${sel.size ? (sel.size === 1 ? [...sel][0] : `${sel.size} of ${items.length}`) : "all"}`}</summary>
      <div className="k-mpick-pop" role="group" aria-label={label}>
        {items.length > 8 && <input type="search" className="k-in" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`find a ${label.toLowerCase().replace(/s$/, "")}`} aria-label={`Find in ${label}`} />}
        <div className="k-mpick-acts"><button type="button" className="k-textlink k-sm" onClick={() => onChange(new Set(list.map(([k]) => k)))}>all</button><button type="button" className="k-textlink k-sm" onClick={() => onChange(new Set())}>none</button></div>
        <ul>{list.map(([k, n]) => <li key={k}><label><input type="checkbox" checked={sel.has(k)} onChange={() => flip(k)} /> {k} <small className="k-mut">{fmtInt(n)}</small></label></li>)}</ul>
      </div>
    </details>
  );
}

/** How each object connects to the picked ones: its shortest path, upstream objects towards a picked table, downstream
 * ones away from it. */
function pathsTo(nodes: DNode[], edges: DEdge[], starts: string[]): { id: string; way: string; steps: number; path: string[] }[] {
  const walk = (fwd: boolean) => {
    const parent = new Map<string, string>(), dist = new Map<string, number>(starts.map((s) => [s, 0]));
    let edge = [...starts];
    while (edge.length) {
      const nx: string[] = [];
      edges.forEach((e) => { const [a, b] = fwd ? [e.from, e.to] : [e.to, e.from]; if (edge.includes(a) && !dist.has(b)) { dist.set(b, dist.get(a)! + 1); parent.set(b, a); nx.push(b); } });
      edge = nx;
    }
    return { parent, dist };
  };
  const down = walk(true), up = walk(false), chain = (id: string, w: typeof down) => { const out = [id]; let at = id; while (w.parent.has(at)) { at = w.parent.get(at)!; out.push(at); } return out; };
  return nodes.filter((n) => !starts.includes(n.id)).map((n) => {
    const u = up.dist.get(n.id), d = down.dist.get(n.id);
    if (u != null && (d == null || u <= d)) return { id: n.id, way: "upstream", steps: u, path: chain(n.id, up) };
    if (d != null) return { id: n.id, way: "downstream", steps: d, path: chain(n.id, down).reverse() };
    return { id: n.id, way: "–", steps: 0, path: [n.id] };
  }).sort((a, b) => a.way.localeCompare(b.way) || a.steps - b.steps || a.id.localeCompare(b.id));
}

function PathTable({ x, tag }: { x: { all: DNode[]; edges: DEdge[]; starts: string[] }; tag: string }) {
  const rows = pathsTo(x.all, x.edges, x.starts);
  if (!rows.length) return null;
  return (
    <details className="k-fold"><summary>How each object connects <small>{`${n1(rows.length, "path")} to ${x.starts.map(shortName).join(", ")}`}</small></summary><div>
      <CxTable ariaLabel={`How each object connects to ${x.starts.join(", ")}`} noun="paths" n={25} minWidth={760} cols={[{ label: "Object", width: "minmax(180px, 1.2fr)" }, { label: "Way" }, { label: "Steps", num: true }, { label: "Path", width: "minmax(320px, 3fr)" }]}
        rows={rows.map((r) => ({ key: r.id, cells: [shortName(r.id), r.way, fmtInt(r.steps), r.path.map(shortName).join(" → ")] }))} />
      <CsvButton fileName={`lineage-paths-${tag}`} label={`CSV, ${n1(rows.length, "path")}`} rows={rows} columns={[
        { label: "object", value: (r) => r.id }, { label: "way", value: (r) => r.way }, { label: "steps", value: (r) => r.steps }, { label: "path", value: (r) => r.path.join(" -> ") }]} />
    </div></details>
  );
}

/** Levels: the same objects as lists, one per level, in the three bands; for a lineage too big to draw. */
function Levels({ nodes, picked, focus, onFocus }: { nodes: DNode[]; picked: string[]; focus: string | null; onFocus: (id: string) => void }) {
  const levels = [...new Set(nodes.map((n) => n.level))].sort((a, b) => a - b), pl = nodes.filter((n) => picked.includes(n.id)).map((n) => n.level);
  const lo = pl.length ? Math.min(...pl) : 0, hi = pl.length ? Math.max(...pl) : 0;
  const band = (title: string, ls: number[]) => ls.length > 0 && (
    <section className="k-ldl-band"><h3 className="k-tk-h3">{title}</h3>
      {ls.map((l) => { const list = nodes.filter((n) => n.level === l);
        const chips = (xs: DNode[]) => <ul>{xs.slice(0, 200).map((n) => (
          <li key={n.id}><button type="button" className={`k-ldl-o${focus === n.id ? " k-on" : ""}`} onClick={() => onFocus(n.id)} title={n.id}>
            <i style={{ background: kindOf(n.kind)[2] }} />{n.label ?? shortName(n.id)}<small>{` ${kindOf(n.kind)[1].toLowerCase()}${n.fresh ? ` · ${n.fresh}` : ""}`}</small>
            {n.dots.slice(0, 6).map((c) => <span key={c} className="k-ldl-dot" style={{ background: colColour(c) }}>{c + 1}</span>)}</button></li>))}
          {xs.length > 200 && <li className="k-mut">{`and ${fmtInt(xs.length - 200)} more: narrow with the filters`}</li>}</ul>;
        // past 20 objects a level reads as its schemas, each with its count, opened on a click
        const bySch = new Map<string, DNode[]>(); list.forEach((n) => bySch.set(schemaOf(n.id), [...(bySch.get(schemaOf(n.id)) || []), n]));
        return (
        <div key={l} className="k-ldl-lv"><b>{list.some((n) => picked.includes(n.id)) ? (picked.length > 1 ? "Picked" : "This object") : `Level ${l > 0 ? "+" : ""}${l}`} <small className="k-mut">{n1(list.length, "object")}{list.length > 20 ? `, in ${n1(bySch.size, "schema")}` : ""}</small></b>
          {list.length <= 20 ? chips(list) : <div className="k-ldl-sch">{[...bySch].sort((a, b) => b[1].length - a[1].length).map(([sch, xs]) => (
            <details key={sch}><summary>{sch} <small className="k-mut">{n1(xs.length, "object")}</small></summary>{chips(xs)}</details>))}</div>}</div>); })}
    </section>);
  return <div className="k-ldl">{band("Upstream: where it comes from", levels.filter((l) => l < lo))}{band(picked.length > 1 ? "The picked objects and what lies between them" : "This object", levels.filter((l) => l >= lo && l <= hi))}{band("Downstream: what it feeds", levels.filter((l) => l > hi))}</div>;
}

/** The tables' whole lineage with the ticked columns on it: each box's dots and each line's columns; boxes and lines
 * the columns only reach (through a view's base) are added. */
function withColumns(g: { nodes: DNode[]; edges: DEdge[] }, cg: { nodes: DNode[]; edges: DEdge[] }) {
  const cn = new Map(cg.nodes.map((n) => [n.id, n])), ce = new Map(cg.edges.map((e) => [`${e.from}>${e.to}`, e]));
  const nodes = g.nodes.map((n) => (cn.has(n.id) ? { ...n, dots: cn.get(n.id)!.dots } : n)), have = new Set(nodes.map((n) => n.id));
  const edges = g.edges.map((e) => { const c = ce.get(`${e.from}>${e.to}`); return c ? { ...e, cols: c.cols } : e; }), haveE = new Set(edges.map((e) => `${e.from}>${e.to}`));
  return { nodes: [...nodes, ...cg.nodes.filter((n) => !have.has(n.id))], edges: [...edges, ...cg.edges.filter((e) => !haveE.has(`${e.from}>${e.to}`))] };
}

const TOP_COLS = 10;  // columns a table shows before "show all": the ones with the most lineage

export function LineageDiagram(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, meta: Row = p.meta || {};
  const maxT = Number(meta.lineage_max_tables) || 5, maxC = Number(meta.lineage_max_columns) || 10, asOf = meta.as_of_date ? String(meta.as_of_date) : null;
  const [tables, setTables] = React.useState<string[]>(() => fromHash("lt").slice(0, maxT)), [cols, setCols] = React.useState<string[]>(() => fromHash("lc").slice(0, maxC));
  const [view, setView] = React.useState<"auto" | "map" | "levels" | "table">("auto"), [focus, setFocus] = React.useState<string | null>(null), [hoverCol, setHoverCol] = React.useState<number | null>(null);
  const [steps, setSteps] = React.useState("all"), [part, setPart] = React.useState(""), [lk, setLk] = React.useState(""), [kd, setKd] = React.useState<Set<string>>(new Set());
  const [dbSel, setDbSel] = React.useState<Set<string>>(new Set()), [schSel, setSchSel] = React.useState<Set<string>>(new Set()), [exclude, setExclude] = React.useState(false);
  const [showDropped, setShowDropped] = React.useState(false), [common, setCommon] = React.useState(false);
  // columns ticked: every table in the lineage with the columns on it, or only where the ticked columns go
  const [colsOnly, setColsOnly] = React.useState(false);
  const [hasCol, setHasCol] = React.useState(""), [toDiagram, setToDiagram] = React.useState(true), [way, setWay] = React.useState<"both" | "up" | "down">("both"), [oneGraph, setOneGraph] = React.useState(false);
  const flipIn = (set: React.Dispatch<React.SetStateAction<Set<string>>>, k: string) => set((was) => { const n = new Set(was); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const [colFind, setColFind] = React.useState("");
  // the column list: a fold per table, the first open; each shows its busiest columns until asked for all
  const [opened, setOpened] = React.useState<Record<string, boolean>>({}), [full, setFull] = React.useState<Record<string, boolean>>({});
  // the picture's look: the access explorer's graph, or our own; kept per browser
  const [look, setLook] = React.useState<"explorer" | "classic">(() => { try { return localStorage.getItem("lineage_look") === "classic" ? "classic" : "explorer"; } catch { return "explorer"; } });
  const pickLook = (v: "explorer" | "classic") => { setLook(v); try { localStorage.setItem("lineage_look", v); } catch { /* private window */ } };
  React.useEffect(() => { HashState.set({ lt: tables.join(",") || null, lc: cols.join(",") || null }); }, [tables, cols]);
  const max = steps === "all" ? FAR : Number(steps);
  // suggestions while nothing is picked: the most linked objects
  const top = useFindingAgg(by[COP] ? COP : null, f.window, f.accountIds, ["source_fqn"], "count", null, { top: 12 }), top2 = useFindingAgg(by[DEC] ? DEC : null, f.window, f.accountIds, ["source_fqn"], "count", null, { top: 12 });
  const ticked = cols.map(split), q = useLinksOf(cols.length && colsOnly ? [] : tables, max, p), paths = useColumnPaths(ticked, max, p), tcols = useTableColumns(tables, p);
  // tables with a sensitive column carry a lock
  const sens = useSrc("sf_gov_sensitive_columns_unprotected", f, by, 5000), sensitive = new Set((sens.rows || []).map((r) => String(r.table_fqn || "").toUpperCase()).filter(Boolean));
  const pick = (t: string) => setTables((was) => (was.includes(t) ? was : [...was, t].slice(-maxT)));
  const centre = (t: string) => { setTables([t]); setCols([]); setFocus(null); };
  const flipCol = (k: string) => setCols((was) => (was.includes(k) ? was.filter((x) => x !== k) : was.length >= maxC ? was : [...was, k]));

  const suggest = [...(top.phase === "ready" && top.data?.groups ? top.data.groups : []), ...(top2.phase === "ready" && top2.data?.groups ? top2.data.groups : [])]
    .map((g: Row) => [String(g.key[0]), Number(g.value) || 0] as [string, number]).filter(([k]) => k && k !== "null").sort((a, b) => b[1] - a[1]).filter(([k], i, a) => a.findIndex(([x]) => x === k) === i).slice(0, 10);
  const colMode = cols.length > 0, colPath = colMode && colsOnly, loading = colMode ? paths.loading || (!colsOnly && q.loading) : q.loading;
  // Picked tables in one chain share a picture; tables that only meet through shared objects get one picture each.
  const links = colPath ? paths.hops.map((h) => ({ from: h.from, to: h.to, declared: false, copied: true, columns: 0, writers: 0, last: null }))
    : q.links.filter((l) => !lk || (lk === "both" ? l.declared && l.copied : lk === "declared" ? l.declared : lk === "joined" ? !!l.joined : l.copied));
  const chains = !tables.length || loading ? [] : oneGraph ? [tables] : chainsOf(tables, links);
  // Way keeps one side: what it comes from, or what it feeds
  const sided = (g: { nodes: DNode[]; edges: DEdge[] }, starts: string[]) => {
    if (way === "both") return g;
    const pl = g.nodes.filter((n) => starts.includes(n.id)).map((n) => n.level), lo = Math.min(0, ...pl), hi = Math.max(0, ...pl);
    const keep = new Set(g.nodes.filter((n) => (way === "up" ? n.level <= hi : n.level >= lo)).map((n) => n.id));
    return { nodes: g.nodes.filter((n) => keep.has(n.id)), edges: g.edges.filter((e) => keep.has(e.from) && keep.has(e.to)) };
  };
  const dead = colPath ? paths.dead : colMode ? new Set([...q.dead, ...paths.dead]) : q.dead;
  const marked = (g: { nodes: DNode[]; edges: DEdge[] }) => ({ ...g, nodes: g.nodes.map((n) => (dead.has(n.id) ? { ...n, dropped: true, sub: n.sub ? `dropped · ${n.sub}` : "dropped" } : n)) });
  const base = (starts: string[]) => sided(marked(colPath ? columnGraph(starts, paths.hops, max, paths.kinds, asOf)
    : colMode ? withColumns(tableGraph(starts, links, max, q.kinds, asOf), columnGraph(starts, paths.hops, max, paths.kinds, asOf)) : tableGraph(starts, links, max, q.kinds, asOf)), starts);
  // shared: how many picked tables have a box in their own lineage, up or down at any level (2 or more picked)
  // what each pick reaches on its own: up and down, never through another pick, so a view and the table it is built
  // on do not share everything behind the table
  const reachOf = tables.length > 1 && !loading ? tables.map((t) => {
    const g = base([t]), stop = new Set(tables.filter((x) => x !== t)), seen = new Set<string>([t]);
    ([true, false] as const).forEach((fwd) => { let edge = [t]; while (edge.length) { const nx: string[] = []; g.edges.forEach((e) => { const [a1, b1] = fwd ? [e.from, e.to] : [e.to, e.from]; if (edge.includes(a1) && !seen.has(b1) && !stop.has(b1)) { seen.add(b1); nx.push(b1); } }); edge = nx; } });
    return seen;
  }) : [];
  const sharedN = (id: string) => (tables.includes(id) ? 0 : reachOf.filter((s) => s.has(id)).length);
  const build = (starts: string[]) => { const g = base(starts); return reachOf.length ? { ...g, nodes: g.nodes.map((n) => (sharedN(n.id) > 1 ? { ...n, shared: sharedN(n.id) } : n)) } : g; };
  const raw = chains.map(build), union = new Map<string, DNode>(); raw.forEach((x) => x.nodes.forEach((n) => { if (!union.has(n.id)) union.set(n.id, n); }));
  const total = union.size, kindCount = new Map<string, number>(); [...union.values()].filter((n) => !tables.includes(n.id)).forEach((n) => kindCount.set(n.kind, (kindCount.get(n.kind) || 0) + 1));
  const others = [...union.values()].filter((n) => !tables.includes(n.id));
  const count = (key: (n: DNode) => string, xs: DNode[]) => { const m = new Map<string, number>(); xs.forEach((n) => m.set(key(n), (m.get(key(n)) || 0) + 1)); return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); };
  const dbs = count((n) => dbOf(n.id), others), schs = count((n) => schemaOf(n.id), others.filter((n) => !dbSel.size || dbSel.has(dbOf(n.id))));
  const word = part.trim().toLowerCase(), colWord = hasCol.trim().toUpperCase(), filtering = !!(dbSel.size || schSel.size || word || colWord);
  // Has a column: the objects whose lineage shows a column of that name
  const withCol = new Set<string>(); if (colWord) { (colMode ? paths.hops : []).forEach((h) => { if (h.fromCol.includes(colWord)) withCol.add(h.from); if (h.toCol.includes(colWord)) withCol.add(h.to); }); }
  const colLists = useTableColumns(colWord && !colMode ? others.slice(0, 400).map((n) => n.id) : [], p);
  colLists?.forEach((cs, t) => { if (cs.some((c) => c.c.includes(colWord))) withCol.add(t); });
  const hit = (n: DNode) => (!dbSel.size || dbSel.has(dbOf(n.id))) && (!schSel.size || schSel.has(schemaOf(n.id)))
    && (!word || n.id.toLowerCase().includes(word) !== exclude) && (!colWord || withCol.has(n.id));
  const on = filtering && toDiagram;
  /** One chain's picture after the type filter, the other filters and the rollup. */
  const shape = (g0: { nodes: DNode[]; edges: DEdge[] }, starts: string[]) => {
  let g = g0;
  if (!showDropped && g.nodes.some((n) => n.dropped && !starts.includes(n.id))) {
    // A dropped table feeds nothing today: it goes with its lines, and so does whatever only it linked to the picked ones.
    const live = new Set(g.nodes.filter((n) => starts.includes(n.id) || !n.dropped).map((n) => n.id)), es = g.edges.filter((e) => live.has(e.from) && live.has(e.to));
    const keep = new Set(starts);
    ([true, false] as const).forEach((fwd) => { let edge = [...starts]; while (edge.length) { const nx: string[] = []; es.forEach((e) => { const [a, b] = fwd ? [e.from, e.to] : [e.to, e.from]; if (edge.includes(a) && !keep.has(b)) { keep.add(b); nx.push(b); } }); edge = nx; } });
    g = { nodes: g.nodes.filter((n) => keep.has(n.id)), edges: es.filter((e) => keep.has(e.from) && keep.has(e.to)) };
  }
  if (kd.size) {
    // kinds left out go entirely, and their lines join across them: TABLE -> stage -> TABLE reads TABLE -> TABLE, dashed
    const shownIds = new Set(g.nodes.filter((n) => starts.includes(n.id) || kd.has(n.kind)).map((n) => n.id)), out = new Map<string, DEdge[]>();
    g.edges.forEach((e) => out.set(e.from, [...(out.get(e.from) || []), e]));
    const joined = new Map<string, DEdge>();
    shownIds.forEach((s0) => {
      const stack: [string, number[], boolean][] = (out.get(s0) || []).map((e) => [e.to, e.cols, e.dashed]), seen = new Set<string>();
      while (stack.length) {
        const [at, cs, dashed] = stack.pop()!;
        if (seen.has(at)) continue;
        seen.add(at);
        if (shownIds.has(at)) { const k = `${s0}>${at}`, was = joined.get(k); joined.set(k, { from: s0, to: at, cols: [...new Set([...(was?.cols || []), ...cs])], dashed: was ? was.dashed && dashed : dashed, amber: false }); continue; }
        (out.get(at) || []).forEach((e) => stack.push([e.to, e.cols.filter((c) => cs.length === 0 || cs.includes(c)), true]));
      }
    });
    g.edges.forEach((e) => { const j = joined.get(`${e.from}>${e.to}`); if (j && shownIds.has(e.from) && shownIds.has(e.to)) { j.amber = e.amber; j.dashed = e.dashed; } });
    g = { nodes: g.nodes.filter((n) => shownIds.has(n.id)), edges: [...joined.values()] };
  }
  if (common && g.nodes.some((n) => (n.shared ?? 0) > 1)) {
    // only what they share: the picks, the shared boxes and every box on a line between the two
    const walk = (from: string[], fwd: boolean) => { const seen = new Set(from); let edge = [...from]; while (edge.length) { const nx: string[] = []; g.edges.forEach((e) => { const [a, b] = fwd ? [e.from, e.to] : [e.to, e.from]; if (edge.includes(a) && !seen.has(b)) { seen.add(b); nx.push(b); } }); edge = nx; } return seen; };
    const sh = g.nodes.filter((n) => (n.shared ?? 0) > 1).map((n) => n.id), pf = walk(starts, true), pb = walk(starts, false), sf = walk(sh, true), sb = walk(sh, false);
    const keep = new Set([...starts, ...sh, ...g.nodes.map((n) => n.id).filter((x) => (pf.has(x) && sb.has(x)) || (pb.has(x) && sf.has(x)))]);
    g = { nodes: g.nodes.filter((n) => keep.has(n.id)), edges: g.edges.filter((e) => keep.has(e.from) && keep.has(e.to)) };
  }
  const all = g.nodes;
  let matches = 0;
  if (on) {
    // a match keeps every object on its way back to the picked ones
    const keep = new Set(starts), lv = new Map(all.map((n) => [n.id, n.level])), home = (id: string) => Math.min(...starts.map((s) => Math.abs((lv.get(id) ?? 99) - (lv.get(s) ?? 0))));
    let edge = all.filter((n) => !starts.includes(n.id) && hit(n)).map((n) => n.id); matches = edge.length;
    edge.forEach((x) => keep.add(x));
    while (edge.length) { const nx: string[] = []; g.edges.forEach((e) => { [[e.to, e.from], [e.from, e.to]].forEach(([a, b]) => { if (edge.includes(a) && !keep.has(b) && home(b) < home(a)) { keep.add(b); nx.push(b); } }); }); edge = nx; }
    g = { nodes: all.filter((n) => keep.has(n.id)), edges: g.edges.filter((e) => keep.has(e.from) && keep.has(e.to)) };
  }
  const objects = g.nodes.filter((n) => !starts.includes(n.id)).length, roll = !colPath && objects > ROLL ? rolled(g.nodes, g.edges, starts) : null;
  const shown = roll ? { nodes: roll.nodes, edges: roll.edges } : g, useLevels = view === "levels" || (view === "auto" && objects > BIG);
  return { all, matches, objects, roll, shown, useLevels, starts, edges: g.edges, kept: g.nodes };
  };
  const pics = raw.map((g0, i) => shape(g0, chains[i]));
  const listed = (xs: DNode[]) => xs.filter((n) => !tables.includes(n.id) && (!filtering || hit(n)));
  // the objects more than one picture holds, each with its level from every picked table that reaches it
  const levelIn = raw.map((x) => new Map(x.nodes.map((n) => [n.id, n.level])));
  const sharedChains = oneGraph ? chainsOf(tables, links) : chains, sharedIn = oneGraph ? sharedChains.map((c) => new Map(build(c).nodes.map((n) => [n.id, n.level]))) : levelIn;
  const shared = sharedChains.length > 1 ? listed([...union.values()]).filter((n) => sharedIn.filter((m) => m.has(n.id)).length > 1)
    .map((n) => ({ n, lv: sharedChains.map((_c, i) => (sharedIn[i].has(n.id) ? sharedIn[i].get(n.id)! : null)) })) : [];
  const signed = (v: number | null) => (v == null ? "–" : v > 0 ? `+${v}` : String(v));
  const all = [...union.values()], matches = pics.reduce((a, x) => a + x.matches, 0);
  const nUp = all.filter((n) => n.level < 0).length, nDown = all.filter((n) => n.level > 0 && !tables.includes(n.id)).length, far = Math.max(0, ...all.map((n) => Math.abs(n.level)));
  const say = !tables.length ? "Pick a table to see where it comes from and where it goes."
    : colMode ? `${n1(cols.length, "column")} ${cols.length === 1 ? "flows" : "flow"} through ${n1(all.length - tables.length, "other object")}, up to ${n1(far, "level")} away.`
    : `${tables.length > 1 ? `The ${tables.length} picked tables get` : "Gets"} data from ${n1(nUp, "object")} and ${tables.length > 1 ? "feed" : "feeds"} ${fmtInt(nDown)}, up to ${n1(far, "level")} away.`;
  const fnode = focus ? all.find((n) => n.id === focus) : null;
  const openGroup = (level: string | undefined) => (id: string) => { const k = id.slice(0, id.lastIndexOf("@")); if (level === "schema") { setDbSel(new Set([dbOf(k)])); setSchSel(new Set([k])); } else { setDbSel(new Set([k])); setSchSel(new Set()); } };
  if (!by[DEC] && !by[COP]) return <SubTab p={p} title="Lineage is not shown"><Gone title="Lineage is not shown" why="the lineage checks are not in this export" /></SubTab>;
  const hopRows = colMode ? paths.hops.flatMap((h) => h.cols.map((c) => ({ c, h }))).sort((a, b) => a.c - b.c) : [];

  return (
    <SubTab p={p} title={say}>
      <section className="k-sec k-ldp">
        <div className="k-lookbar">
          {tables.length < maxT ? <LookSearch windowDays={f.window} onPick={pick} label={tables.length ? "+ Add table" : "Pick a table, view or other object"} /> : <span className="k-sm k-mut">{`${maxT} of ${maxT} tables picked: remove one to add another`}</span>}
          {tables.map((t) => <span key={t} className="k-ldchip" title={t}>{shortName(t)}<button type="button" aria-label={`Remove ${t}`} onClick={() => { setTables((w) => w.filter((x) => x !== t)); setCols((w) => w.filter((x) => split(x).t !== t)); }}>×</button></span>)}
          {tables.length > 0 && <Seg label="Look" value={look} onPick={pickLook} options={[["explorer", "Explorer"], ["classic", "Classic"]]} />}
          {tables.length > 0 && <Seg label="View" value={view} onPick={setView} options={[["auto", "Auto"], ["map", "Graph"], ["levels", "Levels"], ["table", `Table ${fmtInt(others.length)}`]]} />}
        </div>
        {!tables.length ? (
          <div><p className="k-sm k-mut">Search by any part of a name. Then tick none of its columns for the table lineage, or up to {maxC} to follow only those, across every table they pass.</p>
            {suggest.length > 0 && <div className="k-ldsuggest"><span className="k-sm k-mut">Most linked:</span>{suggest.map(([k, n]) => <button key={k} type="button" className="k-ldchip k-go" onClick={() => pick(k)} title={k}>{`${shortName(k)} · ${fmtInt(n)}`}</button>)}</div>}</div>
        ) : (
          <div className="k-ldgrid">
            <aside className="k-ldcols" aria-label="Columns of the picked tables">
              <div className="k-ldcols-tools"><input type="search" className="k-in" value={colFind} onChange={(e) => setColFind(e.target.value)} placeholder="column name" aria-label="Columns whose name holds" />
                <span className="k-xs k-mut">{`${cols.length} of ${maxC} ticked`}</span></div>
              {tables.map((t, ti) => { const list = (tcols?.get(t) || []).filter((c) => !colFind.trim() || c.c.toLowerCase().includes(colFind.trim().toLowerCase())), withLin = list.filter((c) => c.inn + c.out > 0);
                const ticks = cols.filter((k) => split(k).t === t).length, isOpen = opened[t] ?? (ti === 0 || ticks > 0);
                const all = full[t] || !!colFind.trim(), shown = all ? list : list.filter((c, n) => (n < TOP_COLS && c.inn + c.out > 0) || cols.includes(`${t}|${c.c}`));
                return (
                  <details key={t} className="k-ldcols-t" open={isOpen} onToggle={(e) => { const o = (e.target as HTMLDetailsElement).open; if (o !== isOpen) setOpened((w) => ({ ...w, [t]: o })); }}>
                    <summary title={t}><b>{shortName(t)}</b><small className="k-mut">{tcols ? `${fmtInt(withLin.length)} of ${fmtInt(list.length)} with lineage${ticks ? ` · ${ticks} ticked` : ""}` : "…"}</small></summary>
                    <div className="k-ldcols-btns"><button type="button" className="k-btn k-sm2" disabled={!withLin.length || cols.length >= maxC} onClick={() => setCols((w) => [...w, ...withLin.map((c) => `${t}|${c.c}`).filter((k) => !w.includes(k))].slice(0, maxC))}>Tick all with lineage</button>
                      <button type="button" className="k-btn k-sm2" disabled={!cols.some((k) => split(k).t === t)} onClick={() => setCols((w) => w.filter((k) => split(k).t !== t))}>Untick all</button></div>
                    {!tcols ? <LoadingRows rows={3} /> : !list.length ? <p className="k-xs k-mut">No column recorded for it.</p> : (
                      <ul>{shown.slice(0, 80).map((c) => { const k = `${t}|${c.c}`, i = cols.indexOf(k), lin = c.inn + c.out > 0;
                        return <li key={k}><button type="button" className={`k-ldcol${i >= 0 ? " k-on" : ""}`} aria-pressed={i >= 0} disabled={!lin || (i < 0 && cols.length >= maxC)}
                          onClick={() => flipCol(k)} onMouseEnter={() => i >= 0 && setHoverCol(i)} onMouseLeave={() => setHoverCol(null)}>
                          {i >= 0 && <span className="k-ldl-dot" style={{ background: colColour(i) }}>{i + 1}</span>}<span className="k-ldcol-n">{c.c}</span><small>{lin ? `${c.inn} in · ${c.out} out` : "no lineage"}</small></button></li>; })}
                        {shown.length > 80 && <li className="k-xs k-mut">{`and ${fmtInt(shown.length - 80)} more: type part of a name`}</li>}
                        {!colFind.trim() && list.length > shown.length && <li><button type="button" className="k-btn k-sm2" onClick={() => setFull((w) => ({ ...w, [t]: true }))}>{`show all ${fmtInt(list.length)} columns`}</button></li>}
                        {!colFind.trim() && full[t] && list.length > TOP_COLS && <li><button type="button" className="k-btn k-sm2" onClick={() => setFull((w) => ({ ...w, [t]: false }))}>{`busiest ${TOP_COLS} only`}</button></li>}</ul>)}
                  </details>); })}
            </aside>
            <div className="k-ldmain">
              <div className="k-ldfilters" role="group" aria-label="Filters">
                <div className="k-ldfrow"><b>Show</b>
                  <label className="k-sm">Way <select className="k-in" value={way} onChange={(e) => setWay(e.target.value as "both" | "up" | "down")}><option value="both">upstream and downstream</option><option value="up">upstream only</option><option value="down">downstream only</option></select></label>
                  <label className="k-sm">Steps <select className="k-in" value={steps} onChange={(e) => setSteps(e.target.value)}><option value="1">1 each way</option><option value="2">2 each way</option><option value="all">{`all, up to ${FAR}`}</option></select></label>
                  {(() => { const n = [...union.values()].filter((x) => x.dropped && !tables.includes(x.id)).length; return n > 0 && <label className="k-sm" title="Tables and views dropped since: OBJECT_DEPENDENCIES and old copies still name them"><input type="checkbox" checked={showDropped} onChange={(e) => setShowDropped(e.target.checked)} /> {`show dropped (${fmtInt(n)})`}</label>; })()}
                  {[...union.values()].some((n) => (n.shared ?? 0) > 1) && <label className="k-sm">Show <select className="k-in" value={common ? "shared" : ""} onChange={(e) => setCommon(e.target.value === "shared")}><option value="">everything</option><option value="shared">only what they share</option></select></label>}
                  {!colPath && <label className="k-sm">How <select className="k-in" value={lk} onChange={(e) => setLk(e.target.value)}><option value="">declared, copied and joined</option><option value="declared">declared</option><option value="copied">copied</option><option value="joined">joined or filtered only</option><option value="both">declared and copied at once</option></select></label>}</div>
                <div className="k-ldfrow"><b>Types</b><span className="k-lgkinds" role="group" aria-label="Object types to show, several at once; none picked shows all; the rest are left out and their lines joined">{KINDS.filter(([k]) => kindCount.has(k)).map(([k, w, c]) => (
                  <button key={k} type="button" className="k-lgkind" aria-pressed={kd.has(k)} onClick={() => flipIn(setKd, k)}><i style={{ background: c }} />{w} <small>{fmtInt(kindCount.get(k)!)}</small></button>))}</span></div>
                {(dbs.length > 1 || schs.length > 1) && <div className="k-ldfrow"><b>Where</b>
                  {dbs.length > 1 && <MultiPick label="Databases" items={dbs} sel={dbSel} onChange={(s) => { setDbSel(s); setSchSel(new Set()); }} />}
                  {schs.length > 1 && <MultiPick label="Schemas" items={schs} sel={schSel} onChange={setSchSel} />}</div>}
                <div className="k-ldfrow"><b>Names</b>
                  <input type="search" className="k-in" value={part} onChange={(e) => setPart(e.target.value)} placeholder="object name holds" aria-label="Objects whose name holds" />
                  <label className="k-sm"><input type="checkbox" checked={exclude} onChange={(e) => setExclude(e.target.checked)} /> exclude matches</label>
                  <input type="search" className="k-in" value={hasCol} onChange={(e) => setHasCol(e.target.value)} placeholder="has a column" aria-label="Objects with a column whose name holds" />
                  <label className="k-sm"><input type="checkbox" checked={toDiagram} onChange={(e) => setToDiagram(e.target.checked)} /> apply to the diagram (hidden objects are bridged)</label>
                  {filtering && <span className="k-sm k-mut">{`${n1(listed([...union.values()]).length, "object")} of ${fmtInt(others.length)} match${toDiagram ? "; the objects on the way to them stay" : ": the lists and CSVs only"}`}</span>}
                  {(filtering || kd.size > 0) && <button type="button" className="k-textlink k-sm" onClick={() => { setDbSel(new Set()); setSchSel(new Set()); setPart(""); setExclude(false); setHasCol(""); setKd(new Set()); }}>Reset filters</button>}</div>
              </div>
              {colMode && <label className="k-sm">Tables <select className="k-in" value={colsOnly ? "cols" : ""} onChange={(e) => setColsOnly(e.target.value === "cols")}><option value="">every table in their lineage</option><option value="cols">only where the ticked columns go</option></select></label>}
              {colMode && <div className="k-ldchips">{cols.map((k, i) => (
                <button key={k} type="button" className="k-ldchip" onMouseEnter={() => setHoverCol(i)} onMouseLeave={() => setHoverCol(null)} onClick={() => flipCol(k)} title="Untick">
                  <span className="k-ldl-dot" style={{ background: colColour(i) }}>{i + 1}</span>{`${shortName(split(k).t)}.${split(k).c}`} ×</button>))}</div>}
              <p className="k-xs k-mut">{colMode ? "Hover a column: its path · a number on a box: a ticked column through it" : "Hover: path · click: details · double-click: centre"}</p>
              {loading ? <LoadingRows rows={8} /> : (colMode ? paths.why : q.why) && !all.length ? <Gone title="Lineage could not be read" why={String(colMode ? paths.why : q.why)} />
                : total <= tables.length ? <p className="k-sm k-mut k-none">{colPath ? "No recorded copy into or out of the ticked columns in the last year." : "No recorded link: nothing declared on it, and no query copied it in the last year. A table filled by a pipe, a stage or a tool outside Snowflake has none."}</p>
                : on && !matches ? <p className="k-sm k-mut k-none">No linked object matches the filters.</p>
                : <>{pics.length > 1 && <p className="k-sm k-ld-note">{shared.length ? `The picked tables are not in each other's lineage, so each has its own picture. They share ${n1(shared.length, "object")}, listed below with the level from each.`
                    : `These tables share no lineage: neither is in the other's, and no object is in both. Each has its own picture.`}</p>}
                  {pics.map((x) => (
                  <div key={x.starts.join(",")} className="k-ldpic">
                    {pics.length > 1 && <h3 className="k-tk-h3">{`Lineage of ${x.starts.map(shortName).join(" and ")}`}</h3>}
                    {x.all.length <= x.starts.length ? <p className="k-sm k-mut k-none">{on || kd.size ? "No linked object matches the filters." : "No recorded link for it."}</p>
                    : view === "table" ? (() => {
                        // the picture as data: its objects, then every line between them, each with a CSV
                        const objs = listed(x.all).sort((a, b) => a.level - b.level || a.id.localeCompare(b.id)), ids = new Set([...x.starts, ...objs.map((n) => n.id)]);
                        const lines = x.edges.filter((e) => ids.has(e.from) && ids.has(e.to)), lv = new Map(x.all.map((n) => [n.id, n.level]));
                        const how = (e: DEdge) => (colPath ? (e.dashed ? "read through a view" : "copied by a write") : e.dotted ? "joined or filtered on by a write" : e.dashed ? "declared, or across hidden objects" : "copied by a write");
                        const side = (n: DNode) => (x.starts.includes(n.id) ? "picked" : n.level < Math.min(...x.starts.map((s) => lv.get(s) ?? 0)) ? "upstream" : "downstream");
                        const tag = x.starts.map(shortName).join("-");
                        return <>
                          <h3 className="k-tk-h3">{`Objects · ${fmtInt(objs.length)}`}</h3>
                          <CxTable ariaLabel={`Lineage of ${x.starts.join(", ")}`} noun="objects" n={25} cols={[{ label: "Object", width: "minmax(220px, 2fr)" }, { label: "Type" }, { label: "Side" }, { label: "Level", num: true }, { label: "Last load", num: true }, { label: "Fresh" }, ...(colMode ? [{ label: "Ticked columns" }] : [])]}
                            rows={objs.map((n) => ({ key: n.id, onOpen: () => setFocus(n.id), cells: [`${sensitive.has(n.id) ? "🔒 " : ""}${n.id}`, kindOf(n.kind)[1], side(n), n.level > 0 ? `+${n.level}` : String(n.level), n.sub.replace("last load ", "") || "–", n.fresh || "–", ...(colMode ? [n.dots.map((c) => c + 1).join(", ") || "–"] : [])] }))} />
                          <CsvButton fileName={`lineage-objects-${tag}`} label={`CSV, ${n1(objs.length, "object")}`} rows={objs} columns={[
                            { label: "object", value: (n) => n.id }, { label: "type", value: (n) => kindOf(n.kind)[1] }, { label: "side", value: (n) => side(n) }, { label: "level", value: (n) => n.level },
                            { label: "last_load", value: (n) => n.sub.replace("last load ", "") }, { label: "fresh", value: (n) => n.fresh }, { label: "sensitive", value: (n) => (sensitive.has(n.id) ? "yes" : "") },
                            ...(colMode ? [{ label: "ticked_columns", value: (n: DNode) => n.dots.map((c) => c + 1).join(" ") }] : [])]} />
                          <h3 className="k-tk-h3">{`Lines · ${fmtInt(lines.length)}`}</h3>
                          <CxTable ariaLabel={`Lines in the lineage of ${x.starts.join(", ")}`} noun="lines" n={25} cols={[{ label: "From", width: "minmax(200px, 2fr)" }, { label: "To", width: "minmax(200px, 2fr)" }, { label: "How" }, { label: "Source newer" }, ...(colMode ? [{ label: "Columns" }] : [])]}
                            rows={lines.map((e) => ({ key: `${e.from}>${e.to}`, cells: [e.from, e.to, how(e), e.amber ? "yes: may have missed a refresh" : "–", ...(colMode ? [e.cols.map((c) => c + 1).join(", ")] : [])] }))} />
                          <PathTable x={x} tag={tag} />
                          <CsvButton fileName={`lineage-lines-${tag}`} label={`CSV, ${n1(lines.length, "line")}`} rows={lines} columns={[
                            { label: "from_object", value: (e) => e.from }, { label: "to_object", value: (e) => e.to }, { label: "how", value: (e) => how(e) }, { label: "source_newer", value: (e) => (e.amber ? "yes" : "") },
                            ...(colMode ? [{ label: "columns", value: (e: DEdge) => e.cols.map((c) => c + 1).join(" ") }] : [])]} />
                        </>; })()
                    : x.useLevels ? <Levels nodes={bandLevels(x.shown.nodes, x.shown.edges, x.starts)} picked={x.starts} focus={focus} onFocus={setFocus} />
                    : look === "explorer" ? <ExplorerGraph nodes={x.kept} edges={x.edges} picked={x.starts} sensitive={sensitive} per={on ? 40 : 12} onPick={setFocus} />
                    : <>{x.roll && <p className="k-sm k-mut">{`${fmtInt(x.objects)} objects, shown as ${n1(x.roll.nodes.length - x.starts.length, x.roll.level === "schema" ? "schema box" : "database box", x.roll.level === "schema" ? "schema boxes" : "database boxes")}. Click a box, or a filter, to see its objects.`}</p>}
                      <Diagram nodes={x.shown.nodes} edges={x.shown.edges} picked={x.starts} focus={focus} hoverCol={hoverCol} onFocus={setFocus} onCentre={centre} onOpenGroup={openGroup(x.roll?.level)} colsTotal={cols.length} sensitive={sensitive} per={on ? 40 : 12} />
                      <PathTable x={x} tag={x.starts.map(shortName).join("-")} /></>}
                  </div>))}
                  {(shared.length > 0 || sharedChains.length > 1) && (
                    <details className="k-fold" open><summary>Shared by the picked tables <small>{n1(shared.length, "object")}</small></summary><div>
                      <button type="button" className="k-btn k-sm2" aria-pressed={oneGraph} onClick={() => setOneGraph((x) => !x)}>{oneGraph ? "Show a graph per table" : "Show as one graph"}</button>
                      {shared.length > 0 && <CxTable ariaLabel="Objects in more than one picked table's lineage" noun="objects" n={25} cols={[{ label: "Object", width: "minmax(200px, 2fr)" }, { label: "Type" }, { label: "Last load", num: true },
                        ...sharedChains.map((c) => ({ label: `Level from ${c.map(shortName).join(" + ")}`, num: true }))]}
                        rows={shared.map(({ n, lv }) => ({ key: n.id, onOpen: () => setFocus(n.id), cells: [n.id, kindOf(n.kind)[1], n.sub.replace("last load ", "") || "–", ...lv.map(signed)] }))} />}
                      {shared.length > 0 && <CsvButton fileName="lineage-shared" label={`CSV, ${n1(shared.length, "object")}`} rows={shared} columns={[
                        { label: "object", value: (x) => x.n.id }, { label: "type", value: (x) => kindOf(x.n.kind)[1] }, { label: "last_load", value: (x) => x.n.sub.replace("last load ", "") },
                        ...sharedChains.map((c, i) => ({ label: `level_from_${c.join("+")}`, value: (x: { lv: (number | null)[] }) => (x.lv[i] == null ? "" : x.lv[i]) }))]} />}
                    </div></details>)}</>}
              {(colMode ? paths.cut : q.cut) && <p className="k-xs k-mut">Very connected: only the first 10,000 objects are read.</p>}
            </div>
            {fnode && (
              <aside className="k-ldside" aria-label="The focused object">
                <h3 title={fnode.id}>{fnode.label ?? shortName(fnode.id)}</h3>
                <p className="k-xs k-mut">{fnode.group ? fnode.sub : `${schemaOf(fnode.id)} · ${kindOf(fnode.kind)[1].toLowerCase()}`}</p>
                <dl><dt>Where</dt><dd>{fnode.level === 0 ? "picked" : `${n1(Math.abs(fnode.level), "level")} ${fnode.level < 0 ? "up" : "down"}`}</dd>
                  <dt>Last load</dt><dd>{fnode.sub && !fnode.group ? fnode.sub.replace("last load ", "") : "none recorded"}{fnode.fresh ? ` (${fnode.fresh})` : ""}</dd>
                  {colMode && <><dt>Ticked columns</dt><dd>{fnode.dots.length ? fnode.dots.map((c) => c + 1).join(", ") : "none"}</dd></>}</dl>
                {!fnode.group && <div className="k-ldside-acts">
                  <button type="button" className="k-btn k-sm2" onClick={() => centre(fnode.id)}>Make it the centre</button>
                  {!tables.includes(fnode.id) && <button type="button" className="k-btn k-sm2" disabled={tables.length >= maxT} onClick={() => pick(fnode.id)}>Add as a picked table</button>}
                  <button type="button" className="k-btn k-sm2" onClick={() => openProfile(p.goTo, "table", fnode.id)}>Its profile</button>
                </div>}
                <button type="button" className="k-textlink k-sm" onClick={() => setFocus(null)}>Close</button>
              </aside>)}
          </div>
        )}
        {tables.length > 0 && <div className="k-ldlegend" aria-label="Legend">{KINDS.filter(([k]) => kindCount.has(k)).map(([k, w, c]) => <span key={k}><i style={{ background: `color-mix(in srgb, ${c} 30%, var(--sheet))`, border: `1px solid ${c}` }} />{w.toLowerCase()}</span>)}
                <span><i className="k-lgb-box k-lgb-me" />this</span><span><i className="k-lgb-box k-lgb-up" />up</span><span><i className="k-lgb-box k-lgb-down" />down</span>
                <span title="copied by a query"><i className="k-lgl" />copied</span><span title="declared, read through a view, or across hidden objects"><i className="k-lgl k-dash" />declared / view</span>
                {!colPath && <span title="a write only joined or filtered on it: no column came from it"><i className="k-lgl k-dot" />joined</span>}
                <span title="its source was loaded after it: it may have missed a refresh"><i className="k-lgl k-amb" />source newer</span>
                {FRESH_HELP.map(([k, w]) => <span key={k}><b className={`k-ldfresh k-f-${k}`}>{k}</b>{w}</span>)}<span>🔒 sensitive</span></div>}
        {tables.length > 0 && !loading && (colMode ? hopRows.length > 0 && (
          <details className="k-fold" open><summary>Every column hop <small>{n1(hopRows.length, "hop")}</small></summary><div>
            <CxTable ariaLabel="Every column hop" noun="hops" n={25} minWidth={1100} cols={[{ label: "#" }, { label: "Ticked column", width: "minmax(170px, 1.4fr)" }, { label: "Way" }, { label: "Step", num: true }, { label: "From", width: "minmax(200px, 2fr)" }, { label: "To", width: "minmax(200px, 2fr)" }, { label: "How" }, { label: "Last seen", num: true }]}
              rows={hopRows.map(({ c, h }) => ({ key: `${c}|${h.from}.${h.fromCol}>${h.to}.${h.toCol}`, cells: [<span key="d" className="k-ldl-dot" style={{ background: colColour(c) }}>{c + 1}</span>,
                cols[c] ? `${shortName(split(cols[c]).t)}.${split(cols[c]).c}` : "–", h.at[c]?.way || "–", h.at[c] ? fmtInt(h.at[c].step) : "–",
                `${shortName(h.from)}.${h.fromCol}`, `${shortName(h.to)}.${h.toCol}`, h.how === "view" ? "read through a view" : "copied by a write", h.last ? fmtDayShort(h.last.slice(0, 10)) : "–"] }))} />
            <CsvButton fileName="column-lineage" label={`CSV, ${n1(hopRows.length, "hop")}`} rows={hopRows} columns={[
              { label: "column_number", value: (x) => x.c + 1 }, { label: "ticked_column", value: (x) => cols[x.c] ? cols[x.c].replace("|", ".") : "" },
              { label: "from_object", value: (x) => x.h.from }, { label: "from_column", value: (x) => x.h.fromCol }, { label: "to_object", value: (x) => x.h.to }, { label: "to_column", value: (x) => x.h.toCol },
              { label: "way", value: (x) => x.h.at[x.c]?.way || "" }, { label: "step", value: (x) => x.h.at[x.c]?.step ?? "" },
              { label: "how", value: (x) => x.h.how }, { label: "queries", value: (x) => x.h.queries }, { label: "last_seen", value: (x) => x.h.last || "" }]} />
          </div></details>)
          : all.length > tables.length && (() => {
          const objs = listed(all), ids = new Set([...tables, ...objs.map((n) => n.id)]), seen = new Set<string>();
          const lines = pics.flatMap((x) => x.edges).filter((e) => ids.has(e.from) && ids.has(e.to) && !seen.has(`${e.from}>${e.to}`) && !!seen.add(`${e.from}>${e.to}`));
          const how = (e: DEdge) => (e.dotted ? "joined or filtered on by a write" : e.dashed ? "declared, or across hidden objects" : "copied by a write");
          return <>
          <details className="k-fold" open><summary>Lines between them <small>{n1(lines.length, "line")}</small></summary><div>
            <CxTable ariaLabel="Lines between the objects" noun="lines" n={25} cols={[{ label: "From", width: "minmax(200px, 2fr)" }, { label: "To", width: "minmax(200px, 2fr)" }, { label: "How" }, { label: "Source newer" }]}
              rows={lines.map((e) => ({ key: `${e.from}>${e.to}`, cells: [e.from, e.to, how(e), e.amber ? "yes" : "–"] }))} />
            <CsvButton fileName="lineage-lines" label={`CSV, ${n1(lines.length, "line")}`} rows={lines} columns={[
              { label: "from_object", value: (e) => e.from }, { label: "to_object", value: (e) => e.to }, { label: "how", value: (e) => how(e) }, { label: "source_newer", value: (e) => (e.amber ? "yes" : "") }]} />
          </div></details>
          <details className="k-fold" open><summary>Every object up and down <small>{n1(objs.length, "object")}</small></summary><div>
            <CxTable ariaLabel="Every object up and down" noun="objects" n={25} cols={[{ label: "Object", width: "minmax(200px, 2fr)" }, { label: "Kind" }, { label: "Level", num: true }, { label: "Last load", num: true }, { label: "Fresh" }]}
              rows={listed(all).sort((a, b) => a.level - b.level).map((n) => ({ key: n.id, onOpen: () => setFocus(n.id), cells: [n.id, kindOf(n.kind)[1], n.level > 0 ? `+${n.level}` : String(n.level), n.sub.replace("last load ", "") || "–", n.fresh || "–"] }))} />
            <CsvButton fileName="table-lineage" label={`CSV, ${n1(listed(all).length, "object")}`} rows={listed(all)} columns={[
              { label: "object", value: (n) => n.id }, { label: "kind", value: (n) => kindOf(n.kind)[1] }, { label: "direction", value: (n) => (n.level < 0 ? "upstream" : "downstream") },
              { label: "level", value: (n) => n.level }, { label: "last_load", value: (n) => n.sub.replace("last load ", "") }, { label: "fresh", value: (n) => n.fresh }]} />
          </div></details></>; })())}
        {tables.length > 0 && <LineageSql targets={colMode ? ticked.map((x) => ({ name: x.t, column: x.c })) : tables.map((t) => ({ name: t, kind: kindKey(q.kinds.get(t) || "TABLE") }))} />}
      </section>
    </SubTab>
  );
}

