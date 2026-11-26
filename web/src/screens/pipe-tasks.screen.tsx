// web/src/screens/pipe-tasks.screen.tsx -- Pipelines > Tasks: what tasks cost, which one raised it, which got slower, which do not run, and what
// is paid for runs that changed nothing.
import { fmtInt } from "../format";
import { ObjectLink } from "../components/kit";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { datesOf, useSrc } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, BlockBody, byValue, cash, checksPart, idsOf, n1, say, secs, shortName, sumOf, tab, totalOf, usd } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";
import { DrawerBus } from "../components/drawer";

const TOPIC = "pipe-tasks";
const TASK: Col = { k: "task_full_name", label: "Task", link: "task", width: "minmax(180px, 2fr)" };
const bad = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";
const chg = (r: Row) => usd(r, "est_change_usd_list");

const SLOWER: Block[] = [
  { id: "sf_task_duration_regression", noun: ["task", "tasks"], sort: "p50_growth_pct", cols: [TASK, { k: "prev_p50_duration_seconds", label: "Typical run, before" }, { k: "p50_duration_seconds", label: "Now" }, { k: "p50_growth_pct", label: "Change" }, { k: "p90_duration_seconds", label: "Slow runs (p90)" }, { k: "run_hours", label: "Run time" }, { k: "definition_changed_recently", label: "Changed recently" }, { k: "regression_reason", label: "To know", width: "minmax(160px, 1.6fr)" }],
    title: (rows) => { const f = rows.filter(bad); return f.length ? `${fmtInt(f.length)} of ${n1(rows.length, "task")} got slower; ${fmtInt(f.filter((r) => r.definition_changed_recently === true).length)} changed recently` : `None of the ${n1(rows.length, "task")} got slower`; } },
];
const STOPPED: Block[] = [
  { id: "sf_task_suspended_or_stale", noun: ["task", "tasks"], sort: "days_suspended", keep: (r) => r.finding !== "ok", cols: [TASK, { k: "finding", label: "What happened" }, { k: "state", label: "State" }, { k: "last_suspended_on", label: "Off since" }, { k: "days_suspended", label: "Days off" }, { k: "last_run_time", label: "Last run" }, { k: "last_state", label: "It ended" }, { k: "predecessors", label: "Runs after" }, { k: "owner", label: "Owner", link: "role" }, { k: "stale_reason", label: "To know", width: "minmax(160px, 1.6fr)" }],
    title: (rows, s) => `${fmtInt(rows.length)} of ${n1(s.rows!.length, "task")} ${rows.length === 1 ? "does" : "do"} not run` },
  { id: "sf_task_silent_failures", noun: ["task", "tasks"], sort: "failed_runs_in_graph", cols: [TASK, { k: "failed_runs_in_graph", label: "Failed runs" }, { k: "last_suspended_reason", label: "Switched off because" }, { k: "state", label: "State" }, { k: "finding", label: "Finding" }, { k: "reasons", label: "To know", width: "minmax(160px, 1.6fr)" }] },
];
const LATE: Block[] = [
  { id: "sf_task_start_delay", noun: ["task", "tasks"], sort: "p90_delay_s", cols: [TASK, { k: "late_runs", label: "Late runs" }, { k: "late_pct", label: "Share" }, { k: "p50_delay_s", label: "Typical wait" }, { k: "p90_delay_s", label: "Long wait (p90)" }, { k: "main_cause", label: "Main cause" }, { k: "delay_to_interval_pct", label: "Of its interval" }, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }] },
  { id: "sf_task_skipped_overlaps", noun: ["task", "tasks"], sort: "overlap_skips", cols: [TASK, { k: "scheduled_runs", label: "Planned" }, { k: "executed_runs", label: "Ran" }, { k: "overlap_skips", label: "Skipped: still running" }, { k: "condition_skips", label: "Skipped: nothing to do" }, { k: "p90_duration_to_interval_pct", label: "Run time of interval" }, { k: "skip_reason", label: "To know" }] },
];
const ALL: Block[] = [
  { id: "sf_task_cost", noun: ["task", "tasks"], sort: "est_task_usd_list", n: 60, cols: [TASK, { k: "compute_kind", label: "Runs on" }, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "runs", label: "Runs" }, { k: "est_task_usd_list", label: "Spend" }, { k: "est_prev_usd_list", label: "Before" }, { k: "est_change_usd_list", label: "Change" }, { k: "est_usd_per_run", label: "Per run" }],
    title: (rows, s) => { const t = totalOf(s, (r) => usd(r, "est_task_usd_list")); return t != null ? `${n1(rows.length, "task")} that ran cost ${cash(t)}` : null; } },
  { id: "sf_task_run_times", noun: ["task", "tasks"], sort: "total_run_s", cols: [TASK, { k: "runs", label: "Runs" }, { k: "failed_runs", label: "Failed" }, { k: "skipped_runs", label: "Skipped" }, { k: "avg_run_s", label: "Average run" }, { k: "p95_run_s", label: "Slow runs (p95)" }, { k: "max_run_s", label: "Longest" }, { k: "total_run_s", label: "Run time" }, { k: "last_run_time", label: "Last run" }, { k: "last_state", label: "It ended" }] },
];
const SET: Block[] = [
  { id: "sf_task_suspended_or_stale", noun: ["task", "tasks"], cols: [TASK, { k: "state", label: "State" }, { k: "schedule", label: "Schedule" }, { k: "compute", label: "Runs on" }, { k: "predecessors", label: "Runs after" }, { k: "is_root", label: "Root" }, { k: "owner", label: "Owner", link: "role" }, { k: "created_on", label: "Made" }], title: (rows) => `${n1(rows.length, "task")}, with schedule and owner` },
  { id: "sf_task_silent_failures", noun: ["task", "tasks"], cols: [TASK, { k: "task_schedule", label: "Schedule" }, { k: "has_error_integration", label: "Sends alerts" }, { k: "has_finalizer", label: "Has a finalizer" }, { k: "overlap_policy", label: "May overlap" }, { k: "execute_as_user_name", label: "Runs as", link: "user" }, { k: "task_owner", label: "Owner", link: "role" }], title: () => "Alerts, overlap and who a task runs as" },
  { id: "sf_task_owner_missing", noun: ["task", "tasks"], cols: [TASK, { k: "state", label: "State" }, { k: "schedule", label: "Schedule" }, { k: "owner_role", label: "Owner role" }, { k: "reasons", label: "Why" }], title: (rows) => `${n1(rows.length, "task")} without a live owner role` },
  { id: "sf_task_ownership_orphans", noun: ["row", "rows"], cols: ["tasks", "tasks_with_live_owner_role", "tasks_owner_role_missing", "tasks_owner_not_recorded"] },
];
const IDLE: Block[] = [
  { id: "sf_task_warehouse_vs_serverless", noun: ["task", "tasks"], sort: "est_idle_context_usd_list", cols: [TASK, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "runs_per_day", label: "Runs a day" }, { k: "p50_duration_seconds", label: "Typical run" }, { k: "warehouse_idle_pct", label: "Warehouse idle" }, { k: "task_query_share_pct", label: "Of its queries" }, { k: "est_task_usd_list", label: "Task spend" }, { k: "est_idle_context_usd_list", label: "Idle around it" }] },
  { id: "sf_task_noop_runs", noun: ["task", "tasks"], sort: "est_wasted_usd_list", cols: [TASK, { k: "noop_runs", label: "Runs that changed nothing" }, { k: "changed_runs", label: "Changed rows" }, { k: "unknown_runs", label: "Not known" }, { k: "runs_with_when", label: "With a condition" }, { k: "noop_pct", label: "Share" }, { k: "est_wasted_usd_list", label: "Paid for nothing" }, { k: "waste_reason", label: "Why" }] },
];
const IDS = [...idsOf(ALL, SLOWER, STOPPED, LATE, IDLE, SET), "sf_task_runs_daily", "sf_task_failures", "sf_task_graph_health"];

/** Change per thing on one scale, rises to the right; the rest as one line. */
export function ChangeSides({ rows, rest, fmt, kind, goTo, hot }: { rows: { key: string; name: string; id: string; now: number | null; d: number; open: () => void }[]; rest: { n: number; now: number; d: number } | null; fmt: (v: number) => string; kind: string; goTo: ScreenProps["goTo"]; hot: string | null }) {
  const all = [...rows.map((r) => ({ ...r, rest: false })), ...(rest && rest.n ? [{ key: "rest", name: `${fmtInt(rest.n)} others, net`, id: "", now: rest.now, d: rest.d, open: () => {}, rest: true }] : [])].sort((a, b) => b.d - a.d);
  const lo = Math.min(0, ...all.map((r) => r.d)), hi = Math.max(0, ...all.map((r) => r.d)), span = hi - lo || 1, zero = (-100 * lo) / span;
  return (
    <div className="k-tk-sides" role="img" aria-label="Change against the period before">
      <span className="k-xs k-mut">{kind}</span><span className="k-xs k-mut k-r">Now</span><span /><span className="k-xs k-mut k-r">Change</span>
      {all.map((r) => [
        <span key={r.key} className="k-ell">{r.rest ? <span className="k-mut">{r.name}</span> : <ObjectLink kind="task" id={r.id} name={r.name} goTo={goTo} />}</span>,
        <b key={`${r.key}n`} className="k-num k-r">{r.now == null ? "–" : fmt(r.now)}</b>,
        <span key={`${r.key}b`} className="k-tk-side" onClick={r.open}><i className="k-tk-zero" style={{ left: `${zero}%` }} /><i style={{ left: `${r.d >= 0 ? zero : zero + (100 * r.d) / span}%`, width: `${(100 * Math.abs(r.d)) / span}%`, background: r.key === hot ? "var(--accent)" : r.d >= 0 ? "var(--d1)" : "var(--d2)" }} title={`${r.name}: ${r.d >= 0 ? "+" : "−"}${fmt(Math.abs(r.d))}`} /></span>,
        <b key={`${r.key}c`} className="k-num k-r">{`${r.d >= 0 ? "+" : "−"}${fmt(Math.abs(r.d))}`}</b>,
      ])}
    </div>
  );
}

function Main(p: ScreenProps) {
  const f = p.filters, by = p.findingsById;
  const c = useSrc("sf_task_cost", f, by), noop = useSrc("sf_task_noop_runs", f, by), st = useSrc("sf_task_suspended_or_stale", f, by), slow = useSrc("sf_task_duration_regression", f, by);
  const now = totalOf(c, (r) => usd(r, "est_task_usd_list")), d = totalOf(c, chg), rows = [...(c.rows || [])].filter((r) => chg(r) != null).sort(byValue(chg)), top = rows[0];
  const waste = totalOf(noop, (r) => usd(r, "est_wasted_usd_list"), bad), off = (st.rows || []).filter((r) => r.finding !== "ok" && r.finding != null), sl = (slow.rows || []).filter(bad);
  const t0 = top ? chg(top)! : 0, alone = d != null && t0 > 0 && t0 > Math.max(0, d) * 0.5;
  const h = now == null ? missing("The cost of tasks", c.why || "the list is cut") : !c.rows!.length ? say("No task ran in this period.")
    : say("Tasks cost ", B(cash(now)), ...(d != null && Math.abs(d) >= 1 ? [d > 0 ? ", up " : ", down ", B(cash(Math.abs(d)))] : []), ...(alone ? ["; ", B("one task"), " alone is up ", B(cash(t0))] : []), ".");
  // The four largest rises and falls by name, the rest as one net line: the lines add up to the total change.
  const ups = rows.filter((r) => chg(r)! > 0).slice(0, 5), downs = [...rows].reverse().filter((r) => chg(r)! < 0).slice(0, 4), named = new Set([...ups, ...downs]), rest = rows.filter((r) => !named.has(r));
  const others = d != null && t0 ? d - t0 : null;
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={c.loading || noop.loading || st.loading || slow.loading} h={h}
      facts={<>
        <Fact k="Paid for runs that changed nothing" v={noop.rows ? (noop.cut ? money(null, "the list is cut") : money(waste ?? 0)) : money(null, noop.why)} n={noop.rows ? `${n1(noop.rows.filter(bad).length, "task")}, ${datesOf(p.meta, f.window).days} days` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "idle" })} />
        <Fact k="Tasks that do not run" v={st.rows ? `${fmtInt(off.length)} of ${fmtInt(st.rows.length)}` : money(null, st.why)} onClick={() => p.goTo({ tab: TOPIC, subtab: "stopped" })} />
        <Fact k="Slower than the period before" v={slow.rows ? `${fmtInt(sl.length)} of ${fmtInt(slow.rows.length)}` : money(null, slow.why)} n={slow.rows ? `${fmtInt(sl.filter((r) => r.definition_changed_recently === true).length)} changed recently` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "slower" })} />
      </>}
      title={alone && others != null ? `${shortName(top.task_full_name)} rose the most, by ${cash(t0)}${others < 0 ? `; all others together fell by ${cash(Math.abs(others))}` : ""}` : rows.length ? "Change per task" : "No task cost to compare"} of="Change per task against the period before"
      go={<GoPart p={p} topic={TOPIC} part="all">{`${fmtInt((c.rows || []).length)} tasks that ran`}</GoPart>}
      picture={rows.length ? <ChangeSides kind="Task" fmt={cash} goTo={p.goTo} hot={alone ? String(top.task_full_name) : null} rest={{ n: rest.length, now: sumOf(rest, (r) => usd(r, "est_task_usd_list")) ?? 0, d: sumOf(rest, chg) ?? 0 }}
        rows={[...ups, ...downs].map((r) => ({ key: String(r.task_full_name), id: String(r.task_full_name), name: shortName(r.task_full_name), now: usd(r, "est_task_usd_list"), d: chg(r)!, open: () => DrawerBus.open({ id: "sf_task_cost", col: "task_full_name", val: String(r.task_full_name) } as any) }))} /> : <Gone title="Task cost is not shown" why={c.why} />} />
  );
}

/** The task that raised the bill: before and now, what it costs a run, whether it got slower, and its runs. */
function Rise(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, c = useSrc("sf_task_cost", f, by), reg = useSrc("sf_task_duration_regression", f, by), times = useSrc("sf_task_run_times", f, by);
  const top = [...(c.rows || [])].filter((r) => chg(r) != null).sort(byValue(chg))[0], id = top ? String(top.task_full_name) : "", r = (reg.rows || []).find((x) => x.task_full_name === id);
  if (c.loading || reg.loading || times.loading) return <SubTab p={p} title="…"><span /></SubTab>;
  if (!top || (chg(top) ?? 0) <= 0) return <SubTab p={p} title={c.rows ? "No task costs more than before" : "The task that raised the bill is not shown"}>{c.rows ? <span /> : <Gone title="Not shown" why={c.why} />}</SubTab>;
  const b = num(r && r.prev_p50_duration_seconds), n = num(r && r.p50_duration_seconds);
  return (
    <SubTab p={p} title={`Task ${shortName(id)} went from ${cash(usd(top, "est_prev_usd_list") ?? 0)} to ${cash(usd(top, "est_task_usd_list") ?? 0)}${b != null && n != null ? `: a typical run took ${secs(b)} and takes ${secs(n)}` : ""}`}>
      <Section title="What it costs" go={<ObjectLink kind="task" id={id} name="Its story" goTo={p.goTo} />}><BlockBody p={p} b={ALL[0]} s={{ ...c, rows: [top] }} /></Section>
      {r && <Section title="How long it runs"><BlockBody p={p} b={SLOWER[0]} s={{ ...reg, rows: [r] }} /></Section>}
      <Section title="Every run, counted"><BlockBody p={p} b={ALL[1]} s={{ ...times, rows: (times.rows || []).filter((x) => x.task_full_name === id) }} /></Section>
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "rise", label: "The slow task", View: Rise }, tab("slower", "Slower", SLOWER), tab("stopped", "Not running", STOPPED), tab("late", "Late or skipped", LATE), tab("all", "All tasks", ALL), tab("set", "Settings", SET), tab("idle", "Idle around tasks", IDLE), checksPart(TOPIC, IDS)],
  replaces: { "tasks.summary": "main", "tasks.cost": "all", "tasks.hygiene": "set" },
};
