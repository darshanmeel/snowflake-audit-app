// web/src/screens/pipe-dynamic.screen.tsx -- Pipelines > Dynamic tables & streams: which stream loses its unread changes and when, what the
// refreshes cost, which tables nobody reads and what keeps a warehouse awake.
import { fmtDayShort, fmtDuration, fmtInt } from "../format";
import { CxBars } from "../components/cx";
import { Linked, ChangeBars } from "../components/pics";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { datesOf, useContract, useSrc } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, cash, checksPart, idsOf, n1, pct, changePct, desc, say, shortName, tab, totalOf, usd } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { dateAction } from "./today_actions";
import { num, streamItems } from "./today_data";
import { openProfile } from "../components/profile";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "pipe-dynamic";
const DT: Col = { k: "dt_full_name", label: "Dynamic table", link: "table", width: "minmax(180px, 2fr)" };
const ST: Col = { k: "stream_fqn", label: "Stream", link: "object", width: "minmax(160px, 1.6fr)" };
const bad = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";

const STREAMS: Block[] = [
  { id: "sf_stream_stale", noun: ["stream", "streams"], cols: [ST, { k: "source_fqn", label: "Of table", link: "table" }, { k: "is_stale", label: "Lost" }, { k: "stale_after", label: "Kept until" }, { k: "days_to_stale", label: "Days left" }, { k: "source_retention_days", label: "Table keeps, days" }, { k: "last_read_at", label: "Last read" }, { k: "reasons", label: "To know", width: "minmax(160px, 1.6fr)" }] },
  { id: "sf_stream_consumers", noun: ["stream", "streams"], cols: [ST, { k: "consumer_tasks", label: "Read by tasks" }, { k: "started_consumers", label: "Running" }, { k: "suspended_consumers", label: "Switched off" }, { k: "runs", label: "Runs" }, { k: "failed_runs", label: "Failed" }, { k: "last_success_time", label: "Last good" }, { k: "reasons", label: "To know" }] },
];
const SPEND: Block[] = [
  { id: "sf_dt_cost", noun: ["dynamic table", "dynamic tables"], sort: "est_dt_usd_list", n: 30, cols: [DT, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "refreshes", label: "Refreshes" }, { k: "data_refreshes", label: "That moved rows" }, { k: "full_credit_pct", label: "Full rebuilds" }, { k: "est_dt_usd_list", label: "Spend" }, { k: "est_prev_usd_list", label: "Before" }, { k: "est_change_usd_list", label: "Change" }, { k: "est_usd_per_refresh", label: "Per refresh" }],
    title: (rows, s) => { const t = totalOf(s, (r) => usd(r, "est_dt_usd_list")), w = [...rows].sort(desc("est_dt_usd_list"))[0]; return t ? `${shortName(w.dt_full_name)} is ${pct((100 * (usd(w, "est_dt_usd_list") ?? 0)) / t)} of the ${cash(t)}` : null; },
    pic: (rows) => <ChangeBars rows={[...rows].sort(desc("est_change_usd_list")).slice(0, 6).map((r, i) => ({ key: String(r.dt_full_name), name: shortName(r.dt_full_name), before: usd(r, "est_prev_usd_list"), now: usd(r, "est_dt_usd_list"), hot: i === 0 }))} fmt={cash} words={["before", "now"]} label="Dynamic tables, the largest rises" /> },
  { id: "sf_dt_unread_refresh_cost", noun: ["dynamic table", "dynamic tables"], sort: "est_wasted_usd_list", cols: [DT, { k: "is_dropped", label: "Dropped" }, { k: "refreshes", label: "Refreshes" }, { k: "consumer_read_queries", label: "Reads" }, { k: "dt_refresh_read_queries", label: "Read by other refreshes" }, { k: "est_refresh_usd_list", label: "Refresh spend" }, { k: "est_wasted_usd_list", label: "Nobody reads" }, { k: "waste_reason", label: "Why" }] },
];
const REFRESH: Block[] = [
  { id: "sf_dt_refresh_failures_and_lag", noun: ["dynamic table", "dynamic tables"], sort: "failed_refreshes", cols: [DT, { k: "refreshes", label: "Refreshes" }, { k: "failed_refreshes", label: "Failed" }, { k: "upstream_failed_refreshes", label: "Failed before it" }, { k: "failure_pct", label: "Share" }, { k: "target_lag_seconds", label: "May be late by" }, { k: "p90_observed_lag_seconds", label: "Was late by (p90)" }, { k: "lag_breach_pct", label: "Too late" }, { k: "full_pct", label: "Full rebuilds" }, { k: "last_state_message", label: "Last error", width: "minmax(180px, 1.6fr)" }],
    title: (rows) => { const w = [...rows].sort((a, b) => (num(b.failed_refreshes) ?? 0) - (num(a.failed_refreshes) ?? 0))[0], n = num(w.failed_refreshes) ?? 0; return n ? `${shortName(w.dt_full_name)} failed ${fmtInt(n)} of its ${fmtInt(num(w.refreshes) ?? 0)} refreshes` : "No refresh failed"; } },
  { id: "sf_dt_suspended_still_read", noun: ["dynamic table", "dynamic tables"], sort: "read_queries", cols: [DT, { k: "scheduling_state", label: "State" }, { k: "suspended_since", label: "Frozen since", kind: "day" }, { k: "read_queries", label: "Reads since" }, { k: "target_lag", label: "May be late by" }, { k: "reasons", label: "To know" }] },
];
/** Rows as people say them: 1.2 M. */
const rowsText = (v: number | null) => (v == null ? "–" : v >= 1e9 ? `${(v / 1e9).toFixed(1)} B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)} M` : v >= 1e4 ? `${Math.round(v / 1e3)} K` : fmtInt(v));
const RUNS: Block[] = [{ id: "sf_dt_refresh_profile", noun: ["dynamic table", "dynamic tables"], sort: "run_hours", n: 25,
  title: (rows) => { const w = [...rows].sort(desc("run_hours"))[0], h = num(w.run_hours); return h ? `${shortName(w.dt_full_name)} refreshed for ${h.toFixed(1)} h: every ${fmtDuration(w.refresh_every_s)}, ${rowsText(num(w.rows_changed_per_run))} rows a time` : "No refresh changed data"; },
  pic: (rows) => <RunBars rows={rows} />,
  cols: [DT, { k: "target_lag_seconds", label: "May be late by" }, { k: "refresh_every_s", label: "Refreshed every" }, { k: "refreshes_per_day", label: "A day" }, { k: "no_data_pct", label: "Found nothing new" }, { k: "run_p50_s", label: "Usual run" }, { k: "run_p90_s", label: "Slow run (p90)" }, { k: "run_hours", label: "Ran in all" }, { k: "runs_5m", label: "5 min +" }, { k: "runs_15m", label: "15 min +" }, { k: "runs_30m", label: "30 min +" }, { k: "runs_60m", label: "1 hour +" }, { k: "queued_s", label: "Waited" }, { k: "rows_inserted", label: "Rows in" }, { k: "rows_deleted", label: "Rows out" }, { k: "rows_copied", label: "Rows rewritten" }, { k: "rows_changed_per_run", label: "Rows a run" }, { k: "table_rows", label: "Rows now" }, { k: "table_gb", label: "Size now" }] }];
const TABLES: Block[] = [{ ...SPEND[0], title: (rows) => `All ${n1(rows.length, "dynamic table")}`, pic: undefined, cols: [DT, { k: "owner", label: "Owner", link: "role" }, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "refreshes", label: "Refreshes" }, { k: "data_refreshes", label: "That moved rows" }, { k: "est_dt_usd_list", label: "Spend" }, { k: "cost_reason", label: "To know", width: "minmax(200px, 2fr)" }] }];
const AWAKE: Block[] = [{ id: "sf_dt_lag_keeps_warehouse_awake", noun: ["warehouse", "warehouses"], sort: "est_idle_context_usd_list", cols: [{ k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "top_dt_full_name", label: "Kept awake by", link: "table" }, { k: "top_dt_every_s", label: "Refreshed every" }, { k: "auto_suspend_s", label: "Stops after" }, { k: "up_hours_now", label: "Up" }, { k: "up_hours_without_fast_refreshes", label: "Needed" }, { k: "dt_keepawake_hours", label: "Kept awake" }, { k: "est_idle_context_usd_list", label: "Idle spend" }],
  title: (rows) => { const w = [...rows].sort(desc("est_idle_context_usd_list"))[0], m = usd(w, "est_idle_context_usd_list"); return m && bad(w) ? `${shortName(w.top_dt_full_name)} keeps warehouse ${w.warehouse_name} awake: ${cash(m)} idle` : "No dynamic table keeps a warehouse awake"; } }];
const NEVER: Block[] = [{ id: "sf_dt_downstream_orphans", noun: ["dynamic table", "dynamic tables"], sort: "days_since_data", cols: [DT, { k: "target_lag", label: "May be late by" }, { k: "scheduling_state", label: "State" }, { k: "scheduled_refreshes", label: "Planned refreshes" }, { k: "manual_refreshes", label: "By hand" }, { k: "last_refresh_time", label: "Last refresh" }, { k: "days_since_data", label: "Days old" }, { k: "finding", label: "Finding" }] }];
const IDS = [...idsOf(STREAMS, SPEND, RUNS, REFRESH, AWAKE, NEVER), "sf_dt_daily"];

/** The longest-running tables: hours, and the rows each one moved. */
function RunBars({ rows }: { rows: Row[] }) {
  const list = (k: string) => [...rows].filter((r) => num(r[k])).sort(desc(k)).slice(0, 6);
  const bars = (k: string, label: string, text: (r: Row) => string, value: (r: Row) => number) => <div><h3 className="k-tk-h3">{label}</h3><CxBars ariaLabel={label} layout="grid" items={list(k).map((r) => ({ key: String(r.dt_full_name), label: shortName(r.dt_full_name), value: value(r), valueText: text(r) }))} /></div>;
  return (
    <div className="k-mb">
      {bars("run_hours", "The longest to refresh, in all", (r) => `${num(r.run_hours)!.toFixed(1)} h, ${fmtInt(num(r.data_refreshes) ?? 0)} runs of ${fmtDuration(r.run_p50_s)}`, (r) => num(r.run_hours)!)}
      {bars("rows_inserted", "The most rows in", (r) => `${rowsText(num(r.rows_inserted))}, ${rowsText(num(r.rows_changed_per_run))} a run`, (r) => num(r.rows_inserted)!)}
    </div>
  );
}

interface S { name: string; fqn: string; days: number | null; lost: boolean; when: string | null; tone: "crit" | "warn" | "ok" }
/** Every stream with a date: lost, under 2 days, flagged, or later. One read in time has no date that matters and is counted. */
export function streamDates(rows: Row[]): { dated: S[]; fine: number } {
  const dated = rows.filter((r) => r.is_stale === true || r.is_stale === "true" || num(r.days_to_stale) != null).map((r): S => {
    const d = num(r.days_to_stale), lost = r.is_stale === true || r.is_stale === "true" || (d != null && d <= 0);
    return { name: String(r.stream_name || shortName(r.stream_fqn)), fqn: String(r.stream_fqn), days: lost ? null : d, lost, when: r.stale_after ? String(r.stale_after).slice(0, 10) : null, tone: lost || (d != null && d < 2) ? "crit" : bad(r) ? "warn" : "ok" };
  }).sort((a, b) => Number(b.lost) - Number(a.lost) || (a.days ?? 0) - (b.days ?? 0) || a.name.localeCompare(b.name));
  return { dated, fine: rows.length - dated.length };
}
function Dates({ list, goTo, end }: { list: S[]; goTo: ScreenProps["goTo"]; end: string | null }) {
  const lost = list.filter((s) => s.lost), next = list.filter((s) => !s.lost).slice(0, 9), max = Math.max(7, ...next.map((s) => s.days!)), X = 420, R = 1080, rows = Math.max(lost.length, next.length, 1), H = rows * 24 + 34;
  const x = (d: number) => X + ((R - X) * d) / max, cls = { crit: "k-f-crit", warn: "k-f-wm", ok: "k-f-d1" };
  return (
    <svg viewBox={`0 0 1312 ${H}`} width="100%" role="img" aria-label={`${fmtInt(lost.length)} streams lost data, ${fmtInt(next.length)} with a date`}>
      <line x1={X} x2={X} y1={2} y2={rows * 24 + 6} className="k-s-ink" strokeWidth={2} /><text x={X} y={H - 8} className="k-t12 k-mid2">{end ? `end of ${fmtDayShort(end)}` : "now"}</text><text x={R} y={H - 8} className="k-t12 k-mid2">{`${fmtInt(Math.round(max))} days later`}</text>
      {lost.map((s, i) => <g key={s.fqn} onClick={() => openProfile(goTo, "object", s.fqn)} style={{ cursor: "pointer" }}><rect x={X - 24} y={i * 24 + 8} width={10} height={10} className="k-f-crit" /><text x={X - 34} y={i * 24 + 18} className="k-tw k-end">{`stream ${s.name} lost${s.when ? ` ${fmtDayShort(s.when)}` : ""}`}</text></g>)}
      {next.map((s, i) => <g key={s.fqn} onClick={() => openProfile(goTo, "object", s.fqn)} style={{ cursor: "pointer" }}><line x1={X} x2={x(s.days!)} y1={i * 24 + 13} y2={i * 24 + 13} className="k-s-d2" strokeWidth={1.5} /><circle cx={x(s.days!)} cy={i * 24 + 13} r={5} className={cls[s.tone]} /><text x={x(s.days!) + 11} y={i * 24 + 18} className="k-tw">{`${s.days!.toFixed(1)} d left: ${s.name}`}</text></g>)}
    </svg>
  );
}

function Main(p: ScreenProps) {
  const f = p.filters, by = p.findingsById;
  const st = useSrc("sf_stream_stale", f, by), dt = useSrc("sf_dt_cost", f, by), un = useSrc("sf_dt_unread_refresh_cost", f, by), aw = useSrc("sf_dt_lag_keeps_warehouse_awake", f, by), ct = useContract(f, by), d = datesOf(p.meta, f.window);
  const { dated, fine } = streamDates(st.rows || []), lost = dated.filter((s) => s.lost), next = dated.find((s) => !s.lost);
  const now = totalOf(dt, (r) => usd(r, "est_dt_usd_list")), was = totalOf(dt, (r) => usd(r, "est_prev_usd_list")), un$ = totalOf(un, (r) => usd(r, "est_wasted_usd_list"), bad), aw$ = totalOf(aw, (r) => usd(r, "est_idle_context_usd_list"), bad), ch = changePct(now, was);
  const soon = next && next.tone === "crit";
  const h = !st.rows && now == null ? missing("Streams and dynamic tables", st.why || dt.why) : lost.length || soon
    ? say(...(lost.length ? [B(n1(lost.length, "stream")), " lost data"] : []), ...(next && (soon || lost.length) && next.days! < 7 ? [lost.length ? "; " : "", B(lost.length ? "the next" : "Stream " + next.name), " loses it in ", B(`${next.days!.toFixed(1)} days`)] : []), ".")
    : now != null ? say("Dynamic tables cost ", B(cash(now)), "; no stream is about to lose data.") : say("No stream is about to lose data.");
  const items = streamItems(st.rows).sort((a, b) => Number(a.lost) - Number(b.lost) || (a.days ?? 99) - (b.days ?? 99)), live = items.filter((x) => !x.lost).slice(0, 2), gone = items.filter((x) => x.lost).slice(0, 1);
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS.filter((x) => x.startsWith("sf_dt"))} h={h} loading={st.loading || dt.loading || un.loading || aw.loading} first={[...live, ...gone].map((x) => dateAction(x, ct, p.goTo))} rule="the next date, what is lost, then money: waste first, the largest first. Not added up: the same money can be in two rows."
      facts={<>
        <Fact k={`Dynamic tables, ${d.days} days`} v={now != null ? cash(now) : money(null, dt.why || "the list is cut")} n={ch != null ? `${ch >= 0 ? "up" : "down"} ${cash(Math.abs(now! - was!))} (${pct(Math.abs(ch))})` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "spend" })} />
        <Fact k="Dynamic tables nobody reads" v={un.rows ? (un.cut ? money(null, "the list is cut") : money(un$ ?? 0)) : money(null, un.why)} n={un.rows ? `their refreshes, ${n1(un.rows.filter(bad).length, "table")}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "spend" })} />
        <Fact k="Warehouse kept running by them" v={aw.rows ? (aw.cut ? money(null, "the list is cut") : money(aw$ ?? 0)) : money(null, aw.why)} n="idle spend, not in the others" onClick={() => p.goTo({ tab: TOPIC, subtab: "awake" })} />
      </>}
      title={next ? `Stream ${next.name} is next: its unread changes are gone${next.when ? ` on ${fmtDayShort(next.when)}` : ` in ${next.days!.toFixed(1)} days`}` : st.rows ? "No stream has a date on which it loses data" : "Streams"} of="A stream keeps the changes of a table until a task reads them"
      go={<GoPart p={p} topic={TOPIC} part="streams">{fine ? `${fmtInt(fine)} more are read in time` : "All streams"}</GoPart>}
      picture={dated.length ? <Dates list={dated} goTo={p.goTo} end={d.dataThrough} /> : st.rows ? <p className="k-sm k-mut k-none">The check ran and found no stream with a date.</p> : <Gone title="Streams are not shown" why={st.why} />} />
  );
}
/** Table to stream to the tasks that read it. */
function Chain(p: ScreenProps) {
  const st = useSrc("sf_stream_stale", p.filters, p.findingsById), co = useSrc("sf_stream_consumers", p.filters, p.findingsById), n = new Map((co.rows || []).map((r) => [String(r.stream_fqn), r]));
  const src = (st.rows || []).filter((r) => r.source_fqn).map((r) => ({ from: shortName(r.source_fqn), to: shortName(r.stream_fqn), value: 1, bad: r.is_stale === true }));
  const out = (st.rows || []).flatMap((r) => { const c = n.get(String(r.stream_fqn)), tasks = c ? String(c.consumer_tasks || "").split(/,\s*/).filter((x) => x && !/^\d+$/.test(x)) : []; return (tasks.length ? tasks : ["no task known to read it"]).map((t) => ({ from: shortName(r.stream_fqn), to: shortName(t), value: 1, bad: !tasks.length })); });
  const orphan = out.filter((x) => x.bad).length;
  return (
    <SubTab p={p} title={st.loading || co.loading ? "…" : !st.rows ? "What is connected to what is not shown" : orphan ? `${n1(orphan, "stream")} no task is known to read` : "Every stream has a task that reads it"}>
      {st.rows ? <><Section title="From table to stream"><Linked links={src} left="table" right="stream" fmt={fmtInt} unit="stream" /></Section><Section title="From stream to the task that reads it"><Linked links={out} left="stream" right="task" fmt={fmtInt} unit="reader" /></Section></> : !st.loading && <Gone title="Not shown" why={st.why} />}
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "chain", label: "Connects to", View: Chain }, tab("streams", "Streams", STREAMS), tab("spend", "Spend", SPEND), tab("runs", "How often & how much", RUNS), tab("refresh", "Refreshes", REFRESH), tab("tables", "Dynamic tables", TABLES), tab("awake", "Kept awake", AWAKE), tab("never", "Never refresh", NEVER), checksPart(TOPIC, IDS)],
  replaces: { "tasks.dynamic": "main" },
};
