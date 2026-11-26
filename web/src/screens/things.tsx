// web/src/screens/things.tsx -- the kinds of thing that have a story page (thing_page.tsx): what each reads, says first and lists.
import { fmtDayShort, fmtInt } from "../format";
import { CxBars } from "../components/cx";
import { DayBars } from "../components/pics";
import { numOrZero } from "../components/hooks";
import { Names } from "../components/names";
import { openProfile } from "../components/profile";
import { shapeNameOf } from "../components/shapes";
import { Fact, Gone, money } from "./cost_kit";
import { datesOf, windowDayList } from "./totals";
import type { Src } from "./totals";
import { B, cash, changeParts, desc, gb, hrs, n1, pct, say, secs, sumOf, usd } from "./topic_kit";
import { TIME_COLS } from "./time_went";
import type { Col } from "./topic_kit";
import { num } from "./today_data";
import { task } from "./thing_task";
import { role, user } from "./thing_people";
import { database, object, table } from "./thing_object";
import { Durations } from "./query_dur";
import { CACHE, CACHE_T, CYCLE } from "./compute-warehouses.screen";
import type { Thing, ThingCtx } from "./thing_page";
import type { Row } from "../types";

const Q: Col = { k: "query_parameterized_hash", label: "Query pattern", link: "query", width: "minmax(220px, 2fr)" };
const first = (s: Src | undefined): Row | null => (s && s.rows && s.rows[0]) || null;
const n = (r: Row | null, k: string) => (r ? num(r[k]) : null);
/** One value a day over the window; a day with no row is not recorded, never zero. */
function daysOf(c: ThingCtx, s: Src, day: string, v: (r: Row) => number | null) {
  const m = new Map<string, number>();
  (s.rows || []).forEach((r) => { const x = v(r), k = String(r[day]).slice(0, 10); if (x != null) m.set(k, (m.get(k) || 0) + x); });
  return windowDayList(c.p.meta, c.p.filters.window, m.keys()).map((d) => ({ day: d, value: m.has(d) ? m.get(d)! : null }));
}

// ─────────── A warehouse, by its name
const warehouse: Thing = {
  word: "Warehouse",
  resolve: (id) => Names.warehouseNamed(id),
  match: (id) => { const x = Names.warehouseId(id); return [`warehouse_name:${id}`, ...(x ? [`warehouse_id:${x}`, `warehouse:${id} (${x})`] : [])]; },
  reads: ["sf_wh_state_daily", "cost_chargeback_by_warehouse", "sf_wh_idle_minutes", "query_warehouse_pressure", "sf_wh_config_current", "sf_query_shape_names", "sf_chg_by_warehouse_and_user_daily"],
  headline: (c) => {
    const cb = first(c.src.cost_chargeback_by_warehouse), spend = sumOf(c.src.sf_wh_state_daily.rows, (r) => usd(r, "est_compute_usd_list")), now = cb ? usd(cb, "usd_list") : spend;
    const idle = first(c.src.sf_wh_idle_minutes), w = idle ? usd(idle, "est_wasted_usd_list") : null, pr = first(c.src.query_warehouse_pressure), wait = pr ? (n(pr, "waiting_at_capacity_s_sum") ?? 0) / 3600 : 0, lock = pr ? (n(pr, "blocked_s_sum") ?? 0) / 3600 : 0;
    const tail = w && now && w >= 0.1 * now ? ["; ", B(cash(w)), " of it ran no query"] : lock >= 1 && lock >= wait ? ["; queries waited ", B(hrs(lock)), " on locked tables"] : wait >= 0.5 ? ["; queries waited ", B(hrs(wait)), " for a free slot"] : [];
    return say("Warehouse ", B(c.id), ...(now != null ? [" cost ", B(cash(now)), cb ? changeParts(now, usd(cb, "prev_usd_list")) : []] : [": cost not shown"]), ...tail, ".");
  },
  facts: (c) => {
    const f = first(c.src.sf_wh_config_current), idle = first(c.src.sf_wh_idle_minutes), pr = first(c.src.query_warehouse_pressure), who = c.src.sf_chg_by_warehouse_and_user_daily, users = new Set((who.rows || []).map((r) => r.user_name).filter(Boolean));
    const up = n(idle, "up_minutes"), busy = n(idle, "busy_minutes");
    return <>
      <Fact k="What it is" v={(f && f.warehouse_size) || (idle && idle.warehouse_size) || money(null, "settings not visible to this role")} n={[f && f.credits_per_hour != null ? `${fmtInt(Number(f.credits_per_hour))} credits an hour` : null, up != null ? `up ${hrs(up / 60)}` : null, busy != null ? `busy ${hrs(busy / 60)}` : null].filter(Boolean).join(", ") || undefined} />
      <Fact k="Queries" v={pr ? fmtInt(n(pr, "query_count") ?? 0) : money(null, c.src.query_warehouse_pressure.why || "none recorded")} n={pr ? `${fmtInt(n(pr, "queued_at_capacity_count") ?? 0)} waited for a slot, ${fmtInt(n(pr, "spilling_query_count") ?? 0)} spilled to disk` : undefined} />
      <Fact k="Who uses it" v={who.rows ? n1(users.size, "user") : money(null, who.why)} n={n(f, "auto_stop_minutes") != null ? `stops after ${secs(n(f, "auto_stop_minutes")! * 60)} with no query` : undefined} />
    </>;
  },
  picture: (c) => {
    const s = c.src.sf_query_shape_names, l = [...(s.rows || [])].filter((r) => (usd(r, "est_usd_list") ?? 0) > 0).sort(desc("est_usd_list")), t = sumOf(l, (r) => usd(r, "est_usd_list"));
    if (!s.rows) return { title: "What runs on it", body: <Gone title="Not shown" why={s.why} /> };
    if (!l.length || !t) return { title: "No query pattern on it has a spend", body: null };
    const name = (r: Row) => shapeNameOf(String(r.query_parameterized_hash), r, c.p.filters.window).name;
    return { title: `${pct((100 * usd(l[0], "est_usd_list")!) / t)} of its query spend is one pattern: ${name(l[0])}`, body: <CxBars ariaLabel="Query patterns by spend" layout="grid" labelWidth={380} n={7} noun="patterns" items={l.map((r) => ({ key: String(r.query_parameterized_hash), label: name(r), value: usd(r, "est_usd_list")!, valueText: cash(usd(r, "est_usd_list")!), share: `${fmtInt(numOrZero(r.runs))} runs`, onClick: () => openProfile(c.p.goTo, "shape", String(r.query_parameterized_hash)) }))} foot="Spend of the queries; idle time is not in it." /> };
  },
  back: { tab: "compute-warehouses", label: "Warehouses" },
  tabs: [
    { key: "history", label: "History", blocks: [
      { id: "sf_wh_state_daily", noun: ["day", "days"], sort: "usage_date", n: 31, title: () => "Spend, hours up and busy, a day", pic: (rows, _s, p) => { const m = new Map(rows.map((r) => [String(r.usage_date).slice(0, 10), usd(r, "est_compute_usd_list")])); return <DayBars days={windowDayList(p.meta, p.filters.window, m.keys()).map((d) => ({ day: d, value: m.get(d) ?? null }))} fmt={cash} unit="compute" partial={datesOf(p.meta, p.filters.window).partialDay} label="Compute a day" />; },
        cols: [{ k: "usage_date", label: "Day" }, { k: "est_compute_usd_list", label: "Spend" }, { k: "up_hours", label: "Up" }, { k: "busy_hours", label: "Busy" }, { k: "idle_hours", label: "Idle" }] },
      { id: "sf_wh_spend_monthly", noun: ["month", "months"], sort: "month_start", title: () => "Spend a month", cols: [{ k: "month_start", label: "Month", kind: "day" }, { k: "usd_list", label: "Spend" }, { k: "credits_billed", label: "Credits" }, { k: "days_captured", label: "Days" }, { k: "is_partial_month", label: "Partial" }] },
      { id: "sf_qry_kind_by_warehouse_hour", noun: ["hour and kind", "hours and kinds"], sort: "queries", title: () => "What runs at which hour, UTC", cols: [{ k: "hour_of_day", label: "Hour", kind: "int" }, { k: "statement_kind", label: "Kind" }, { k: "queries", label: "Queries" }, { k: "active_days", label: "Days" }, { k: "elapsed_hours", label: "Run time" }] },
      { id: "sf_qry_daily_by_warehouse", noun: ["day", "days"], sort: "usage_date", title: () => "Queries, waits and spill, a day", cols: [{ k: "usage_date", label: "Day" }, { k: "queries", label: "Queries" }, { k: "failed_queries", label: "Failed" }, { k: "p95_elapsed_s", label: "Slow runs (p95)" }, { k: "blocked_s", label: "Lock" }, { k: "queued_overload_s", label: "No free slot" }, { k: "queued_provisioning_s", label: "Start" }, { k: "compilation_s", label: "Compile" }, { k: "bytes_spilled_remote", label: "To slow disk" }] },
    ] },
    { key: "fix", label: "Which fix", blocks: [
      { id: "sf_wh_auto_suspend_tuning", cols: [{ k: "auto_suspend_s", label: "Stops after" }, { k: "idle_min_now", label: "Idle now", kind: "min" }, { k: "idle_min_60s", label: "At 60 s", kind: "min" }, { k: "idle_min_120s", label: "At 120 s", kind: "min" }, { k: "idle_min_300s", label: "At 300 s", kind: "min" }, { k: "idle_min_600s", label: "At 600 s", kind: "min" }, { k: "median_gap_s", label: "Typical gap" }, { k: "est_saving_usd_list", label: "Saving" }] },
      { ...CYCLE, pic: undefined, title: undefined, cols: CYCLE.cols.slice(1) },
      { ...CACHE, keyCol: "warehouse_id", pic: undefined, title: undefined, cols: CACHE.cols.slice(1) },
      { ...CACHE_T, title: undefined, cols: CACHE_T.cols.slice(1) },
      { id: "sf_wh_adaptive_fit", cols: [{ k: "verdict", label: "Adaptive?" }, { k: "reasons", label: "Why", width: "minmax(220px, 2fr)" }, { k: "why_not", label: "Why not" }, { k: "idle_pct", label: "Idle" }, { k: "queued_hours", label: "Waited, hours" }, { k: "convert_sql", label: "To test", width: "minmax(220px, 2fr)" }] },
      { id: "sf_wh_oversized", cols: [{ k: "warehouse_size", label: "Size" }, { k: "suggested_size", label: "Next size" }, { k: "small_query_pct", label: "Small queries" }, { k: "p90_exec_s", label: "Slow runs (p90)" }, { k: "spill_reason", label: "Spill" }, { k: "est_saving_usd_list", label: "Saving" }] },
      { id: "sf_wh_undersized", cols: [{ k: "warehouse_size", label: "Size" }, { k: "suggested_size", label: "Next size" }, { k: "remote_spill_gb", label: "To slow disk" }, { k: "spill_time_pct", label: "Of run time" }, { k: "est_spilling_usd_list", label: "Spend of runs that spill" }] },
      { id: "sf_wh_consolidation_candidates", cols: [{ k: "partners", label: "Could share with" }, { k: "shared_hours", label: "Hours together" }, { k: "est_saving_usd_list", label: "Saving" }] },
      { id: "sf_wh_resize_left_upsized", cols: [{ k: "baseline_size", label: "Was" }, { k: "current_size", label: "Is" }, { k: "current_size_since", label: "Since", kind: "day" }, { k: "resized_by", label: "By", link: "user" }, { k: "est_saving_usd_list", label: "Saving" }] },
      { id: "sf_wh_multicluster_scaling", cols: [{ k: "scaling_policy", label: "Policy" }, { k: "min_clusters", label: "Clusters, least" }, { k: "max_clusters", label: "Most" }, { k: "max_cluster_seen", label: "Seen" }, { k: "queued_hours", label: "Query-hours queued", help: "Queued queries times the hours they queued, from the warehouse load. Not the time one query waited." }, { k: "scaling_hint", label: "Hint" }] },
      { id: "sf_wh_keepalive_pollers", cols: [{ k: "top_poll_user_name", label: "Who keeps it awake", link: "user" }, { k: "top_poll_type", label: "With" }, { k: "top_poll_every_s", label: "Every" }, { k: "up_hours_now", label: "Up" }, { k: "up_hours_without_polls", label: "Needed" }, { k: "est_idle_context_usd_list", label: "Idle spend" }] },
    ] },
    { key: "shapes", label: "All patterns", blocks: [
      { id: "sf_query_shape_names", noun: ["pattern", "patterns"], sort: "est_usd_list", n: 25, cols: [Q, { k: "user_name", label: "Who", link: "user" }, { k: "est_usd_list", label: "Spend" }, { k: "runs", label: "Runs" }, { k: "task_full_name", label: "Task", link: "task" }, { k: "main_query_tag", label: "Query tag" }, { k: "last_seen", label: "Last run" }] },
      { id: "sf_query_remote_spill", noun: ["pattern", "patterns"], sort: "remote_spill_gb", cols: [Q, { k: "remote_spill_gb", label: "To slow disk" }, { k: "spilling_runs", label: "Runs" }, { k: "exec_hours", label: "Run time" }, { k: "est_usd_list", label: "Spend" }] },
      { id: "sf_query_long_running", noun: ["pattern", "patterns"], sort: "max_hours", cols: [Q, { k: "max_hours", label: "Longest" }, { k: "long_runs", label: "Long runs" }, { k: "failed_runs", label: "Failed" }, { k: "est_usd_list", label: "Spend" }, ...TIME_COLS] },
    ] },
    { key: "dur", label: "How long queries ran", top: (c) => <Durations {...c.p} only={c.id} />, blocks: [] },
    { key: "users", label: "Users & who starts it", blocks: [
      { id: "sf_wh_started_by", noun: ["pattern", "patterns"], sort: "starts", keyCol: "query_parameterized_hash", cols: [{ k: "user_name", label: "Started by", link: "user" }, { k: "query_parameterized_hash", label: "Query pattern", link: "query", width: "minmax(200px, 2fr)" }, { k: "starts", label: "Starts" }, { k: "start_share_pct", label: "Of its starts" }, { k: "short_runs", label: "Up under a minute" }, { k: "last_start", label: "Last start" }] },
      { id: "query_provenance_by_source", noun: ["source", "sources"], sort: "total_duration_ms_sum", cols: [{ k: "executed_by", label: "Who", link: "user" }, { k: "identity_type", label: "Kind of user" }, { k: "source_kind", label: "From" }, { k: "query_count", label: "Queries" }, { k: "total_duration_ms_sum", label: "Run time" }, { k: "p95_total_duration_ms", label: "Slow runs (p95)" }] },
      { id: "sf_chg_by_warehouse_and_user_daily", noun: ["user and day", "users and days"], sort: "usage_date", cols: [{ k: "usage_date", label: "Day" }, { k: "user_name", label: "Who", link: "user" }, { k: "queries", label: "Queries" }, { k: "est_usd_list", label: "Spend" }] },
    ] },
    { key: "settings", label: "Settings", blocks: [
      { id: "sf_wh_config_current", cols: [{ k: "warehouse_type", label: "Type" }, { k: "warehouse_generation", label: "Generation" }, { k: "warehouse_size", label: "Size" }, { k: "credits_per_hour", label: "Credits an hour" }, { k: "min_clusters", label: "Clusters, least" }, { k: "max_clusters", label: "Most" }, { k: "auto_stop_minutes", label: "Stops after", kind: "min" }, { k: "tags", label: "Tags" }] },
      { id: "sf_wh_config_posture", cols: [{ k: "created_by", label: "Made by", link: "role" }, { k: "change_time", label: "Changed", kind: "day" }, { k: "reasons", label: "What is wrong" }] },
      { id: "sf_cost_resource_monitor_coverage", cols: [{ k: "monitor_name", label: "Monitor" }, { k: "monitor_level", label: "On" }, { k: "credit_quota", label: "Credits allowed" }, { k: "used_pct", label: "Used" }, { k: "notify_at", label: "Warns at %" }, { k: "suspend_at", label: "Stops at %" }, { k: "est_window_usd_list", label: "Spend" }] },
      { id: "sf_wh_starts_resumes", cols: [{ k: "resumes", label: "Starts" }, { k: "resumes_per_day", label: "A day" }, { k: "auto_resumes", label: "By a query" }, { k: "manual_resumes", label: "By hand" }, { k: "provisioning_wait_s", label: "Queries waited" }, { k: "last_resume_time", label: "Last start" }] },
    ] },
    { key: "failures", label: "Failures", blocks: [
      { id: "query_failed_queries_daily", noun: ["day", "days"], sort: "day", cols: [{ k: "day", label: "Day" }, { k: "failed_count", label: "Failed" }, { k: "canceled_count", label: "Cancelled" }, { k: "query_count", label: "Queries" }, { k: "failure_rate", label: "Share" }] },
      { id: "cost_failed_statement_waste", cols: [{ k: "failed_statements", label: "Failed" }, { k: "canceled_statements", label: "Cancelled" }, { k: "failed_cost_share_pct", label: "Of its query spend" }, { k: "est_wasted_usd_list", label: "Paid for failed runs" }, { k: "waste_reason", label: "Why" }] },
      { id: "sf_query_failed_by_error", noun: ["error", "errors"], sort: "failures", cols: [{ k: "error_pattern", label: "Error", width: "minmax(220px, 2fr)" }, { k: "failures", label: "Failures" }, { k: "main_user_name", label: "Who", link: "user" }, { k: "last_seen", label: "Last seen" }] },
    ] },
  ],
};

// ─────────── A query pattern, by its hash
const shape: Thing = {
  word: "Query pattern",
  match: (id) => ["query_parameterized_hash", "group_id", "query_hash", "shape_hash"].map((c) => `${c}:${id}`),
  name: (id, p) => shapeNameOf(id, null, p.filters.window).name,
  reads: ["sf_query_shape_names", "sf_query_shape_daily", "query_top_by_cost", "sf_query_shape_objects", "sf_perf_query_shape_regression"],
  headline: (c) => {
    const rows = c.src.sf_query_shape_names.rows || [], spend = sumOf(rows, (r) => usd(r, "est_usd_list")), runs = sumOf(rows, (r) => num(r.runs)), r0 = rows[0] || null;
    const reg = first(c.src.sf_perf_query_shape_regression), slow = reg && (reg.status === "CRITICAL" || reg.status === "WARN");
    const one = r0 && rows.every((r) => String(r.first_seen).slice(0, 10) === String(r.last_seen).slice(0, 10)) && rows.length === 1;
    return say(B(shapeNameOf(c.id, r0, c.p.filters.window).name), ...(spend != null ? [" cost ", B(cash(spend)), runs ? ` in ${fmtInt(runs)} runs` : ""] : [": its spend is not recorded"]), ...(slow ? ["; a typical run went from ", secs(num(reg!.base_p50_s) ?? 0), " to ", B(secs(num(reg!.recent_p50_s) ?? 0))] : one ? [", all on ", B(fmtDayShort(String(r0!.first_seen).slice(0, 10)))] : []), ".");
  },
  facts: (c) => {
    const r = first(c.src.sf_query_shape_names), t = first(c.src.query_top_by_cost), o = first(c.src.sf_query_shape_objects);
    return <>
      <Fact k="Who sends it" v={r && r.user_name ? String(r.user_name) : money(null, "not recorded")} n={r ? `${(num(r.users) ?? 0) > 1 ? `and ${fmtInt(num(r.users)! - 1)} more; ` : ""}on warehouse ${r.warehouse_name || "not recorded"}` : undefined} />
      <Fact k="Each run" v={t && num(t.avg_exec_ms) != null ? secs(num(t.avg_exec_ms)! / 1000) : money(null, "not in the costliest patterns")} n={t ? `longest ${secs((num(t.max_exec_ms) ?? 0) / 1000)}, reads ${gb((num(t.read_bytes) ?? 0) / Math.max(1, num(t.runs) ?? 1) / 1024 ** 3)}` : undefined} />
      <Fact k="Writes and reads" v={o && o.main_written_object ? String(o.main_written_object).split(".").pop() : "nothing recorded"} n={o && o.main_read_object ? `reads ${String(o.main_read_object).split(".").pop()}` : "tables not mapped"} />
    </>;
  },
  picture: (c) => {
    const s = c.src.sf_query_shape_daily;
    if (!s.rows) return { title: "Spend a day", body: <Gone title="Not shown" why={s.why} /> };
    if (!s.rows.length) return { title: "Spend a day is kept for the costliest patterns only", body: null };
    const days = daysOf(c, s, "usage_date", (r) => usd(r, "est_usd_list")), top = days.reduce((a, d) => ((d.value ?? 0) > (a.value ?? 0) ? d : a), days[0]), ran = days.filter((d) => (d.value ?? 0) > 0).length;
    return { title: ran === 1 ? `It ran on one day only: ${fmtDayShort(top.day)}` : `It ran on ${n1(ran, "day")}; the costliest is ${fmtDayShort(top.day)}, ${cash(top.value ?? 0)}`, body: <DayBars days={days} fmt={cash} unit="spend of queries" partial={datesOf(c.p.meta, c.p.filters.window).partialDay} label="Spend a day" /> };
  },
  back: { tab: "compute-queries", label: "Queries" },
  tabs: [
    { key: "time", label: "Run time", blocks: [
      { id: "query_top_by_cost", noun: ["warehouse", "warehouses"], cols: [{ k: "warehouse_id", label: "Warehouse", link: "warehouse" }, { k: "top_user", label: "Who", link: "user" }, { k: "runs", label: "Runs" }, { k: "avg_exec_ms", label: "Each run" }, { k: "max_exec_ms", label: "Longest" }, { k: "total_exec_ms", label: "Run time" }, { k: "read_bytes", label: "Read" }, { k: "spilled_bytes", label: "Spilled" }, { k: "est_cost_usd_list", label: "Spend" }, ...TIME_COLS] },
      { id: "sf_perf_query_shape_regression", cols: [{ k: "base_p50_s", label: "Typical run, before" }, { k: "recent_p50_s", label: "Now" }, { k: "growth_pct", label: "Change" }, { k: "likely_cause", label: "Likely cause" }, { k: "base_gb_per_run", label: "Read, before" }, { k: "recent_gb_per_run", label: "Read now" }] },
      { id: "sf_query_compilation_heavy", cols: [{ k: "runs", label: "Runs" }, { k: "avg_compile_s", label: "Compile each" }, { k: "compile_pct", label: "Of its time" }, { k: "compile_hours", label: "Compile" }] },
      { id: "sf_query_remote_spill", cols: [{ k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "remote_spill_gb", label: "To slow disk" }, { k: "local_spill_gb", label: "To local disk" }, { k: "spilling_runs", label: "Runs" }] },
    ] },
    { key: "days", label: "Every day", blocks: [{ id: "sf_query_shape_daily", noun: ["day", "days"], sort: "usage_date", n: 31, cols: [{ k: "usage_date", label: "Day" }, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "runs", label: "Runs" }, { k: "est_usd_list", label: "Spend" }] }] },
    { key: "who", label: "What it reads", blocks: [
      { id: "sf_query_io_by_shape", noun: ["warehouse", "warehouses"], title: () => "Read, written and returned", cols: [{ k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "runs", label: "Runs" }, { k: "gb_read", label: "Read" }, { k: "gb_written", label: "Written" }, { k: "gb_result", label: "Result" }, { k: "rows_out", label: "Rows out" }, { k: "rows_inserted", label: "Inserted" }, { k: "rows_updated", label: "Changed" }, { k: "rows_deleted", label: "Deleted" }, { k: "gb_read_per_1k_rows", label: "GB read per 1,000 rows", kind: "int" }] },
      { id: "sf_query_shape_objects", cols: [{ k: "main_written_object", label: "Writes", link: "table" }, { k: "main_read_object", label: "Reads", link: "table" }, { k: "objects_written", label: "Objects written" }, { k: "objects_read", label: "Objects read" }] },
      { id: "sf_use_top_query_shapes", noun: ["table or user", "tables and users"], sort: "total_elapsed_s", cols: [{ k: "table_fqn", label: "Table", link: "table" }, { k: "user_name", label: "Who", link: "user" }, { k: "runs", label: "Runs" }, { k: "total_elapsed_s", label: "Run time" }, { k: "scan_pct", label: "Scanned" }, { k: "gb_scanned", label: "Read" }, ...TIME_COLS] },
      { id: "sf_query_full_scans", noun: ["table", "tables"], cols: [{ k: "table_fqn", label: "Table", link: "table" }, { k: "runs", label: "Runs" }, { k: "avg_scan_pct", label: "Of the table read" }, { k: "exec_hours", label: "Run time" }, { k: "est_usd_list", label: "Spend" }] },
    ] },
    { key: "sib", label: "Runs again", blocks: [
      { id: "sf_query_repeated_expensive", cols: [{ k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "runs", label: "Runs" }, { k: "runs_per_day", label: "A day" }, { k: "avg_exec_s", label: "Each run" }, { k: "cache_scan_pct", label: "From cache" }, { k: "est_usd_list", label: "Spend" }, ...TIME_COLS] },
      { id: "sf_query_result_cache_misses", cols: [{ k: "repeats", label: "Same text again" }, { k: "missed_runs", label: "Missed the cache" }, { k: "miss_pct", label: "Share" }, { k: "est_usd_list", label: "Spend" }] },
      { id: "sf_query_long_running", cols: [{ k: "long_runs", label: "Long runs" }, { k: "max_hours", label: "Longest" }, { k: "timed_out_runs", label: "Timed out" }, { k: "failed_runs", label: "Failed" }, ...TIME_COLS] },
    ] },
  ],
};

export const THINGS: Record<string, Thing> = { warehouse, shape, task, table, object, database, user, role };
