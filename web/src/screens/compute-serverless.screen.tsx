// web/src/screens/compute-serverless.screen.tsx -- Compute > Serverless: what each feature costs and whether anyone reads what it keeps up.
// One mark per table or view: spend against reads. Openflow, quality rules, hybrid tables and linked catalogs stand beside, never added.
import { fmtInt } from "../format";
import { CxBars } from "../components/cx";
import { ChangeBars } from "../components/pics";
import { DrawerBus } from "../components/drawer";
import { openProfile } from "../components/profile";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { costServiceWords } from "../components/ap_cost";
import { datesOf, useSrc } from "./totals";
import { B, GoPart, MainTab, Rows, Section, SubTab, byValue, cash, changeParts, checksPart, idsOf, n1, pct, say, shortName, sumOf, tab, totalOf, usd } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "compute-serverless";
const T: Col = { k: "table_fqn", label: "Table", link: "table", width: "minmax(180px, 2fr)" };
const words = (v: unknown) => costServiceWords(String(v));
const F: Col = { k: "feature", label: "Feature", render: (r) => words(r.feature), value: (r) => words(r.feature) };

const OBJECTS: Block[] = [
  { id: "sf_cost_serverless_features", noun: ["object", "objects"], sort: "est_current_usd_list", n: 25, keyCol: "object_name", cols: [{ k: "object_name", label: "Object", width: "minmax(180px, 2fr)" }, F, { k: "est_current_usd_list", label: "Spend" }, { k: "est_previous_usd_list", label: "Before" }, { k: "est_change_usd_list", label: "Change" }, { k: "share_of_feature_pct", label: "Of its feature" }] },
];
const CLUST: Block[] = [
  { id: "sf_storage_clustering_key_mismatch", noun: ["table", "tables"], sort: "est_clustering_usd_list", cols: [T, { k: "top_filter_column", label: "Queries filter on" }, { k: "top_filter_share_pct", label: "Of query time" }, { k: "key_matches", label: "Key matches" }, { k: "table_query_hours", label: "Query time" }, { k: "est_clustering_usd_list", label: "Clustering spend" }],
    title: (rows) => { const no = rows.filter((r) => r.key_matches === false || r.key_matches === "false"), m = sumOf(no, (r) => usd(r, "est_clustering_usd_list")); return no.length && m != null ? `${cash(m)} of clustering is on a column queries do not filter on` : "Every clustered table is clustered on the column queries filter on"; } },
  { id: "sf_storage_clustering_value", noun: ["table", "tables"], sort: "est_clustering_usd_list", cols: [T, { k: "clustering_key", label: "Key" }, { k: "auto_clustering_on", label: "On" }, { k: "read_queries", label: "Reads" }, { k: "avg_scan_pct", label: "Scanned" }, { k: "last_read_at", label: "Last read" }, { k: "active_bytes", label: "Size" }, { k: "recluster_ratio_x", label: "Rewritten", kind: "x" }, { k: "usd_per_read", label: "Per read" }, { k: "est_clustering_usd_list", label: "Spend" }] },
  { id: "sf_storage_clustering_candidates", noun: ["table", "tables"], sort: "single_table_hours", cols: [T, { k: "active_gb", label: "Size" }, { k: "single_table_queries", label: "Queries" }, { k: "avg_scan_pct", label: "Scanned" }, { k: "single_table_hours", label: "Run time" }, { k: "top_column", label: "Filtered on" }, { k: "second_column", label: "Then" }, { k: "suggestion", label: "Suggestion" }] },
];
const VIEWS: Block[] = [
  { id: "sf_storage_mv_value", noun: ["materialized view", "materialized views"], sort: "est_refresh_usd_list", cols: [{ k: "mv_fqn", label: "Materialized view", link: "table", width: "minmax(180px, 2fr)" }, { k: "read_queries", label: "Reads" }, { k: "last_read_at", label: "Last read" }, { k: "refreshes", label: "Refreshes" }, { k: "usd_per_read", label: "Per read" }, { k: "est_storage_usd_month", label: "Storage a month" }, { k: "est_refresh_usd_list", label: "Refresh spend" }],
    title: (rows) => { const z = rows.filter((r) => num(r.read_queries) === 0), m = sumOf(z, (r) => usd(r, "est_refresh_usd_list")); return z.length ? `${n1(z.length, "materialized view")} nobody reads: ${cash(m ?? 0)} to refresh` : `Every one of the ${n1(rows.length, "materialized view")} is read`; } },
];
const SEARCH: Block[] = [
  { id: "sf_storage_search_optimization_value", noun: ["table", "tables"], sort: "est_search_optimization_usd_list", keep: (r) => r.is_dropped !== true, cols: [T, { k: "read_queries", label: "Reads" }, { k: "scans_helped", label: "Scans it helped" }, { k: "avg_scan_pct", label: "Scanned" }, { k: "maintenance_runs", label: "Runs" }, { k: "active_bytes", label: "Size" }, { k: "usd_per_read", label: "Per read" }, { k: "est_search_optimization_usd_list", label: "Spend" }],
    title: (rows) => { const z = rows.filter((r) => num(r.scans_helped) === 0); return `Search optimization helped no scan on ${fmtInt(z.length)} of ${n1(rows.length, "table")}`; } },
];
const BESIDE: Block[] = [
  { id: "sf_cost_postgres_daily", noun: ["day", "days"], sort: "usage_date", keyCol: "usage_date", cols: [{ k: "usage_date", label: "Day" }, { k: "compute_credits", label: "Credits" }, { k: "est_compute_usd_list", label: "Compute" }, { k: "storage_gb_months_standard", label: "Storage, GB-months" }, { k: "storage_gb_months_ha", label: "Of it, HA" }, { k: "instances", label: "Instances now" }],
    title: (rows) => { const m = sumOf(rows, (r) => usd(r, "est_compute_usd_list")); return m ? `Snowflake Postgres: ${cash(m)} of compute in this period` : null; } },
  { id: "sf_cost_openflow_spend", noun: ["runtime", "runtimes"], sort: "est_current_usd_list", keyCol: "row_label", cols: [{ k: "row_label", label: "Openflow" }, { k: "service_type", label: "Service", render: (r) => words(r.service_type) }, { k: "est_current_usd_list", label: "Spend" }, { k: "est_within_usd_list", label: "Within" }, { k: "est_change_usd_list", label: "Change" }, { k: "active_hours", label: "Up", kind: "hours" }, { k: "always_on_pct", label: "Of the time" }, { k: "reasons", label: "To know" }],
    title: (rows) => { const w = [...rows].sort((a, b) => (usd(b, "est_change_usd_list") ?? 0) - (usd(a, "est_change_usd_list") ?? 0))[0], d = usd(w, "est_change_usd_list"); return d && d > 0 ? `Beside the total: ${w.row_label} in Openflow costs ${cash(d)} more` : null; } },
  { id: "sf_acct_observability_cost", noun: ["object", "objects"], sort: "est_observability_usd_list", keyCol: "object_name", cols: [{ k: "object_name", label: "Object" }, { k: "feature", label: "Feature" }, { k: "est_observability_usd_list", label: "Spend" }, { k: "est_previous_usd_list", label: "Before" }, { k: "active_hours", label: "Active", kind: "hours" }, { k: "gb_ingested", label: "Taken in" }, { k: "reasons", label: "To know" }] },
  { id: "sf_obj_hybrid_tables", noun: ["hybrid table", "hybrid tables"], sort: "est_request_usd_list", cols: [T, { k: "row_label", label: "Row" }, { k: "gb", label: "Size" }, { k: "read_queries", label: "Reads" }, { k: "last_read_at", label: "Last read" }, { k: "est_request_usd_list", label: "Requests" }, { k: "reasons", label: "To know" }] },
  { id: "sf_obj_catalog_linked_db_cost", noun: ["linked database", "linked databases"], sort: "est_usd_list", cols: [{ k: "database_name", label: "Database", link: "database" }, { k: "read_queries", label: "Reads" }, { k: "increase_pct", label: "Change" }, { k: "est_usd_list", label: "Spend" }, { k: "est_wasted_usd_list", label: "Nobody reads" }, { k: "reasons", label: "To know" }] },
];
const IDS = [...idsOf(OBJECTS, CLUST, VIEWS, SEARCH, BESIDE)];

interface Mark { name: string; fqn: string; kind: "clustering" | "search optimization" | "view"; reads: number; usd: number; check: string }
/** Every table and view a feature keeps up, with what it costs and how often it is read. */
export function marksOf(c: Row[] | null, s: Row[] | null, v: Row[] | null): Mark[] {
  const one = (rows: Row[] | null, name: string, money_: string, kind: Mark["kind"], check: string) => (rows || []).filter((r) => r.is_dropped !== true && usd(r, money_) != null && num(r.read_queries) != null)
    .map((r) => ({ name: shortName(r[name]), fqn: String(r[name]), kind, reads: num(r.read_queries)!, usd: usd(r, money_)!, check }));
  return [...one(c, "table_fqn", "est_clustering_usd_list", "clustering", "sf_storage_clustering_value"), ...one(s, "table_fqn", "est_search_optimization_usd_list", "search optimization", "sf_storage_search_optimization_value"), ...one(v, "mv_fqn", "est_refresh_usd_list", "view", "sf_storage_mv_value")].sort((a, b) => b.usd - a.usd);
}
/** Spend up, reads to the right on a square-root scale; the shade is less than one read a day. */
function Worth({ marks, days, goTo }: { marks: Mark[]; days: number; goTo: ScreenProps["goTo"] }) {
  const L = 60, R = 1300, T_ = 14, Bt = 200, maxU = Math.max(1, ...marks.map((m) => m.usd)), maxR = Math.max(days, ...marks.map((m) => m.reads));
  const x = (v: number) => L + 26 + ((R - L - 40) * Math.sqrt(v)) / Math.sqrt(maxR), y = (v: number) => Bt - ((Bt - T_ - 10) * v) / maxU;
  const named = marks.slice(0, 6), ticks = [0, 10, 50, 100, 500, 1000, 5000, 20000].filter((t) => t <= maxR);
  // A label goes to the left of its mark near the right end, and one that would lie on another is left to the hover.
  const put: { x: number; y: number }[] = [];
  return (
    <svg viewBox={`0 0 1312 ${Bt + 40}`} width="100%" role="img" aria-label={`${fmtInt(marks.length)} tables and views by spend and reads`}>
      <rect x={L} y={T_} width={x(days) - L} height={Bt - T_} className="k-f-d3" opacity={0.5}><title>under one read a day</title></rect>
      {[0, 0.5, 1].map((t) => <g key={t}><line x1={L} x2={R} y1={y(maxU * t)} y2={y(maxU * t)} className="k-s-line" /><text x={L - 8} y={y(maxU * t) + 4} className="k-t12 k-end">{cash(maxU * t)}</text></g>)}
      {ticks.map((t) => <text key={t} x={x(t)} y={Bt + 18} className="k-t12 k-mid2">{fmtInt(t)}</text>)}
      <text x={R} y={Bt + 36} className="k-t12 k-end">{`reads in ${fmtInt(days)} days, square-root scale`}</text>
      {marks.map((m, i) => {
        const cx = x(m.reads), cy = y(m.usd), tip = <title>{`${m.kind === "view" ? "Materialized view" : "Table"} ${m.name}, ${m.kind}: ${cash(m.usd)}, ${fmtInt(m.reads)} reads`}</title>;
        const on = () => openProfile(goTo, "table", m.fqn);
        const shape = m.kind === "clustering" ? <circle cx={cx} cy={cy} r={7} className="k-f-d1">{tip}</circle> : m.kind === "view" ? <rect x={cx - 6} y={cy - 6} width={12} height={12} className="k-f-d2">{tip}</rect> : <path d={`M${cx} ${cy - 8}L${cx + 8} ${cy}L${cx} ${cy + 8}L${cx - 8} ${cy}Z`} className="k-f-ink">{tip}</path>;
        const left = cx > R - 220, free = named.includes(m) && !put.some((q) => Math.abs(q.y - cy) < 16 && Math.abs(q.x - cx) < 210);
        if (free) put.push({ x: cx, y: cy });
        return <g key={`${m.fqn}${i}`} onClick={on} style={{ cursor: "pointer" }}>{shape}{free && <text x={left ? cx - 13 : cx + 13} y={cy + 5} className={left ? "k-tw k-end" : "k-tw"}>{`${m.name} ${cash(m.usd)}`}</text>}</g>;
      })}
    </svg>
  );
}

function Main(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, days = datesOf(p.meta, f.window).days;
  const s = useSrc("sf_cost_serverless_features", f, by), cv = useSrc("sf_storage_clustering_value", f, by), so = useSrc("sf_storage_search_optimization_value", f, by), mv = useSrc("sf_storage_mv_value", f, by), km = useSrc("sf_storage_clustering_key_mismatch", f, by);
  const loading = [s, cv, so, mv, km].some((x) => x.loading);
  const now = totalOf(s, (r) => usd(r, "est_current_usd_list")), before = totalOf(s, (r) => usd(r, "est_previous_usd_list"));
  const soBad = (so.rows || []).filter((r) => r.is_dropped !== true && num(r.scans_helped) === 0), soUsd = so.cut ? null : sumOf(soBad, (r) => usd(r, "est_search_optimization_usd_list"));
  const wrong = (km.rows || []).filter((r) => r.key_matches === false || r.key_matches === "false"), wrongUsd = km.cut ? null : sumOf(wrong, (r) => usd(r, "est_clustering_usd_list"));
  const feat = new Map<string, { now: number; was: number }>();
  (s.rows || []).forEach((r) => { const k = String(r.feature), g = feat.get(k) || { now: 0, was: 0 }; g.now += usd(r, "est_current_usd_list") ?? 0; g.was += usd(r, "est_previous_usd_list") ?? 0; feat.set(k, g); });
  const riser = [...feat].sort((a, b) => b[1].now - b[1].was - a[1].now + a[1].was)[0];
  const marks = marksOf(cv.rows, so.rows, mv.rows), few = marks.filter((m) => m.reads < days), fewUsd = few.reduce((a, m) => a + m.usd, 0);
  const h = now == null ? missing("The cost of serverless features", s.why || "the list is cut") : say("Serverless costs ", B(cash(now)), changeParts(now, before), ...(soUsd ? ["; ", B(cash(soUsd)), " of it sped up no query"] : []), ".");
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={loading} h={h}
      facts={<>
        <Fact k={`Change on the ${days} days before`} v={now != null && before != null ? `${now >= before ? "+" : "−"}${cash(Math.abs(now - before))}` : money(null, s.why)} n={riser && riser[1].now > riser[1].was ? `most on ${words(riser[0]).toLowerCase()}: from ${cash(riser[1].was)} to ${cash(riser[1].now)}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "rise" })} />
        <Fact k="Search optimization that helped no scan" v={so.rows ? `${fmtInt(soBad.length)} of ${n1(so.rows.filter((r) => r.is_dropped !== true).length, "table")}` : money(null, so.why)} n={soUsd != null ? `${cash(soUsd)} on live tables` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "search" })} />
        <Fact k="Clustering on the wrong column" v={km.rows ? (km.cut ? money(null, "the list is cut") : money(wrongUsd ?? 0)) : money(null, km.why)} n={km.rows ? `${fmtInt(wrong.length)} of ${n1(km.rows.length, "clustered table")}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "clustering" })} />
      </>}
      title={!marks.length ? "No table or view with a serverless feature" : few.length ? `${cash(fewUsd)} pays for ${n1(few.length, "table or view", "tables and views")} read less than once a day` : "Every table and view a feature keeps up is read at least once a day"} of="Reads are the ones the account records for the table or view itself"
      go={<GoPart p={p} topic={TOPIC} part="objects">All objects</GoPart>}
      picture={marks.length ? <><div className="k-key k-mb"><span><i style={{ background: "var(--d1)", borderRadius: "50%" }} />clustering</span><span><i style={{ background: "var(--ink)", transform: "rotate(45deg)" }} />search optimization</span><span><i style={{ background: "var(--d2)" }} />materialized view</span><span>shaded: under one read a day</span></div><Worth marks={marks} days={days} goTo={p.goTo} /></> : <Gone title="Worth against reads is not shown" why={cv.why || so.why || mv.why || "no row"} />} />
  );
}

function Rise(p: ScreenProps) {
  const s = useSrc("sf_cost_serverless_features", p.filters, p.findingsById), feat = new Map<string, { now: number; was: number }>();
  (s.rows || []).forEach((r) => { const k = String(r.feature), g = feat.get(k) || { now: 0, was: 0 }; g.now += usd(r, "est_current_usd_list") ?? 0; g.was += usd(r, "est_previous_usd_list") ?? 0; feat.set(k, g); });
  const l = [...feat].sort((a, b) => Math.abs(b[1].now - b[1].was) - Math.abs(a[1].now - a[1].was)), up = l.find(([, g]) => g.now > g.was);
  const rows = [...(s.rows || [])].sort(byValue((r) => usd(r, "est_change_usd_list")));
  return (
    <SubTab p={p} title={s.loading ? "…" : !s.rows ? "The change is not shown" : up ? `${words(up[0])} rose most: from ${cash(up[1].was)} to ${cash(up[1].now)}` : "No feature costs more than before"}>
      {s.rows && !s.cut && <Section title="By feature"><ChangeBars rows={l.map(([k, g], i) => ({ key: k, name: words(k), before: g.was, now: g.now, hot: i === 0 }))} fmt={cash} words={["before", "now"]} label="Serverless spend by feature" /></Section>}
      <Section title="By object, the largest rise first"><Rows p={p} s={s} rows={rows} sort="est_change_usd_list" keyCol="object_name" noun="objects" cols={OBJECTS[0].cols} /></Section>
    </SubTab>
  );
}
function Objects(p: ScreenProps) {
  const s = useSrc("sf_cost_serverless_features", p.filters, p.findingsById), feat = new Map<string, number>();
  (s.rows || []).forEach((r) => feat.set(String(r.feature), (feat.get(String(r.feature)) || 0) + (usd(r, "est_current_usd_list") ?? 0)));
  const l = [...feat].sort((a, b) => b[1] - a[1]), t = l.reduce((a, [, v]) => a + v, 0);
  return (
    <SubTab p={p} title={s.loading ? "…" : l.length && !s.cut ? `${words(l[0][0])} is ${pct((100 * l[0][1]) / (t || 1))} of the ${cash(t)}` : "All objects with a serverless feature"}>
      {l.length > 0 && !s.cut && <section className="k-sec"><CxBars ariaLabel="Spend by feature" layout="grid" items={l.map(([k, v]) => ({ key: k, label: words(k), value: v, valueText: cash(v), onClick: () => DrawerBus.open({ id: "sf_cost_serverless_features", col: "feature", val: k, label: words(k) } as any) }))} /></section>}
      <Section title={s.rows ? `All ${n1(s.rows.length, "object")}` : "Objects"}><Rows p={p} s={s} sort="est_current_usd_list" n={25} keyCol="object_name" noun="objects" cols={OBJECTS[0].cols} /></Section>
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "rise", label: "What rose", View: Rise }, { key: "objects", label: "All objects", View: Objects }, tab("clustering", "Clustering", CLUST), tab("views", "Views", VIEWS), tab("search", "Search optimization", SEARCH), tab("beside", "Beside", BESIDE), checksPart(TOPIC, IDS)],
  replaces: { "serverless.summary": "main", "serverless.feature": "objects", "serverless.clustering": "clustering", "serverless.mvso": "views" },
};
