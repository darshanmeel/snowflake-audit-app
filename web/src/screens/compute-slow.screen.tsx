// web/src/screens/compute-slow.screen.tsx -- Compute > Slow queries: what did not fit in memory, what read too much, what missed the
// cache, what got slower and what spends its time on planning. The hours and GB of two checks can share queries: never added.
import { fmtInt } from "../format";
import { DayBars, Linked } from "../components/pics";
import { numOrZero } from "../components/hooks";
import { shapeNameOf, useShapeNames } from "../components/shapes";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { datesOf, useAgg, useSrc, windowDayList } from "./totals";
import { B, GoPart, MainTab, Section, cash, checksPart, gb, hrs, idsOf, n1, pct, say, shortName, sumOf, tab, totalOf, usd } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";

const TOPIC = "compute-slow";
const Q: Col = { k: "query_parameterized_hash", label: "Query pattern", link: "query", width: "minmax(220px, 2fr)" };
const W: Col = { k: "warehouse_name", label: "Warehouse", link: "warehouse" };
const T: Col = { k: "table_name", label: "Table", link: "table" };
const bad = (r: { status?: unknown }) => r.status === "CRITICAL" || r.status === "WARN";

const SPILL: Block[] = [
  { id: "sf_query_remote_spill", noun: ["pattern", "patterns"], sort: "remote_spill_gb", n: 20, cols: [Q, W, { k: "warehouse_size", label: "Size" }, { k: "remote_spill_gb", label: "To slow disk" }, { k: "local_spill_gb", label: "To local disk" }, { k: "spilling_runs", label: "Runs" }, { k: "exec_hours", label: "Run time" }, { k: "users", label: "Who" }, { k: "last_seen", label: "Last seen" }, { k: "est_usd_list", label: "Spend" }],
    title: (rows, s) => { const l = [...rows].sort((a, b) => numOrZero(b.remote_spill_gb) - numOrZero(a.remote_spill_gb)), t = totalOf(s, (r) => num(r.remote_spill_gb)); return l.length > 1 ? `One pattern sends ${gb(numOrZero(l[0].remote_spill_gb))}${t ? ` of ${gb(t)}` : ""} to slow disk; the next one ${gb(numOrZero(l[1].remote_spill_gb))}` : null; } },
  { id: "sf_wh_undersized", noun: ["warehouse", "warehouses"], sort: "remote_spill_gb", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "suggested_size", label: "Next size" }, { k: "remote_spill_gb", label: "To slow disk" }, { k: "local_spill_gb", label: "To local disk" }, { k: "spilling_queries", label: "Queries" }, { k: "spill_time_pct", label: "Of run time" }, { k: "est_spilling_usd_list", label: "Spend of runs that spill" }] },
];
const SCANS: Block[] = [
  { id: "sf_query_full_scans", noun: ["pattern", "patterns"], sort: "exec_hours", cols: [Q, { k: "table_fqn", label: "Table", link: "table" }, W, { k: "runs", label: "Runs" }, { k: "avg_scan_pct", label: "Of the table read" }, { k: "scanned_tb", label: "Read, TB" }, { k: "exec_hours", label: "Run time" }, { k: "est_usd_list", label: "Spend" }],
    title: (rows) => { const w = [...rows].sort((a, b) => numOrZero(b.exec_hours) - numOrZero(a.exec_hours))[0]; return w.table_fqn ? `Reading all of ${shortName(w.table_fqn)} takes the most time: ${hrs(numOrZero(w.exec_hours))} in ${fmtInt(numOrZero(w.runs))} runs` : null; } },
  { id: "sf_perf_table_scan_selectivity", noun: ["table", "tables"], sort: "exec_hours", cols: [T, Q, { k: "warehouse", label: "Warehouse" }, { k: "is_clustered", label: "Has a key" }, { k: "queries", label: "Queries" }, { k: "matched_pct", label: "Rows kept" }, { k: "prune_pct", label: "Partitions skipped" }, { k: "exec_hours", label: "Run time" }, { k: "est_attributed_usd_list", label: "Spend of queries" }] },
  { id: "query_pruning_effectiveness", noun: ["row", "rows"], sort: "read_bytes_sum", keyCol: "warehouse_name", cols: [W, { k: "executed_by", label: "Who", link: "user" }, { k: "statement_type", label: "Statement" }, { k: "query_count", label: "Queries" }, { k: "poor_query_count", label: "Read too much" }, { k: "read_partitions_sum", label: "Partitions read" }, { k: "read_bytes_sum", label: "Read" }, { k: "days_flagged", label: "Days flagged" }] },
];
const CACHE: Block[] = [
  { id: "sf_query_result_cache_misses", noun: ["query", "queries"], sort: "est_usd_list", n: 20, keyCol: "query_hash", cols: [{ k: "query_hash", label: "Query", link: "query", width: "minmax(220px, 2fr)" }, W, { k: "main_user_name", label: "Who", link: "user" }, { k: "repeats", label: "Same text again" }, { k: "missed_runs", label: "Missed the cache" }, { k: "miss_pct", label: "Share" }, { k: "missed_exec_hours", label: "Run time" }, { k: "missed_scanned_gb", label: "Read again" }, { k: "est_usd_list", label: "Spend" }],
    title: (rows) => { const f = rows.filter(bad), m = sumOf(f, (r) => usd(r, "est_usd_list")); return f.length ? `${n1(f.length, "query", "queries")} sent with the same text miss the cache${m != null ? `: ${cash(m)} of spend` : ""}` : null; } },
  { id: "query_cache_coldstart", noun: ["warehouse and day", "warehouses and days"], sort: "query_count", keyCol: "warehouse_name", cols: [{ k: "day", label: "Day" }, W, { k: "query_count", label: "Queries" }, { k: "result_cache_hit_count", label: "Answer reused" }, { k: "read_io_cache_percent_weighted_avg", label: "Read from its disk" }, { k: "waiting_for_compute_ms_sum", label: "Waited for a start" }] },
];
const SLOWER: Block[] = [
  { id: "sf_perf_query_shape_regression", noun: ["pattern", "patterns"], sort: "recent_run_hours", cols: [Q, W, { k: "top_user", label: "Who", link: "user" }, { k: "base_p50_s", label: "Typical run, before" }, { k: "recent_p50_s", label: "Now" }, { k: "growth_pct", label: "Change" }, { k: "likely_cause", label: "Likely cause" }, { k: "recent_runs", label: "Runs" }, { k: "recent_run_hours", label: "Run time" }],
    title: (rows) => { const f = rows.filter(bad); return f.length ? `${fmtInt(f.length)} of ${n1(rows.length, "pattern")} got slower` : `None of the ${n1(rows.length, "pattern")} compared got slower`; } },
  { id: "sf_perf_table_pruning_regression", noun: ["table", "tables"], sort: "drop_pts", cols: [T, { k: "is_clustered", label: "Has a key" }, { k: "baseline_prune_ratio", label: "Skipped before", kind: "pct", render: (r) => share(r.baseline_prune_ratio), value: (r) => num(r.baseline_prune_ratio) }, { k: "last_prune_ratio", label: "Skips now", render: (r) => share(r.last_prune_ratio), value: (r) => num(r.last_prune_ratio) }, { k: "drop_pts", label: "Points lost" }, { k: "last_scans", label: "Scans" }, { k: "extra_partitions_scanned", label: "Partitions read in vain" }] },
];
/** A ratio from 0 to 1, or already a share. */
function share(v: unknown): string { const n = num(v); return n == null ? "–" : pct(n <= 1 ? n * 100 : n); }
const COMPILE: Block[] = [
  { id: "sf_query_compilation_heavy", noun: ["pattern", "patterns"], sort: "compile_hours", cols: [Q, { k: "main_user_name", label: "Who", link: "user" }, W, { k: "runs", label: "Runs" }, { k: "avg_compile_s", label: "Compile each" }, { k: "compile_pct", label: "Of its time" }, { k: "compile_hours", label: "Compile" }, { k: "max_text_length", label: "Longest text" }],
    title: (rows) => { const w = [...rows].sort((a, b) => numOrZero(b.compile_hours) - numOrZero(a.compile_hours))[0]; return numOrZero(w.compile_hours) > 0 ? `One pattern spends ${hrs(numOrZero(w.compile_hours))} on planning before it runs` : null; } },
];
const IDS = [...idsOf(SPILL, SCANS, CACHE, SLOWER, COMPILE), "query_local_spillage"];

function Main(p: ScreenProps) {
  useShapeNames(p.filters.window, p.filters.accountIds);
  const f = p.filters, by = p.findingsById;
  const s = useSrc("sf_query_remote_spill", f, by), miss = useSrc("sf_query_result_cache_misses", f, by), reg = useSrc("sf_perf_query_shape_regression", f, by);
  const rows = [...(s.rows || [])].sort((a, b) => numOrZero(b.remote_spill_gb) - numOrZero(a.remote_spill_gb));
  const total = totalOf(s, (r) => num(r.remote_spill_gb)), top = rows[0], topGb = top ? numOrZero(top.remote_spill_gb) : 0;
  const name = (r: typeof rows[0]) => shapeNameOf(String(r.query_parameterized_hash || ""), r, f.window).name;
  const spend = totalOf(s, (r) => usd(r, "est_usd_list")), missF = (miss.rows || []).filter(bad), slower = (reg.rows || []).filter(bad);
  const h = !s.rows ? missing("What spills to slow disk", s.why) : !total ? say("No query spilled to slow disk in this period.")
    : topGb / total >= 0.25 ? say(B("One query pattern"), " causes ", B(pct((100 * topGb) / total)), " of the ", B(gb(total)), " spilled to slow disk.") : say(B(gb(total)), " spilled to slow disk, in ", B(n1(rows.length, "query pattern")), ".");
  // Warehouse to pattern: the patterns that make most of it, the rest of each warehouse as one line.
  const main = rows.slice(0, 7), rest = new Map<string, number>();
  rows.slice(7).forEach((r) => rest.set(String(r.warehouse_name), (rest.get(String(r.warehouse_name)) || 0) + numOrZero(r.remote_spill_gb)));
  const links = [...main.map((r) => ({ from: String(r.warehouse_name), to: name(r), value: numOrZero(r.remote_spill_gb), bad: r === top && topGb / (total || 1) >= 0.25 })), ...[...rest].filter(([, v]) => v >= (total || 0) * 0.02).map(([w, v]) => ({ from: w, to: "other patterns", value: v }))];
  const whTop = new Map<string, number>(); rows.forEach((r) => whTop.set(String(r.warehouse_name), (whTop.get(String(r.warehouse_name)) || 0) + numOrZero(r.remote_spill_gb)));
  const w0 = [...whTop].sort((a, b) => b[1] - a[1])[0];
  const days = datesOf(p.meta, f.window).days;
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={s.loading || miss.loading || reg.loading} h={h}
      facts={<>
        <Fact k={`Spend of runs that spill, ${days} days`} v={money(spend, s.why || "the list is cut")} n={w0 ? `most on warehouse ${w0[0]}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "spill" })} />
        <Fact k="Same text, missed the cache" v={miss.rows ? (miss.cut ? "not counted" : `${fmtInt(missF.length)} of ${fmtInt(miss.rows.length)}`) : money(null, miss.why)} n={miss.rows ? `repeated queries worth a look; ${cash(sumOf(missF, (r) => usd(r, "est_usd_list")) ?? 0)} spend` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "cache" })} />
        <Fact k="Patterns that got slower" v={reg.rows ? `${fmtInt(slower.length)} of ${fmtInt(reg.rows.length)}` : money(null, reg.why)} onClick={() => p.goTo({ tab: TOPIC, subtab: "slower" })} />
      </>}
      title={total && w0 ? `${pct((100 * w0[1]) / total)} of it is warehouse ${w0[0]}${topGb ? `, ${pct((100 * topGb) / total)} one pattern` : ""}` : "Nothing spilled to slow disk"} of="Remote spill: data that did not fit in memory or on the warehouse's own disk"
      go={<GoPart p={p} topic={TOPIC} part="spill">{`All ${fmtInt(rows.length)} patterns`}</GoPart>}
      picture={!s.rows ? <Gone title="Spill is not shown" why={s.why} /> : links.length ? <Linked links={links} left="warehouse" right="query pattern" fmt={gb} unit="GB to slow disk" cut={rows.length > 7} /> : <p className="k-sm k-mut k-none">The check ran and found nothing here.</p>} />
  );
}

const spillPart = tab("spill", "Spill", SPILL);
function Spill(p: ScreenProps) {
  const a = useAgg("sf_qry_daily_by_warehouse", p.filters, p.findingsById, ["usage_date"], "bytes_spilled_remote"), dates = datesOf(p.meta, p.filters.window);
  const m = new Map((a.groups || []).map((g) => [String(g.key[0]).slice(0, 10), numOrZero(g.value) / 1024 ** 3]));
  return <><spillPart.View {...p} />{a.groups && <Section title="Slow disk, a day"><DayBars days={windowDayList(p.meta, p.filters.window, m.keys()).map((day) => ({ day, value: m.get(day) ?? null }))} fmt={gb} unit="to slow disk" partial={dates.partialDay} label="Remote spill a day" /></Section>}</>;
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "spill", label: "Spill", View: Spill }, tab("scans", "Scans", SCANS), tab("cache", "Cache", CACHE), tab("slower", "Got slower", SLOWER), tab("compile", "Compile", COMPILE), checksPart(TOPIC, IDS)],
  replaces: { "queries.efficiency": "main" },
};
