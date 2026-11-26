// web/src/screens/pipe-broken.screen.tsx -- Pipelines > Broken now: what fails, since when, which table it fills and how many users read that table.
// The counts are Today's own (today_hooks.ts). A table behind a task is known only when the export names what the task's query writes.
import { fmtDayShort, fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { Spark } from "../components/pics";
import { DrawerBus } from "../components/drawer";
import { LoadingRows, ObjectLink } from "../components/kit";
import type { Action } from "../components/kit";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { datesOf, useAgg, useSrc, windowDayList } from "./totals";
import { B, GoPart, MainTab, SubTab, checksPart, idsOf, n1, say, shortName, sumOf, tab } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { brokenActions, dateAction, pickFive } from "./today_actions";
import { useToday } from "./today_hooks";
import { num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "pipe-broken";
const TASK: Col = { k: "task_full_name", label: "Task", link: "task", width: "minmax(180px, 2fr)" };
const PIPE: Col = { k: "pipe_full_name", label: "Pipe", link: "object", width: "minmax(160px, 1.6fr)" };
const TABLE: Col = { k: "table_full_name", label: "Table", link: "table" };
const most = (rows: Row[], k: string) => [...rows].sort((a, b) => (num(b[k]) ?? 0) - (num(a[k]) ?? 0))[0];

const TASKS: Block[] = [
  { id: "sf_task_failures", noun: ["task", "tasks"], sort: "failed_runs", cols: [TASK, { k: "failed_runs", label: "Failed runs" }, { k: "runs", label: "Runs" }, { k: "failure_rate_pct", label: "Share" }, { k: "consecutive_failures", label: "In a row" }, { k: "last_error_code", label: "Error", kind: "text" }, { k: "last_success_time", label: "Last good" }, { k: "failure_reason", label: "What happened", width: "minmax(200px, 2fr)" }],
    title: (rows) => { const t = sumOf(rows, (r) => num(r.failed_runs)), w = most(rows, "failed_runs"); return t ? `${fmtInt(t)} task runs failed; ${fmtInt(num(w.failed_runs) ?? 0)} of them ${w.task_name}` : "No task run failed"; } },
  { id: "sf_task_graph_health", noun: ["task tree", "task trees"], sort: "failed_runs", keyCol: "root_task_full_name", cols: [{ k: "root_task_full_name", label: "Root task", link: "task", width: "minmax(180px, 2fr)" }, { k: "failed_runs", label: "Failed runs" }, { k: "runs", label: "Runs" }, { k: "consecutive_failures", label: "In a row" }, { k: "last_first_error_task_name", label: "Fails first in" }, { k: "last_first_error_code", label: "Error", kind: "text" }, { k: "last_failure_time", label: "Last failure" }, { k: "graph_reason", label: "To know" }] },
];
const STREAMS: Block[] = [
  { id: "sf_stream_stale", noun: ["stream", "streams"], sort: undefined, cols: [{ k: "stream_fqn", label: "Stream", link: "object", width: "minmax(160px, 1.6fr)" }, { k: "source_fqn", label: "Of table", link: "table" }, { k: "is_stale", label: "Lost" }, { k: "stale_after", label: "Kept until" }, { k: "days_to_stale", label: "Days left" }, { k: "last_read_at", label: "Last read" }, { k: "reasons", label: "To know", width: "minmax(160px, 1.6fr)" }] },
  { id: "sf_stream_consumers", noun: ["stream", "streams"], cols: [{ k: "stream_fqn", label: "Stream", link: "object" }, { k: "consumer_tasks", label: "Read by tasks" }, { k: "started_consumers", label: "Running" }, { k: "suspended_consumers", label: "Switched off" }, { k: "failed_runs", label: "Failed runs" }, { k: "last_success_time", label: "Last good" }, { k: "reasons", label: "To know" }] },
];
const ERRORS: Block[] = [
  { id: "sf_task_run_errors", noun: ["task and error", "tasks and errors"], sort: "error_runs", n: 20, cols: [TASK, { k: "error_code", label: "Error", kind: "text" }, { k: "error_runs", label: "Failed runs" }, { k: "share_of_failures_pct", label: "Of its failures" }, { k: "days_seen", label: "On days" }, { k: "first_seen", label: "First" }, { k: "last_seen", label: "Last" }, { k: "still_failing", label: "Still failing" }],
    title: (rows) => { const t = sumOf(rows, (r) => num(r.error_runs)), w = most(rows, "error_runs"); return t ? `Error ${w.error_code} of ${w.task_name} is ${fmtInt(num(w.error_runs) ?? 0)} of the ${fmtInt(t)} failed runs` : null; } },
  { id: "sf_task_failure_attributes", noun: ["shared trait", "shared traits"], keep: (r) => (num(r.failed_runs) ?? 0) >= 3 && (num(r.pct_of_failed) ?? 0) - (num(r.pct_of_runs) ?? 0) >= 20, empty: "No trait sets the failed runs apart from the others.", sort: "pct_of_failed", keyCol: "task_full_name", cols: [TASK, { k: "attribute", label: "What they share" }, { k: "attr_value", label: "Value" }, { k: "failed_runs", label: "Failed runs" }, { k: "pct_of_failed", label: "Of failed", kind: "pct" }, { k: "pct_of_runs", label: "Of all runs", kind: "pct" }] },
  { id: "sf_query_failed_by_error", noun: ["error", "errors"], sort: "failures", keyCol: "error_pattern", cols: [{ k: "error_pattern", label: "Error", width: "minmax(220px, 2fr)" }, { k: "error_code", label: "Code", kind: "text" }, { k: "failures", label: "Failures" }, { k: "days_seen", label: "On days" }, { k: "main_user_name", label: "Who", link: "user" }, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "last_seen", label: "Last seen" }] },
  { id: "sf_load_copy_errors", noun: ["load", "loads"], sort: "error_rows", keyCol: "table_full_name", cols: [PIPE, TABLE, { k: "last_error_message", label: "Error", width: "minmax(220px, 2fr)" }, { k: "last_error_column", label: "Column" }, { k: "failed_files", label: "Files failed" }, { k: "partial_files", label: "In part" }, { k: "error_rows", label: "Rows missing" }, { k: "last_error_time", label: "Last seen" }] },
];
const ALERT: Block[] = [
  { id: "sf_task_silent_failures", noun: ["task", "tasks"], sort: "failed_runs_in_graph", cols: [TASK, { k: "failed_runs_in_graph", label: "Failed runs" }, { k: "has_error_integration", label: "Sends alerts" }, { k: "has_finalizer", label: "Has a finalizer" }, { k: "state", label: "State" }, { k: "task_owner", label: "Owner", link: "role" }, { k: "finding", label: "Finding" }, { k: "reasons", label: "To know", width: "minmax(160px, 1.6fr)" }],
    title: (rows) => { const f = rows.filter((r) => r.finding === "silent_failures"), n = sumOf(f, (r) => num(r.failed_runs_in_graph)); return f.length ? `${fmtInt(n ?? 0)} failed runs told nobody, under ${n1(f.length, "root task")}` : "Every failed run told somebody"; } },
  { id: "sf_pipe_invalid_or_unnotified", noun: ["pipe", "pipes"], sort: "failed_files", cols: [PIPE, { k: "finding", label: "Finding" }, { k: "failed_files", label: "Files failed" }, { k: "partial_files", label: "In part" }, { k: "error_integration", label: "Sends alerts to" }, { k: "invalid_reason", label: "Why it is invalid" }, { k: "last_failed_time", label: "Last failure" }] },
  { id: "sf_task_alerts", noun: ["alert", "alerts"], sort: "failed_runs", cols: [{ k: "alert_full_name", label: "Alert", link: "object" }, { k: "evaluations", label: "Looked" }, { k: "triggered", label: "Fired" }, { k: "failed_runs", label: "Failed" }, { k: "last_state", label: "Last state" }, { k: "last_run_time", label: "Last run" }, { k: "est_alert_usd_list", label: "Spend" }, { k: "alert_reason", label: "To know" }] },
  { id: "sf_task_alerts_silenced", noun: ["alert", "alerts"], cols: [{ k: "alert_full_name", label: "Alert", link: "object" }, { k: "state", label: "State" }, { k: "alert_schedule", label: "Schedule" }, { k: "last_evaluation", label: "Last look" }, { k: "finding", label: "Finding" }, { k: "reasons", label: "To know" }] },
];
const LATE: Block[] = [
  { id: "sf_task_suspended_or_stale", noun: ["task", "tasks"], sort: "days_suspended", keep: (r) => r.finding !== "ok", cols: [TASK, { k: "finding", label: "What happened" }, { k: "state", label: "State" }, { k: "last_suspended_on", label: "Off since" }, { k: "days_suspended", label: "Days off" }, { k: "last_run_time", label: "Last run" }, { k: "last_state", label: "It ended" }, { k: "stale_reason", label: "To know", width: "minmax(160px, 1.6fr)" }],
    title: (rows) => `${n1(rows.length, "task")} ${rows.length === 1 ? "does" : "do"} not run` },
  { id: "sf_pipe_inactive", noun: ["pipe", "pipes"], sort: "days_since_load", cols: [PIPE, { k: "target_table", label: "Into", link: "table" }, { k: "last_load_time", label: "Last load" }, { k: "days_since_load", label: "Days since" }, { k: "last_copy_status", label: "Last copy" }, { k: "last_copy_error", label: "Error" }, { k: "inactive_reason", label: "To know" }] },
  { id: "sf_dt_refresh_failures_and_lag", noun: ["dynamic table", "dynamic tables"], sort: "lag_breach_pct", cols: [{ k: "dt_full_name", label: "Dynamic table", link: "table" }, { k: "failed_refreshes", label: "Failed" }, { k: "upstream_failed_refreshes", label: "Failed before it" }, { k: "target_lag_seconds", label: "May be late by" }, { k: "p90_observed_lag_seconds", label: "Was late by (p90)" }, { k: "lag_breach_pct", label: "Too late" }, { k: "last_refresh_time", label: "Last refresh" }, { k: "dt_reason", label: "To know" }] },
  { id: "sf_dt_suspended_still_read", noun: ["dynamic table", "dynamic tables"], sort: "read_queries", cols: [{ k: "dt_full_name", label: "Dynamic table", link: "table" }, { k: "scheduling_state", label: "State" }, { k: "suspended_since", label: "Frozen since", kind: "day" }, { k: "read_queries", label: "Reads since" }, { k: "reasons", label: "To know" }] },
];
const MORE: Block[] = [
  { id: "query_failed_queries_daily", noun: ["row", "rows"], sort: "query_count", keyCol: "warehouse_id", cols: [{ k: "day", label: "Day" }, { k: "warehouse_id", label: "Warehouse", link: "warehouse" }, { k: "executed_by", label: "Who", link: "user" }, { k: "statement_type", label: "Statement" }, { k: "execution_status", label: "Ended" }, { k: "query_count", label: "Failed or cancelled" }, { k: "execution_duration_ms_sum", label: "Run time" }] },
  { id: "cost_failed_statement_waste", noun: ["warehouse", "warehouses"], sort: "est_wasted_usd_list", cols: [{ k: "warehouse_id", label: "Warehouse", link: "warehouse" }, { k: "failed_statements", label: "Failed" }, { k: "canceled_statements", label: "Cancelled" }, { k: "failed_cost_share_pct", label: "Of its query spend" }, { k: "est_wasted_usd_list", label: "Paid for failed runs" }] },
  { id: "sf_perf_query_retries", noun: ["warehouse", "warehouses"], sort: "retry_hours", cols: [{ k: "warehouse", label: "Warehouse" }, { k: "retry_queries", label: "Run again by Snowflake" }, { k: "memory_retry_queries", label: "For memory" }, { k: "retry_hours", label: "Time" }, { k: "retry_pct", label: "Share" }, { k: "est_wasted_usd_list", label: "Paid twice" }] },
];
const IDS = idsOf(TASKS, STREAMS, ERRORS, ALERT, LATE, MORE);

interface Hit { table: string | null; readers: number | null; reads: number | null }
/** The table behind a broken thing, and how many users read it: a pipe's own table; a task's, when the export names what its query writes. */
function useHits(p: ScreenProps): { of: (kind: string, id: string | null, row: Row) => Hit; loading: boolean; why: string | null } {
  const f = p.filters, by = p.findingsById;
  const names = useSrc("sf_query_shape_names", f, by), objs = useSrc("sf_query_shape_objects", f, by), act = useSrc("sf_use_table_activity", f, by);
  const written = new Map((objs.rows || []).filter((r) => r.main_written_object).map((r) => [String(r.query_parameterized_hash), String(r.main_written_object)]));
  const byTask = new Map<string, string>();
  (names.rows || []).forEach((r) => { const t = r.task_full_name && written.get(String(r.query_parameterized_hash)); if (t && !byTask.has(String(r.task_full_name))) byTask.set(String(r.task_full_name), t); });
  // What a task really wrote, the most read table first; the query names stand in for an export without that check.
  const tt = useSrc("sf_task_tables", f, by), wrote = new Map<string, Row>();
  (tt.rows || []).filter((r) => r.link_kind === "writes").forEach((r) => { const k = String(r.task_full_name), c = wrote.get(k); if (!c || (num(r.readers) ?? 0) > (num(c.readers) ?? 0)) wrote.set(k, r); });
  const at = new Map((act.rows || []).filter((r) => r.table_fqn).map((r) => [String(r.table_fqn), r]));
  return { loading: names.loading || objs.loading || act.loading || tt.loading, why: act.why, of: (kind, id, row) => {
    const w = kind === "task" && id ? wrote.get(id) : undefined;
    if (w) return { table: String(w.table_fqn), readers: num(w.readers), reads: num(w.read_queries) };
    const table = kind === "task" ? (id && byTask.get(id)) || null : kind === "stream" ? (row.source_fqn ? String(row.source_fqn) : null) : row.table_full_name ? String(row.table_full_name) : null;
    const a = table ? at.get(table) : undefined;
    return { table, readers: a ? num(a.readers) : null, reads: a ? num(a.read_queries) : null };
  } };
}
interface Line { key: string; kind: string; name: string; id: string | null; crit: boolean; what: string; check: string; col: string; val: string; row: Row }
function useLines(p: ScreenProps) {
  const t = useToday(p), lost = t.stream.filter((x) => x.lost);
  const lines: Line[] = [
    ...t.taskList.filter((x) => x.crit).map((x): Line => ({ key: x.key, kind: "task", name: x.name, id: x.id, crit: true, what: x.detail, check: x.check, col: x.col, val: x.val, row: x.row })),
    ...t.pipeList.filter((x) => x.crit).map((x): Line => ({ key: x.key, kind: x.kind, name: x.name, id: x.id, crit: true, what: x.detail, check: x.check, col: x.col, val: x.val, row: x.row })),
    ...lost.map((x): Line => ({ key: x.key, kind: "stream", name: x.name, id: x.id, crit: true, what: `not read in time${x.when ? `, lost ${fmtDayShort(x.when)}` : ""}`, check: x.check, col: x.col || "", val: x.val || "", row: x.row || {} })),
    ...t.taskList.filter((x) => !x.crit).map((x): Line => ({ key: x.key, kind: "task", name: x.name, id: x.id, crit: false, what: x.detail, check: x.check, col: x.col, val: x.val, row: x.row })),
    ...t.pipeList.filter((x) => !x.crit).map((x): Line => ({ key: x.key, kind: x.kind, name: x.name, id: x.id, crit: false, what: x.detail, check: x.check, col: x.col, val: x.val, row: x.row })),
  ];
  return { t, lines, lost };
}
function LinesTable({ p, lines, n, failedDays }: { p: ScreenProps; lines: Line[]; n: number; failedDays: boolean }) {
  const hits = useHits(p), runs = useAgg("sf_task_runs_daily", p.filters, p.findingsById, ["task_full_name", "run_date"], "failed_runs");
  const at = new Map<string, Map<string, number>>();
  (runs.groups || []).forEach((g) => { const k = String(g.key[0]); if (!at.has(k)) at.set(k, new Map()); at.get(k)!.set(String(g.key[1]).slice(0, 10), Number(g.value) || 0); });
  const days = windowDayList(p.meta, p.filters.window, [...at.values()].flatMap((m) => [...m.keys()]));
  const listed = lines.slice(0, n), rd = listed.map((l) => hits.of(l.kind, l.id, l.row)), max = Math.max(1, ...rd.map((h) => h.readers ?? 0));
  return (
    <CxTable ariaLabel="Broken now" noun="things" minWidth={1040} cols={[{ label: "Broken", width: "minmax(220px, 1.4fr)" }, { label: "What happened", width: "minmax(240px, 2fr)" }, ...(failedDays ? [{ label: "Failed runs a day", width: "130px" }] : []), { label: "Fills table" }, { label: "Users who read it", width: "170px" }]}
      rows={listed.map((l, i) => {
        const m = l.kind === "task" && l.id ? at.get(l.id) : undefined, h = rd[i];
        return { key: l.key, status: l.crit ? "critical" : "warn", onOpen: () => DrawerBus.open({ id: l.check, col: l.col, val: l.val, label: l.name } as any), cells: [
          <span key="n">{`${l.kind === "load" ? "load into" : l.kind} `}<ObjectLink kind={l.kind === "task" ? "task" : l.kind === "load" ? "table" : l.kind} id={l.id} name={l.name} goTo={p.goTo} /></span>, l.what,
          ...(failedDays ? [m ? <Spark key="s" days={days.map((d) => ({ day: d, value: m.has(d) ? m.get(d)! : null }))} /> : <span key="s" className="k-mut">not recorded</span>] : []),
          h.table ? <ObjectLink key="t" kind="table" id={h.table} name={shortName(h.table)} goTo={p.goTo} /> : <span key="t" className="k-mut">not recorded</span>,
          h.readers == null ? <span key="r" className="k-mut">{hits.loading ? "…" : "not recorded"}</span> : <span key="r"><span className="k-tk-up" style={{ width: 90 }}><i style={{ width: `${(100 * h.readers) / max}%` }} /></span> <b className="k-num">{fmtInt(h.readers)}</b></span>] };
      })} />
  );
}

function Main(p: ScreenProps) {
  const { t, lines, lost } = useLines(p), c = t.counts, s = t.silentFig, next = t.stream.filter((x) => !x.lost && x.days != null).sort((a, b) => a.days! - b.days!)[0];
  const failed = t.tasks.rows && !t.tasks.cut ? sumOf(t.tasks.rows, (r) => num(r.failed_runs)) : null, d = datesOf(p.meta, p.filters.window);
  const say3 = [c.tasks ? n1(c.tasks, "task") : null, c.pipes ? n1(c.pipes, "pipe") : null, c.loads ? n1(c.loads, "load") : null].filter(Boolean) as string[];
  const cut = t.tasks.cut || t.copy.cut;
  const h = !t.tasks.rows && !t.copy.rows ? missing("What is broken", t.tasks.why || t.copy.why)
    : !say3.length && !lost.length ? say("Nothing is broken now", lines.length ? `: ${n1(lines.length, "thing")} fail in part` : "", ".")
      : say(...say3.flatMap((x, i) => [...(i ? [i === say3.length - 1 ? " and " : ", "] : []), B(x)]), ...(say3.length ? [cut ? " in the listed rows fail" : say3.length === 1 && /^1 /.test(say3[0]) ? " fails" : " fail"] : []), ...(lost.length ? [say3.length ? "; " : "", B(n1(lost.length, "stream")), " lost data"] : []), ".");
  const contract = t.ct, dates: Action[] = t.stream.filter((x) => !x.lost).sort((a, b) => (a.days ?? 99) - (b.days ?? 99)).slice(0, 1).map((x) => dateAction(x, contract, p.goTo)), gone = lost.slice(0, 1).map((x) => dateAction(x, contract, p.goTo));
  const broken = brokenActions(t, p.goTo);
  return (
    <MainTab p={p} topic={TOPIC} ids={[]} h={h} loading={t.loading} rule="the date, what is lost, then broken work, the worst first, then missing alerts."
      first={pickFive([dates, gone, broken.filter((a) => a.key !== "silent"), broken.filter((a) => a.key === "silent")])}
      facts={<>
        <Fact k="Stream that loses data next" v={next ? `${next.days!.toFixed(1)} d` : t.streams.rows ? "none" : money(null, t.streams.why)} n={next ? `${next.name}${next.when ? `, gone ${fmtDayShort(next.when)}` : ""}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "streams" })} />
        <Fact k={`Failed task runs, ${d.days} days`} v={failed != null ? fmtInt(failed) : money(null, t.tasks.why || "the list is cut")} onClick={() => p.goTo({ tab: TOPIC, subtab: "tasks" })} />
        <Fact k="Failed task runs, nobody told" v={s ? fmtInt(s.runs) : money(null, "not in this export")} n={s && s.worst ? `${fmtInt(num(s.worst.failed_runs_in_graph) ?? 0)} under ${shortName(s.worst.task_full_name)}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "alert" })} />
      </>}
      title={lines.length ? `${n1(lines.filter((l) => l.crit).length, "thing")} stopped or lost, ${fmtInt(lines.filter((l) => !l.crit).length)} more in part` : "Nothing fails"} go={<GoPart p={p} topic={TOPIC} part="queue">Every failure</GoPart>}
      picture={lines.length ? <LinesTable p={p} lines={lines} n={11} failedDays /> : !t.tasks.rows ? <Gone title="Failures are not shown" why={t.tasks.why} /> : <p className="k-sm k-mut k-none">The checks ran and flag nothing.</p>} />
  );
}
function Queue(p: ScreenProps) {
  const { t, lines } = useLines(p);
  return <SubTab p={p} title={t.loading ? "…" : `${n1(lines.length, "thing")} fail or lost data, the worst first`}><section className="k-sec">{t.loading ? <LoadingRows rows={6} /> : <LinesTable p={p} lines={lines} n={200} failedDays />}</section></SubTab>;
}
function Chain(p: ScreenProps) {
  const { t, lines } = useLines(p), hits = useHits(p), l = lines.map((x) => ({ x, h: hits.of(x.kind, x.id, x.row) })).filter((y) => y.h.table).sort((a, b) => (b.h.readers ?? -1) - (a.h.readers ?? -1)), known = l.filter((y) => (y.h.readers ?? 0) > 0);
  return (
    <SubTab p={p} title={t.loading || hits.loading ? "…" : `Users still read the table behind ${fmtInt(known.length)} of the ${fmtInt(lines.length)}`}>
      <section className="k-sec"><CxTable ariaLabel="Who is hit" noun="things" n={100} minWidth={900} cols={[{ label: "Broken" }, { label: "Fills table" }, { label: "Users who read it", num: true }, { label: "Reads", num: true }, { label: "What happened", width: "minmax(220px, 2fr)" }]}
        rows={l.map(({ x, h }) => ({ key: x.key, status: x.crit ? "critical" : "warn", onOpen: () => DrawerBus.open({ id: "sf_use_table_activity", col: "table_fqn", val: h.table! } as any), cells: [`${x.kind} ${x.name}`, <ObjectLink key="t" kind="table" id={h.table} name={shortName(h.table)} goTo={p.goTo} />, h.readers == null ? "–" : fmtInt(h.readers), h.reads == null ? "–" : fmtInt(h.reads), x.what] }))}
        empty="The export names no table behind what is broken." foot={lines.length > l.length ? `${fmtInt(lines.length - l.length)} more: the export does not name the table behind them.` : undefined} /></section>
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "chain", label: "Who is hit", View: Chain }, { key: "queue", label: "Every failure", View: Queue }, tab("tasks", "Tasks", TASKS), tab("streams", "Streams", STREAMS), tab("errors", "Why they fail", ERRORS), tab("alert", "No alert", ALERT), tab("late", "Late or frozen", LATE), tab("more", "Also failing", MORE), checksPart(TOPIC, IDS)],
  replaces: { failures: "main", "tasks.failures": "tasks", "queries.failures": "errors" },
};
