// web/src/screens/compute-queries.screen.tsx -- Compute > Queries: the query patterns that take the money, the ones that came back and the one
// that ran on a single day, then runs again, long runs, failures, what they do and who sends them. SQL text is never shown.
import { fmtDayShort, fmtInt, plainText } from "../format";
import { DayBars } from "../components/pics";
import { numOrZero } from "../components/hooks";
import { shapeNameOf, useShapeNames } from "../components/shapes";
import { CxBars } from "../components/cx";
import { DrawerBus } from "../components/drawer";
import { openProfile } from "../components/profile";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { datesOf, useAgg, useSrc, windowDayList } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, cash, checksPart, gb, hrs, idsOf, n1, pct, say, sumOf, tab, totalOf, usd } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { TIME_COLS } from "./time_went";
import { num } from "./today_data";
import { DUR, Durations, LIST, WHO as DUR_WHO } from "./query_dur";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "compute-queries";
const Q: Col = { k: "query_parameterized_hash", label: "Query pattern", link: "query", width: "minmax(220px, 2fr)" };
const W: Col = { k: "warehouse_name", label: "Warehouse", link: "warehouse" };
const U: Col = { k: "main_user_name", label: "Who", link: "user" };
const most = (rows: Row[], k: string) => [...rows].sort((a, b) => (num(b[k]) ?? 0) - (num(a[k]) ?? 0))[0];

const ALL: Block[] = [
  { id: "sf_query_shape_names", noun: ["pattern", "patterns"], sort: "est_usd_list", n: 25, cols: [Q, { k: "user_name", label: "Who", link: "user" }, W, { k: "est_usd_list", label: "Spend" }, { k: "runs", label: "Runs" }, { k: "task_full_name", label: "Task", link: "task" }, { k: "main_query_tag", label: "Query tag" }, { k: "first_seen", label: "First run" }, { k: "last_seen", label: "Last run" }],
    title: (rows, s) => `${s.cut ? "The costliest " : ""}${n1(rows.length, "query pattern")}, named by task, tag or table` },
  { id: "query_top_by_cost", noun: ["pattern", "patterns"], sort: "est_cost_usd_list", keyCol: "group_id", cols: [{ k: "group_id", label: "Query pattern", link: "query", width: "minmax(220px, 2fr)" }, { k: "warehouse_id", label: "Warehouse", link: "warehouse" }, { k: "top_user", label: "Who", link: "user" }, { k: "est_cost_usd_list", label: "Spend" }, { k: "runs", label: "Runs" }, { k: "avg_exec_ms", label: "Each run" }, { k: "max_exec_ms", label: "Longest" }, { k: "read_bytes", label: "Read" }, { k: "spilled_bytes", label: "Spilled" }, ...TIME_COLS] },
];
const REP: Block[] = [
  { id: "sf_query_repeated_expensive", noun: ["pattern", "patterns"], sort: "est_usd_list", cols: [Q, W, U, { k: "runs", label: "Runs" }, { k: "runs_per_day", label: "A day" }, { k: "avg_exec_s", label: "Each run" }, { k: "scanned_gb", label: "Read" }, { k: "cache_scan_pct", label: "From cache" }, { k: "est_usd_list", label: "Spend" }, ...TIME_COLS],
    title: (rows) => { const t = sumOf(rows, (r) => usd(r, "est_usd_list")); return t != null ? `${n1(rows.length, "pattern")} run again and again: ${cash(t)} of spend` : null; } },
  { id: "sf_query_result_cache_misses", noun: ["query", "queries"], sort: "est_usd_list", keyCol: "query_hash", cols: [{ k: "query_hash", label: "Query", link: "query", width: "minmax(220px, 2fr)" }, W, U, { k: "repeats", label: "Same text again" }, { k: "missed_runs", label: "Missed the cache" }, { k: "miss_pct", label: "Share" }, { k: "missed_exec_hours", label: "Run time" }, { k: "est_usd_list", label: "Spend" }] },
  { id: "query_costly_statements_grouped", noun: ["pattern", "patterns"], sort: "total_exec_ms", keyCol: "statement_fingerprint", cols: [{ k: "statement_fingerprint", label: "Query pattern", link: "query", width: "minmax(220px, 2fr)" }, { k: "statement_type", label: "Statement" }, { k: "runs", label: "Runs" }, { k: "total_exec_ms", label: "Run time" }, { k: "avg_exec_ms", label: "Each run" }, { k: "max_exec_ms", label: "Longest" }, { k: "distinct_warehouses", label: "Warehouses" }, { k: "last_seen", label: "Last run" }, ...TIME_COLS] },
];
const LONG: Block[] = [
  { id: "sf_query_long_running", noun: ["pattern", "patterns"], sort: "max_hours", cols: [Q, W, { k: "warehouse_size", label: "Size" }, { k: "long_runs", label: "Long runs" }, { k: "max_hours", label: "Longest" }, { k: "total_hours", label: "Run time" }, { k: "timed_out_runs", label: "Timed out" }, { k: "failed_runs", label: "Failed" }, { k: "last_seen", label: "Last run" }, { k: "est_usd_list", label: "Spend" }, ...TIME_COLS],
    title: (rows) => `The longest run took ${hrs(num(most(rows, "max_hours").max_hours) ?? 0)}` },
  { id: "sf_query_large_result_sets", noun: ["pattern", "patterns"], sort: "result_gb", cols: [Q, W, U, { k: "client", label: "Tool" }, { k: "runs", label: "Runs" }, { k: "rows_out", label: "Rows out" }, { k: "max_rows_out", label: "Most in one run" }, { k: "result_gb", label: "Result" }, { k: "scanned_gb", label: "Read" }] },
];
const IO: Block[] = [{ id: "sf_query_io_by_shape", noun: ["pattern", "patterns"], sort: "gb_read", n: 25, cols: [Q, W, { k: "user_name", label: "Who", link: "user" }, { k: "runs", label: "Runs" }, { k: "gb_read", label: "Read" }, { k: "gb_written", label: "Written" }, { k: "gb_result", label: "Result" }, { k: "rows_out", label: "Rows out" }, { k: "rows_inserted", label: "Inserted" }, { k: "rows_updated", label: "Changed" }, { k: "rows_deleted", label: "Deleted" }, { k: "gb_read_per_1k_rows", label: "GB read per 1,000 rows", kind: "int" }],
  title: (rows, s) => { const r = totalOf(s, (x) => num(x.gb_read)), w = totalOf(s, (x) => num(x.gb_written)), f = rows.filter((x) => x.status === "WARN"); return r != null && w != null ? `The listed patterns read ${gb(r)} and wrote ${gb(w)}${f.length ? `; ${n1(f.length, "pattern")} ${f.length === 1 ? "reads" : "read"} much for few rows` : ""}` : null; },
  pic: (rows) => <div className="k-tk-cols">{([["Most read", "gb_read"], ["Most written", "gb_written"]] as const).map(([t, k]) => { const l = [...rows].filter((r) => (num(r[k]) ?? 0) > 0).sort((a, b) => num(b[k])! - num(a[k])!).slice(0, 6); return <div key={k}><h3 className="k-tk-h3">{t}</h3><CxBars ariaLabel={t} layout="above" emptyText="None." items={l.map((r, i) => ({ key: `${r.query_parameterized_hash}${i}`, label: shapeNameOf(String(r.query_parameterized_hash), r).name, value: num(r[k])!, valueText: gb(num(r[k])!), share: `${fmtInt(num(r.rows_out) ?? 0)} rows out`, onClick: () => DrawerBus.open({ id: "sf_query_io_by_shape", col: "query_parameterized_hash", val: String(r.query_parameterized_hash) } as any) }))} /></div>; })}</div> }];
const FAIL: Block[] = [
  { id: "sf_query_failed_by_error", noun: ["error", "errors"], sort: "failures", keyCol: "error_pattern", cols: [{ k: "error_pattern", label: "Error", width: "minmax(220px, 2fr)" }, { k: "error_code", label: "Code", kind: "text" }, { k: "failures", label: "Failures" }, { k: "days_seen", label: "On days" }, W, U, { k: "main_query_type", label: "Statement" }, { k: "last_seen", label: "Last seen" }, { k: "est_usd_list", label: "Spend of failed runs" }],
    title: (rows) => { const t = sumOf(rows, (r) => num(r.failures)), w = most(rows, "failures"); return t ? `${fmtInt(numOrZero(w.failures))} of the ${fmtInt(t)} failures are one error` : null; } },
  { id: "cost_failed_statement_waste", noun: ["warehouse", "warehouses"], sort: "est_wasted_usd_list", cols: [{ k: "warehouse_id", label: "Warehouse", link: "warehouse" }, { k: "statements", label: "Statements" }, { k: "failed_statements", label: "Failed" }, { k: "canceled_statements", label: "Cancelled" }, { k: "failed_cost_share_pct", label: "Of its query spend" }, { k: "est_wasted_usd_list", label: "Paid for failed runs" }, { k: "waste_reason", label: "Why" }] },
];
const KIND: Block[] = [
  { id: "sf_query_cost_by_statement_type", noun: ["statement type", "statement types"], sort: "est_attributed_usd_list", cols: [{ k: "statement_type", label: "Statement" }, { k: "statement_kind", label: "Kind" }, { k: "queries", label: "Queries" }, { k: "est_attributed_usd_list", label: "Spend of queries" }, { k: "share_of_attributed_pct", label: "Share" }, { k: "elapsed_hours", label: "Run time" }, { k: "est_billed_cloud_services_usd_list", label: "Cloud services" }],
    title: (rows) => { const w = [...rows].sort((a, b) => (usd(b, "est_attributed_usd_list") ?? 0) - (usd(a, "est_attributed_usd_list") ?? 0))[0]; const s = num(w.share_of_attributed_pct); return s != null ? `${w.statement_type} takes ${pct(s)} of the query spend` : null; } },
  { id: "sf_use_query_type_mix", noun: ["warehouse", "warehouses"], sort: "est_attributed_usd_list", cols: [W, { k: "main_kind", label: "Mostly" }, { k: "queries", label: "Queries" }, { k: "read_pct", label: "Reads" }, { k: "dml_pct", label: "Writes" }, { k: "metadata_pct", label: "Metadata" }, { k: "est_attributed_usd_list", label: "Spend of queries" }] },
];
const WHO: Block[] = [
  { id: "sf_query_by_client_application", noun: ["tool on a warehouse", "tools on a warehouse"], sort: "est_usd_list", keyCol: "client", cols: [{ k: "client", label: "Tool" }, W, { k: "main_user_name", label: "Most by", link: "user" }, { k: "queries", label: "Queries" }, { k: "distinct_users", label: "Users" }, { k: "untagged_pct", label: "No tag" }, { k: "failed_pct", label: "Failed" }, { k: "est_usd_list", label: "Spend" }, { k: "credit_share_pct", label: "Share" }] },
  { id: "query_provenance_by_source", noun: ["source", "sources"], sort: "total_duration_ms_sum", keyCol: "executed_by", cols: [{ k: "executed_by", label: "Who", link: "user" }, { k: "identity_type", label: "Kind of user" }, { k: "source_kind", label: "From" }, { k: "warehouse_id", label: "Warehouse", link: "warehouse" }, { k: "query_count", label: "Queries" }, { k: "total_duration_ms_sum", label: "Run time" }, { k: "p95_total_duration_ms", label: "Slow runs (p95)" }, { k: "read_bytes_sum", label: "Read" }] },
];
const FLAGS: Block[] = [
  { id: "sf_perf_query_insights_opportunities", noun: ["pattern", "patterns"], sort: "est_attributed_usd_list", cols: [Q, { k: "insight_topic", label: "What Snowflake says" }, { k: "warehouse", label: "Warehouse" }, { k: "queries", label: "Queries" }, { k: "elapsed_hours", label: "Run time" }, { k: "est_attributed_usd_list", label: "Spend of queries" }] },
  { id: "sf_perf_query_insights_by_warehouse", noun: ["warehouse", "warehouses"], sort: "est_within_usd_list", cols: [W, { k: "flagged_queries", label: "Queries" }, { k: "dominant_insight", label: "Mostly" }, { k: "flagged_share_pct", label: "Of its spend" }, { k: "est_within_usd_list", label: "Spend" }] },
  { id: "sf_use_query_profile", noun: ["table or user", "tables and users"], sort: "total_elapsed_h", keyCol: "table_fqn", cols: [{ k: "table_fqn", label: "Table", link: "table" }, { k: "user_name", label: "User", link: "user" }, { k: "queries", label: "Queries" }, { k: "avg_elapsed_s", label: "Each" }, { k: "p90_elapsed_s", label: "Slow (p90)" }, { k: "total_elapsed_h", label: "Run time" }, { k: "scan_pct", label: "Scanned" }, { k: "gb_scanned", label: "Read" }, { k: "gb_spilled", label: "Spilled" }, ...TIME_COLS] },
];
const IDS = [...idsOf(ALL, IO, REP, LONG, FAIL, KIND, WHO, FLAGS), "sf_query_shape_daily", "sf_use_top_query_shapes", DUR, DUR_WHO, LIST];

/** A pattern that ran on one day only: its whole spend is spent once. */
const oneDay = (r: Row) => !!r.first_seen && String(r.first_seen).slice(0, 10) === String(r.last_seen || "").slice(0, 10);
const TOP = 10;

function usePatterns(p: ScreenProps) {
  const s = useSrc("sf_query_shape_names", p.filters, p.findingsById, 5000);
  const rows = [...(s.rows || [])].filter((r) => usd(r, "est_usd_list") != null).sort((a, b) => (usd(b, "est_usd_list") ?? 0) - (usd(a, "est_usd_list") ?? 0));
  return { s, rows };
}

function Main(p: ScreenProps) {
  useShapeNames(p.filters.window, p.filters.accountIds);
  const { s, rows } = usePatterns(p), long = useSrc("sf_query_long_running", p.filters, p.findingsById);
  const kind = useSrc("sf_query_cost_by_statement_type", p.filters, p.findingsById), day = useAgg("sf_qry_daily_by_warehouse", p.filters, p.findingsById, ["usage_date"], "failed_queries");
  const top = rows.slice(0, TOP), once = top.filter(oneDay)[0];
  // The total of every query is the statement-type check's: the pattern list can be cut.
  const total = totalOf(kind, (r) => usd(r, "est_attributed_usd_list")), topUsd = sumOf(top, (r) => usd(r, "est_usd_list"));
  const share = total && topUsd != null ? (100 * topUsd) / total : null;
  const h = !s.rows ? missing("The query patterns", s.why) : !top.length ? say("No query pattern has a spend in this period.")
    : share != null ? say(B(n1(top.length, "query pattern")), " cost ", B(pct(share)), " of the query spend", ...(once ? ["; one took ", B(cash(usd(once, "est_usd_list")!)), " in a single day"] : []), ".")
      : say(B(n1(top.length, "query pattern")), " cost ", B(cash(topUsd || 0)), ".");
  const longest = long.rows && long.rows.length ? most(long.rows, "max_hours") : null;
  const failed = day.groups ? day.total : null;
  const name = (r: Row) => shapeNameOf(String(r.query_parameterized_hash || ""), r, p.filters.window).name;
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={s.loading || kind.loading} h={h}
      facts={<>
        <Fact k={`All query spend, ${datesOf(p.meta, p.filters.window).days} days`} v={money(total, kind.why)} n={topUsd != null && s.rows ? `${cash(topUsd)} of it in ${fmtInt(top.length)} patterns; idle time is not in it` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "all" })} />
        <Fact k="Failed or cancelled" v={failed == null ? money(null, day.why) : fmtInt(failed)} n="queries" onClick={() => p.goTo({ tab: TOPIC, subtab: "fail" })} />
        <Fact k="Longest run" v={longest ? hrs(num(longest.max_hours) ?? 0) : long.rows ? "none" : money(null, long.why)} n={longest ? `on warehouse ${longest.warehouse_name}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "long" })} />
      </>}
      title={once ? `${top.filter(oneDay).length === 1 ? "One of them" : `${fmtInt(top.filter(oneDay).length)} of them`} ran on a single day; the others come back` : `The ${fmtInt(top.length)} costliest patterns all come back`} of="A pattern is the same SQL with other values. Spend of the queries, idle time not in it."
      go={<GoPart p={p} topic={TOPIC} part="all">All patterns</GoPart>}
      picture={s.rows ? <CxBars ariaLabel="Spend by query pattern" layout="grid" labelWidth={380} items={top.map((r) => ({ key: String(r.query_parameterized_hash), label: name(r), value: usd(r, "est_usd_list")!, valueText: cash(usd(r, "est_usd_list")!), share: `${fmtInt(numOrZero(r.runs))} runs${oneDay(r) ? `, ${fmtDayShort(String(r.first_seen).slice(0, 10))} only` : ""}`, tone: oneDay(r) ? "hatch" as const : "c1" as const, onClick: () => openProfile(p.goTo, "shape", String(r.query_parameterized_hash)) }))}
        foot={once ? "Striped: ran on one day only, so a fix saves nothing more." : undefined} /> : <Gone title="Query patterns are not shown" why={s.why} />} />
  );
}

/** Queries, failures and the spend of the costliest patterns, by day. */
function Trend(p: ScreenProps) {
  const d = useAgg("sf_qry_daily_by_warehouse", p.filters, p.findingsById, ["usage_date"], "queries", ["failed_queries", "total_elapsed_s"]), sh = useAgg("sf_query_shape_daily", p.filters, p.findingsById, ["usage_date"], "est_usd_list");
  const dates = datesOf(p.meta, p.filters.window);
  if (d.loading || sh.loading) return <SubTab p={p} title="…"><span /></SubTab>;
  const pts = (a: typeof d, v: (g: Row) => number) => { const m = new Map((a.groups || []).map((g) => [String(g.key[0]).slice(0, 10), v(g)])); return windowDayList(p.meta, p.filters.window, m.keys()).map((day) => ({ day, value: m.has(day) ? m.get(day)! : null })); };
  const q = pts(d, (g) => numOrZero(g.value)), full = q.filter((x) => x.day !== dates.partialDay && x.value != null), half = Math.floor(full.length / 2), s = (l: typeof full) => l.reduce((a, x) => a + x.value!, 0);
  return (
    <SubTab p={p} title={d.groups && full.length > 1 ? `${fmtInt(s(full.slice(0, half)))} queries in the first ${fmtInt(half)} days, ${fmtInt(s(full.slice(full.length - half)))} in the last ${fmtInt(half)}` : "Queries by day are not shown"}>
      {d.groups ? <>
        <Section title="Queries a day"><DayBars days={q} unit="queries" partial={dates.partialDay} label="Queries a day" /></Section>
        <Section title="Failed or cancelled a day"><DayBars days={pts(d, (g) => numOrZero(g.also && g.also.failed_queries))} unit="queries" partial={dates.partialDay} label="Failed queries a day" /></Section>
      </> : <Gone title="Not shown" why={d.why} />}
      {sh.groups && !sh.unpriced && <Section title="Spend a day of the costliest patterns" of="the patterns the export keeps by day"><DayBars days={pts(sh, (g) => numOrZero(g.value) * (1 - sh.disc))} fmt={cash} unit="spend of queries" partial={dates.partialDay} label="Spend a day" /></Section>}
    </SubTab>
  );
}

function Tags(p: ScreenProps) {
  const a = useAgg("sf_cost_query_attribution_by_query_tag", p.filters, p.findingsById, ["query_tag", "row_kind"], "est_attributed_usd_list", ["queries"]);
  const list = (a.groups || []).filter((g) => g.key[1] !== "idle").map((g) => ({ tag: g.key[1] === "untagged" ? null : String(g.key[0]), usd: numOrZero(g.value) * (1 - a.disc), runs: numOrZero(g.also && g.also.queries) })).sort((x, y) => y.usd - x.usd);
  const total = list.reduce((s, x) => s + x.usd, 0), none = list.find((x) => !x.tag);
  return (
    <SubTab p={p} title={a.loading ? "…" : !a.groups || a.unpriced ? "Spend by query tag is not shown" : total ? `${pct((100 * (none ? none.usd : 0)) / total)} of the query spend has no query tag` : "No spend to split by query tag"}>
      <section className="k-sec">{!a.groups || a.unpriced ? <Gone title="Not shown" why={a.why} /> : <CxBars ariaLabel="Spend by query tag" layout="grid" labelWidth={380} n={25} noun="tags" items={list.map((x) => ({ key: x.tag || "-", label: x.tag ? plainText(x.tag) : "no query tag", value: x.usd, valueText: cash(x.usd), share: n1(x.runs, "query", "queries"), tone: x.tag ? "c1" as const : "hatch" as const, onClick: x.tag ? () => openProfile(p.goTo, "tag", x.tag!) : () => DrawerBus.open({ id: "sf_query_shape_names" } as any) }))} />}</section>
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [
    { key: "main", label: "Overview", View: Main }, { key: "dur", label: "How long", View: Durations, ids: [DUR, DUR_WHO, LIST] }, tab("all", "All patterns", ALL), tab("rep", "Run again", REP), tab("long", "Long runs", LONG), tab("io", "Read & written", IO), tab("fail", "Failures", FAIL),
    { key: "trend", label: "Change", View: Trend }, tab("kind", "What it does", KIND), tab("who", "Who & tool", WHO), { key: "tags", label: "Tags", View: Tags }, tab("flags", "Flagged", FLAGS), checksPart(TOPIC, IDS),
  ],
  replaces: { "queries.summary": "main", "queries.heavy": "all", "queries.team": "who" },
};
