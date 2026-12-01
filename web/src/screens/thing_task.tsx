// web/src/screens/thing_task.tsx -- the story of one task, by its full name: does it run, since when it fails and why, what it costs, what depends on it.
import { fmtDayShort, fmtInt, fmtSchedule } from "../format";
import { Gone, Fact, money } from "./cost_kit";
import { windowDayList } from "./totals";
import { B, cash, n1, say, secs, shortName, sumOf, usd } from "./topic_kit";
import type { Col } from "./topic_kit";
import { num } from "./today_data";
import type { Thing } from "./thing_page";
import type { Row } from "../types";

const TASK: Col = { k: "task_full_name", label: "Task", link: "task", width: "minmax(180px, 2fr)" };
const STATE: Record<string, [string, string]> = { failed: ["var(--crit)", "failed"], cancelled: ["var(--warn-mark)", "cancelled"], slow: ["var(--accent)", "slow"], skipped: ["var(--d3)", "skipped"], ok: ["var(--d1)", "ran"] };

/** One square a day: the worst that happened on it; a day with no run is empty. */
export function RunStrip({ rows, days }: { rows: Row[]; days: string[] }) {
  const at = new Map(rows.map((r) => [String(r.run_date).slice(0, 10), r])), seen = [...new Set(rows.map((r) => String(r.day_state)))].filter((s) => STATE[s]);
  return (
    <div>
      <div className="k-key k-mb">{seen.map((s) => <span key={s}><i style={{ background: STATE[s][0] }} />{STATE[s][1]}</span>)}<span>empty: no run recorded</span></div>
      <div className="k-tk-days" role="img" aria-label="Runs by day">{days.map((d) => { const r = at.get(d), s = r ? STATE[String(r.day_state)] : null; return <i key={d} style={{ background: s ? s[0] : undefined }} title={r ? `${fmtDayShort(d)}: ${fmtInt(num(r.runs) ?? 0)} runs, ${fmtInt(num(r.failed_runs) ?? 0)} failed${r.longest_run_s != null ? `, longest ${secs(num(r.longest_run_s)!)}` : ""}` : `${fmtDayShort(d)}: no run recorded`} />; })}</div>
      <div className="k-days-ax k-xs k-mut"><span>{days.length ? fmtDayShort(days[0]) : ""}</span><span>{days.length ? fmtDayShort(days[days.length - 1]) : ""}</span></div>
    </div>
  );
}

export const task: Thing = {
  word: "Task",
  match: (id) => [`task_full_name:${id}`],
  name: (id) => shortName(id),
  reads: ["sf_task_failures", "sf_task_runs_daily", "sf_task_cost", "sf_task_silent_failures", "sf_task_suspended_or_stale"],
  headline: (c) => {
    const f = (c.src.sf_task_failures.rows || [])[0], st = (c.src.sf_task_suspended_or_stale.rows || [])[0], sl = (c.src.sf_task_silent_failures.rows || [])[0], cost = (c.src.sf_task_cost.rows || [])[0], name = shortName(c.id);
    const row = f ? num(f.consecutive_failures) ?? 0 : 0, since = f && f.last_success_time ? fmtDayShort(String(f.last_success_time).slice(0, 10)) : null, failed = f ? num(f.failed_runs) ?? 0 : 0;
    const silent = sl && sl.finding === "silent_failures" ? ["; ", B("nobody is alerted")] : [];
    if (st && st.state === "suspended") return say("Task ", B(name), " is ", B("switched off"), st.last_suspended_on ? ` since ${fmtDayShort(String(st.last_suspended_on).slice(0, 10))}` : "", ...silent, ".");
    if (row > 0) return say("Task ", B(name), " failed its last ", B(n1(row, "run")), since ? `; last good run ${since}` : "; no good run in the period", ...silent, ".");
    if (failed > 0) return say("Task ", B(name), " failed ", B(n1(failed, "run")), f && num(f.runs) ? ` of ${fmtInt(num(f.runs)!)}` : "", ...silent, ".");
    const u = cost ? usd(cost, "est_task_usd_list") : null;
    return say("Task ", B(name), f ? " ran without a failure" : ": its runs are not recorded", ...(u != null ? [" and cost ", B(cash(u))] : []), ".");
  },
  facts: (c) => {
    const st = (c.src.sf_task_suspended_or_stale.rows || [])[0], cost = (c.src.sf_task_cost.rows || [])[0], f = (c.src.sf_task_failures.rows || [])[0];
    const now = cost ? usd(cost, "est_task_usd_list") : null, d = cost ? usd(cost, "est_change_usd_list") : null;
    return <>
      <Fact k="What it is" v={st ? (st.schedule ? fmtSchedule(st.schedule) : "runs after another task") : money(null, "not visible to this role")} n={st ? `${st.state}, on ${st.compute || "not recorded"}, owner ${st.owner || "not recorded"}` : undefined} />
      <Fact k="Runs" v={f ? fmtInt(num(f.runs) ?? 0) : money(null, c.src.sf_task_failures.why || "no run recorded")} n={f ? `${fmtInt(num(f.failed_runs) ?? 0)} failed, ${fmtInt(num(f.skipped_runs) ?? 0)} skipped` : undefined} />
      <Fact k="Spend" v={now != null ? cash(now) : money(null, c.src.sf_task_cost.why || "none attributed")} n={d != null ? `${d >= 0 ? "+" : "−"}${cash(Math.abs(d))} on the period before` : undefined} />
    </>;
  },
  picture: (c) => {
    const s = c.src.sf_task_runs_daily, f = sumOf(s.rows, (r) => num(r.failed_runs)), bad = (s.rows || []).filter((r) => r.day_state === "failed").length;
    if (!s.rows) return { title: "Runs by day", body: <Gone title="Not shown" why={s.why} /> };
    if (!s.rows.length) return { title: "No run is recorded in this period", body: null };
    return { title: bad ? `It failed on ${n1(bad, "day")}, ${fmtInt(f ?? 0)} runs in all` : "No day with a failure", body: <RunStrip rows={s.rows} days={windowDayList(c.p.meta, c.p.filters.window, s.rows.map((r) => String(r.run_date).slice(0, 10)))} /> };
  },
  back: { tab: "pipe-tasks", label: "Tasks" },
  tabs: [
    { key: "runs", label: "Every run", blocks: [
      { id: "sf_task_runs_daily", noun: ["day", "days"], sort: "run_date", n: 31, cols: [{ k: "run_date", label: "Day" }, { k: "day_state", label: "Worst" }, { k: "runs", label: "Runs" }, { k: "failed_runs", label: "Failed" }, { k: "skipped_runs", label: "Skipped" }, { k: "slow_runs", label: "Slow" }, { k: "median_run_s", label: "Typical" }, { k: "longest_run_s", label: "Longest" }, { k: "last_error_code", label: "Error", kind: "text" }] },
      { id: "sf_task_run_times", cols: [{ k: "runs", label: "Runs" }, { k: "failed_runs", label: "Failed" }, { k: "runs_with_retry", label: "Tried again" }, { k: "avg_run_s", label: "Average" }, { k: "p95_run_s", label: "Slow (p95)" }, { k: "max_run_s", label: "Longest" }, { k: "failed_run_s", label: "In failed runs" }] },
      { id: "sf_task_start_delay", cols: [{ k: "late_runs", label: "Late runs" }, { k: "late_pct", label: "Share" }, { k: "p50_delay_s", label: "Typical wait" }, { k: "p90_delay_s", label: "Long wait (p90)" }, { k: "main_cause", label: "Main cause" }] },
    ] },
    { key: "fail", label: "Why it fails", blocks: [
      { id: "sf_task_failures", noun: ["task", "tasks"], keep: (r) => Number(r.failed_runs) > 0, cols: [{ k: "top_error_code", label: "Commonest error", kind: "text" }, { k: "top_error_runs", label: "Its failed runs" }, { k: "error_split", label: "Every code", kind: "text" }, { k: "last_error_code", label: "Latest error", kind: "text" }, { k: "last_failure_time", label: "Last failed" }] },
      { id: "sf_task_failures", cols: [{ k: "failed_runs", label: "Failed" }, { k: "runs", label: "Runs" }, { k: "consecutive_failures", label: "In a row" }, { k: "last_error_code", label: "Error", kind: "text" }, { k: "last_success_time", label: "Last good" }, { k: "last_failure_time", label: "Last failure" }, { k: "failure_reason", label: "What happened", width: "minmax(220px, 2fr)" }] },
      { id: "sf_task_failure_attributes", noun: ["shared trait", "shared traits"], keep: (r) => (num(r.failed_runs) ?? 0) >= 3 && (num(r.pct_of_failed) ?? 0) - (num(r.pct_of_runs) ?? 0) >= 20, empty: "No trait sets the failed runs apart from the others.", sort: "pct_of_failed", cols: [{ k: "attribute", label: "What failed runs share" }, { k: "attr_value", label: "Value" }, { k: "failed_runs", label: "Failed runs" }, { k: "pct_of_failed", label: "Of failed", kind: "pct" }, { k: "pct_of_runs", label: "Of all runs", kind: "pct" }] },
      { id: "sf_task_silent_failures", cols: [{ k: "failed_runs_in_graph", label: "Failed runs in its tree" }, { k: "has_error_integration", label: "Sends alerts" }, { k: "has_finalizer", label: "Has a finalizer" }, { k: "last_suspended_reason", label: "Switched off because" }, { k: "reasons", label: "To know", width: "minmax(220px, 2fr)" }] },
    ] },
    { key: "dep", label: "What depends on it", blocks: [
      { id: "sf_task_tables", noun: ["table", "tables"], sort: "readers", cols: [{ k: "link_kind", label: "It" }, { k: "table_fqn", label: "Table", link: "table", width: "minmax(200px, 2fr)" }, { k: "runs", label: "Runs" }, { k: "last_at", label: "Last" }, { k: "readers", label: "Users who read it" }, { k: "people_readers", label: "People" }, { k: "read_queries", label: "Reads" }] },
      { id: "sf_task_suspended_or_stale", cols: [{ k: "predecessors", label: "Runs after" }, { k: "is_root", label: "Root" }, { k: "schedule", label: "Schedule" }, { k: "state", label: "State" }, { k: "recent_runs", label: "Recent runs" }, { k: "stale_reason", label: "To know" }] },
      { id: "sf_task_graph_health", cols: [{ k: "root_task_full_name", label: "Root task", link: "task" }, { k: "failed_runs", label: "Tree failed" }, { k: "runs", label: "Tree ran" }, { k: "last_first_error_task_name", label: "Fails first in" }, { k: "p50_duration_minutes", label: "Typical" }, { k: "graph_reason", label: "To know" }] },
      { id: "sf_query_shape_names", noun: ["pattern", "patterns"], sort: "est_usd_list", cols: [{ k: "query_parameterized_hash", label: "Query pattern it runs", link: "query", width: "minmax(220px, 2fr)" }, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "runs", label: "Runs" }, { k: "est_usd_list", label: "Spend" }] },
    ] },
    { key: "cost", label: "Cost & speed", blocks: [
      { id: "sf_task_cost", cols: [{ k: "compute_kind", label: "Runs on" }, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "runs", label: "Runs" }, { k: "est_task_usd_list", label: "Spend" }, { k: "est_prev_usd_list", label: "Before" }, { k: "est_change_usd_list", label: "Change" }, { k: "est_usd_per_run", label: "Per run" }] },
      { id: "sf_task_duration_regression", cols: [TASK, { k: "prev_p50_duration_seconds", label: "Typical run, before" }, { k: "p50_duration_seconds", label: "Now" }, { k: "p50_growth_pct", label: "Change" }, { k: "definition_changed_recently", label: "Changed recently" }, { k: "regression_reason", label: "To know" }] },
      { id: "sf_task_noop_runs", cols: [{ k: "noop_runs", label: "Runs that changed nothing" }, { k: "changed_runs", label: "Changed rows" }, { k: "noop_pct", label: "Share" }, { k: "est_wasted_usd_list", label: "Paid for nothing" }, { k: "waste_reason", label: "Why" }] },
      { id: "sf_task_warehouse_vs_serverless", cols: [{ k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "runs_per_day", label: "Runs a day" }, { k: "p50_duration_seconds", label: "Typical run" }, { k: "warehouse_idle_pct", label: "Warehouse idle" }, { k: "est_idle_context_usd_list", label: "Idle around it" }] },
    ] },
  ],
};
