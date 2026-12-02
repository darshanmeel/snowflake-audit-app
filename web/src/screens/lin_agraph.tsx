// web/src/screens/lin_agraph.tsx -- the lineage picture drawn by the access explorer's graph (dagre lays it out, React
// Flow draws it; both MIT): our objects and lines turned into its graph, lanes named by their side so the bands read
// upstream / picked / between / downstream, crowded lanes folded by schema or database and opened in place.
import React from "react";
import { Graph } from "../components/agraph/Graph";
import { foldLanes } from "../components/agraph/graphs";
import { themeVars, type ThemeName } from "../components/agraph/theme";
import type { Graph as AGraph, GraphEdge, GraphNode } from "../components/agraph/types";
import "../components/agraph/agraph.css";
import { bandLevels, type DEdge, type DNode } from "./lin_draw";
import { KINDS, dbOf, schemaOf } from "./lin_look";
import { shortName } from "./topic_kit";

const word = (k: string) => (KINDS.find(([x]) => x === k) || KINDS[KINDS.length - 1])[1].toLowerCase();
const steps = (n: number) => `${n} ${n === 1 ? "step" : "steps"}`;

/** Our picture's objects and lines as the access explorer's lineage graph. */
export function toAGraph(given: DNode[], edges: DEdge[], picked: string[], sensitive: Set<string>, per: number): AGraph {
  const nodes = bandLevels(given, edges, picked), pl = nodes.filter((n) => picked.includes(n.id)).map((n) => n.level);
  const lo = pl.length ? Math.min(...pl) : 0, hi = pl.length ? Math.max(...pl) : 0, levels = [...new Set(nodes.map((n) => n.level))].sort((a, b) => a - b);
  const lane = new Map(levels.map((l, i) => [l, i]));
  // the lane's name sets its band: "before" upstream, "after" downstream, "Between" between, anything else the picked
  const label = (l: number) => (l < lo ? `${steps(lo - l)} before` : l > hi ? `${steps(l - hi)} after` : pl.includes(l) ? "Picked" : `Between +${l - lo}`);
  const gn: GraphNode[] = nodes.map((n) => ({
    id: n.id, name: n.id, label: n.label ?? shortName(n.id), sub: `${n.dropped ? "dropped · " : ""}${word(n.kind)} · ${schemaOf(n.id)}`, kind: "object", raw_kind: n.kind,
    type: n.kind, db: dbOf(n.id), schema: schemaOf(n.id).split(".").slice(1).join(".") || null, lane: lane.get(n.level)!, depth: n.level, badge: "",
    tip: `${n.title || n.id}${n.dropped ? " · dropped since" : ""}`, marks: [...(sensitive.has(n.id) ? ["sensitive" as const] : []), ...(n.dropped ? ["disabled" as const] : [])], rules: [], action: null, group: null,
    fresh: { age: n.fresh || "none", last: n.sub.startsWith("last load ") ? n.sub.slice(10) : null, days: null },
    dots: n.dots.map((c) => c + 1), pick: picked.length > 1 && picked.includes(n.id), shared: n.shared,
  }));
  const ge: GraphEdge[] = edges.filter((e) => lane.has(nodes.find((n) => n.id === e.from)?.level ?? NaN)).map((e) => ({
    id: `${e.from}>${e.to}`, source: e.from, target: e.to, cls: e.amber ? "late" : e.dotted ? "join" : e.dashed ? "use" : "write", privs: [], count: null, back: false,
    rules: [], has: null, lacks: null, ks: e.cols.map((c) => c + 1),
    tip: `${shortName(e.from)} → ${shortName(e.to)}: ${e.amber ? "copied, but its source was loaded later" : e.dotted ? "joined or filtered on by a write: no column came from it" : e.dashed ? "declared, read through a view, or across hidden objects" : "copied by a write"}`,
  }));
  const g: AGraph = {
    title: "Lineage", header: "", level: "lineage", note: null, full: true, selected: picked[0] ?? null,
    lanes: levels.map((l, i) => ({ index: i, label: label(l), depth: l })), nodes: gn, edges: ge, groups: {},
    legend: { kinds: ["object"], edges: [...new Set(ge.map((e) => e.cls))], marks: sensitive.size ? ["sensitive"] : [], rules: false },
  };
  return foldLanes(g, per);
}

/** The app's light or dark look, read once from the page. */
function useTheme(): ThemeName {
  const read = (): ThemeName => {
    const set = document.documentElement.getAttribute("data-theme");
    return set === "dark" || (set !== "light" && window.matchMedia?.("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
  };
  const [t, setT] = React.useState<ThemeName>(read);
  React.useEffect(() => { const m = window.matchMedia?.("(prefers-color-scheme: dark)"); const on = () => setT(read()); m?.addEventListener("change", on); return () => m?.removeEventListener("change", on); }, []);
  return t;
}

export function ExplorerGraph({ nodes, edges, picked, sensitive, per, onPick }: { nodes: DNode[]; edges: DEdge[]; picked: string[]; sensitive: Set<string>; per: number; onPick: (id: string) => void }) {
  const theme = useTheme();
  const g = React.useMemo(() => toAGraph(nodes, edges, picked, sensitive, per), [nodes, edges, picked, sensitive, per]);
  return (
    <div className="k-agraph" style={themeVars(theme)}>
      <Graph graph={g} theme={theme} legend={false} maxHeight={720} minZoom={0.5} onNodeClick={(n) => n.kind === "object" && onPick(n.id)} />
    </div>
  );
}
