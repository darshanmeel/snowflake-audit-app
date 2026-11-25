// web/src/screens/compute-waiting.screen.tsx -- Compute > Waiting & load: how long queries stood still and on what (a locked table, a full
// warehouse, a warehouse that was starting). Compile is work: it stands beside and is never added.
import { fmtDayShort, fmtInt } from "../format";
import { useNames } from "../components/names";
import { HeatGrid, WaitBars, DayBars, StackDays } from "../components/pics";
import { nameOfCell } from "../components/check_picture";
import { LoadingRows, ObjectLink } from "../components/kit";
import { numOrZero } from "../components/hooks";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { datesOf, useAgg, useSrc, windowDayList } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, checksPart, hrs, idsOf, n1, pct, say, shortName, sumOf, tab } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "compute-waiting";
const Q: Col = { k: "query_parameterized_hash", label: "Query pattern", link: "query", width: "minmax(220px, 2fr)" };
const W: Col = { k: "warehouse_name", label: "Warehouse", link: "warehouse" };
const LOCKS: Block[] = [
  { id: "sf_query_blocked_lock_waits", noun: ["object", "objects"], sort: "blocked_minutes", cols: [{ k: "object_name", label: "Object", link: "object" }, { k: "blocked_minutes", label: "Waited" }, { k: "blocked_statements", label: "Statements" }, { k: "max_wait_minutes", label: "Longest", kind: "min" }, { k: "main_query_type", label: "What waits" }, { k: "top_blocker_type", label: "Behind" }, { k: "top_blocker_user_name", label: "Of", link: "user" }, { k: "warehouse_name", label: "Warehouse" }, { k: "last_seen", label: "Last seen" }],
    title: (rows) => { const w = [...rows].sort((a, b) => numOrZero(b.blocked_minutes) - numOrZero(a.blocked_minutes))[0], t = num(w.account_blocked_minutes) ?? sumOf(rows, (r) => num(r.blocked_minutes)); return t ? `${shortName(w.object_name)} holds ${hrs(numOrZero(w.blocked_minutes) / 60)} of the ${hrs(t / 60)} waited on locked tables` : null; } },
];
const COMPILE: Block[] = [
  { id: "sf_query_compilation_heavy", noun: ["pattern", "patterns"], sort: "compile_hours", cols: [Q, { k: "main_user_name", label: "Who", link: "user" }, W, { k: "runs", label: "Runs" }, { k: "avg_compile_s", label: "Compile each" }, { k: "compile_pct", label: "Of its time" }, { k: "compile_hours", label: "Compile" }, { k: "max_text_length", label: "Longest text" }, { k: "est_billed_cs_usd_list", label: "Cloud services billed" }],
    title: (rows) => { const w = [...rows].sort((a, b) => numOrZero(b.compile_hours) - numOrZero(a.compile_hours))[0]; return numOrZero(w.compile_hours) > 0 ? `One query pattern spends ${hrs(numOrZero(w.compile_hours))} on planning before it runs` : null; } },
  { id: "sf_perf_high_frequency_tail_latency", noun: ["pattern", "patterns"], sort: "calls", cols: [Q, { k: "warehouse", label: "Warehouse" }, { k: "calls", label: "Calls" }, { k: "avg_elapsed_ms", label: "Typical" }, { k: "p99_elapsed_ms", label: "Slowest 1%" }, { k: "queued_pct", label: "Queued" }, { k: "error_count", label: "Errors" }] },
];
const IDS = [...idsOf(LOCKS, COMPILE), "query_queuing_waits", "query_workload_mix_hours", "sf_qry_kind_by_warehouse_hour", "sf_qry_daily_by_warehouse", "query_warehouse_pressure"];
const ALSO = ["queued_overload_s", "queued_provisioning_s", "compilation_s"];
const hoursOf = (g: Row, k: string) => numOrZero(k === "blocked_s" ? g.value : g.also && g.also[k]) / 3600;
interface WT { name: string; lock: number; full: number; start: number; compile: number }
const wait = (x: WT) => x.lock + x.full + x.start;
/** The wait of each warehouse in hours, longest first. */
export function waitsBy(groups: Row[]): WT[] {
  return groups.map((g) => ({ name: String(g.key[0] ?? "no warehouse"), lock: hoursOf(g, "blocked_s"), full: hoursOf(g, "queued_overload_s"), start: hoursOf(g, "queued_provisioning_s"), compile: hoursOf(g, "compilation_s") }))
    .sort((a, b) => wait(b) - wait(a) || a.name.localeCompare(b.name));
}
const total = (l: WT[], k: "lock" | "full" | "start" | "compile") => l.reduce((a, x) => a + x[k], 0);

/** The four times of each day in one picture: the three waits stacked, compiling beside them. */
function AllDays({ p }: { p: ScreenProps }) {
  const a = useAgg("sf_qry_daily_by_warehouse", p.filters, p.findingsById, ["usage_date"], "blocked_s", ALSO), dates = datesOf(p.meta, p.filters.window);
  if (a.loading) return <LoadingRows rows={4} />;
  if (!a.groups) return <Gone title="Waiting by day is not shown" why={a.why} />;
  const m = new Map(a.groups.map((g) => [String(g.key[0]).slice(0, 10), g])), days = windowDayList(p.meta, p.filters.window, m.keys());
  const of = (k: string) => days.map((d) => (m.has(d) ? hoursOf(m.get(d)!, k) : null));
  return <StackDays days={days} fmt={hrs} partial={dates.partialDay} label="Waiting and compiling, a day" series={[{ key: "l", label: "waited for a lock", color: "var(--lock)", values: of("blocked_s") }, { key: "f", label: "for a free slot", color: "var(--full)", values: of("queued_overload_s") }, { key: "s", label: "for a warehouse start", color: "var(--start)", values: of("queued_provisioning_s") }, { key: "c", label: "compiling, not a wait", color: "var(--compile)", values: of("compilation_s"), beside: true }]} />;
}
function Main(p: ScreenProps) {
  const a = useAgg("sf_qry_daily_by_warehouse", p.filters, p.findingsById, ["warehouse_name"], "blocked_s", ALSO), locks = useSrc("sf_query_blocked_lock_waits", p.filters, p.findingsById);
  const hour = useAgg("query_queuing_waits", p.filters, p.findingsById, ["hour_of_day"], "waiting_at_capacity_ms_sum"), comp = useSrc("sf_query_compilation_heavy", p.filters, p.findingsById);
  const l = waitsBy(a.groups || []), lock = total(l, "lock"), full = total(l, "full"), start = total(l, "start"), all = lock + full + start;
  const lw = [...(locks.rows || [])].sort((x, y) => numOrZero(y.blocked_minutes) - numOrZero(x.blocked_minutes))[0];
  const hg = [...(hour.groups || [])].sort((x, y) => numOrZero(y.value) - numOrZero(x.value)), hh = hg[0] ? numOrZero(hg[0].value) / 3.6e6 : 0;
  const part = lw ? numOrZero(lw.blocked_minutes) / 60 : 0, cw = [...(comp.rows || [])].sort((x, y) => numOrZero(y.compile_hours) - numOrZero(x.compile_hours))[0];
  // A table and an hour are named together only when they hold a real part of the wait.
  const named = all > 0 ? (part + hh) / all : 0, days = datesOf(p.meta, p.filters.window).days;
  const tail = named >= 0.4 && named <= 1 && part > 0 && hh > 0 ? ["; ", B("one table"), " and ", B("one hour"), " of the day hold ", B(pct(100 * named))]
    : part > 0 && part / all >= 0.3 && part <= all ? ["; ", B("one table"), " holds ", B(pct((100 * part) / all))] : [];
  const h = !a.groups ? missing("Waiting time", a.why) : all < 0.1 ? say("Queries hardly waited: ", B(hrs(all)), ` in ${fmtInt(days)} days.`) : say("Queries stood still ", B(all >= 1 ? `${all.toFixed(1)} hours` : hrs(all)), ...tail, ".");
  const first = l[0];
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={a.loading || locks.loading || hour.loading} h={h} rule="critical first, then warning. Hours are not added up: rows can share queries."
      facts={<>
        <Fact k={`Waited on locked tables, ${days} days`} v={a.groups ? hrs(lock) : money(null, a.why)} n={lw ? `most on ${shortName(lw.object_name)}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "locks" })} />
        <Fact k="Waited for a free slot" v={a.groups ? hrs(full) : money(null, a.why)} n={hg[0] && hh > 0 ? `most at ${String(hg[0].key[0]).padStart(2, "0")}:00 UTC` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "hour" })} />
        <Fact k="Compile: work, not in the wait" v={a.groups ? hrs(total(l, "compile")) : money(null, a.why)} n={cw ? `${hrs(numOrZero(cw.compile_hours))} of it one query pattern` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "compile" })} />
      </>}
      title={first && all > 0 ? `${first.name} holds ${pct((100 * wait(first)) / all)} of the waiting` : "No warehouse made queries wait"} of={`Lock ${hrs(lock)}, no free slot ${hrs(full)}, start ${hrs(start)}`}
      go={<GoPart p={p} topic="compute-warehouses" part="load">By warehouse</GoPart>}
      picture={a.groups ? <><WaitBars label="Waiting by warehouse" fmt={hrs} rows={l.filter((x) => wait(x) > 0).slice(0, 8).map((x) => ({ key: x.name, name: <ObjectLink kind="warehouse" name={x.name} id={x.name} goTo={p.goTo} />, lock: x.lock, full: x.full, start: x.start, compile: x.compile }))} /><Section title={`Every day of the last ${fmtInt(days)} days`}><AllDays p={p} /></Section><Section title="By hour of the day" go={<GoPart p={p} topic={TOPIC} part="hour">By hour</GoPart>}><HourGrids p={p} few /></Section></> : <Gone title="Waiting is not shown" why={a.why} />} />
  );
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const HOURS = Array.from({ length: 24 }, (_, i) => ({ key: String(i), label: String(i) }));
const cells = (groups: Row[] | null, div = 1) => new Map((groups || []).map((g) => [`${g.key[0]}|${g.key[1]}`, numOrZero(g.value) / div]));
const KINDS4: [string, string, string, string][] = [["waiting_at_capacity_ms_sum", "Waited for a free slot", "", "every slot of the warehouse was taken"], ["waiting_for_compute_ms_sum", "Waited for the warehouse to start", "", "the warehouse was starting"], ["waiting_for_lock_ms_sum", "Waited for a lock", "blocked_s", "another query had the table locked"], ["compiling_ms_sum", "Compiled", "compilation_s", "planning the query: work, not a wait"]];
/** One grid per kind of time, warehouse by hour; a kind this export has per day only is drawn by day. */
function HourGrids({ p, few }: { p: ScreenProps; few?: boolean }) {
  useNames();
  const f = p.filters, by = p.findingsById, n = few ? 5 : 12, probe = useSrc("query_queuing_waits", f, by, 1);
  const has = (k: string) => !!probe.data && ((probe.data.columns || []) as { name: string }[]).some((c) => c.name === k);
  const g = KINDS4.map(([k]) => useAgg(has(k) ? "query_queuing_waits" : "", f, by, ["warehouse_id", "hour_of_day"], k)); // eslint-disable-line react-hooks/rules-of-hooks
  const day = useAgg("sf_qry_daily_by_warehouse", f, by, ["warehouse_name", "usage_date"], "blocked_s", ALSO), days = windowDayList(p.meta, f.window, (day.groups || []).map((x) => String(x.key[1]).slice(0, 10)));
  if (probe.loading || day.loading || g.some((x) => x.loading)) return <LoadingRows rows={6} />;
  const label = (id: string) => { const x = nameOfCell("warehouse_id", "id", id); return /^\d+$/.test(x) ? `not visible (${id})` : x.replace(/ \(\d+\)$/, ""); };
  return <>{KINDS4.map(([k, title, dk, says], i) => {
    const hourly = !!g[i].groups, rows = hourly ? g[i].groups! : dk ? day.groups || [] : [], v = (x: Row) => (hourly ? numOrZero(x.value) / 3.6e6 : hoursOf(x, dk));
    const at = new Map(rows.map((x) => [`${x.key[0]}|${hourly ? x.key[1] : String(x.key[1]).slice(0, 10)}`, v(x)])), tot = new Map<string, number>();
    rows.forEach((x) => tot.set(String(x.key[0]), (tot.get(String(x.key[0])) || 0) + v(x)));
    const list = [...tot].filter(([, x]) => x > 0.005).sort((x, y) => y[1] - x[1]).slice(0, n), all = [...tot.values()].reduce((x, y) => x + y, 0);
    return (
      <Section key={k} title={`${title}: ${hrs(all)}${hourly ? ", by hour" : ", by day"}`} of={`${says}; UTC`}>
        {!hourly && dk && <p className="k-xs k-mut">This export holds it per day; by hour it comes with the next one.</p>}
        {list.length ? <HeatGrid rows={list.map(([x]) => ({ key: x, label: hourly ? label(x) : x }))} cols={hourly ? HOURS : days.map((d) => ({ key: d, label: days.length > 10 ? String(Number(d.slice(8))) : fmtDayShort(d) }))} value={(r, c) => at.get(`${r}|${c}`) ?? null} fmt={hrs} unit="" label={title} /> : <p className="k-sm k-mut k-none">Nothing recorded.</p>}
      </Section>
    );
  })}</>;
}
function Hour(p: ScreenProps) {
  const f = p.filters, by = p.findingsById;
  const wh = useAgg("query_queuing_waits", f, by, ["warehouse_id", "hour_of_day"], "waiting_at_capacity_ms_sum"), dow = useAgg("query_queuing_waits", f, by, ["day_of_week", "hour_of_day"], "waiting_at_capacity_ms_sum"), mix = useAgg("query_workload_mix_hours", f, by, ["statement_kind", "hour_of_day"], "query_count"), kw = useAgg("sf_qry_kind_by_warehouse_hour", f, by, ["warehouse_name", "hour_of_day"], "queries");
  if (wh.loading || dow.loading) return <SubTab p={p} title="…"><LoadingRows rows={6} /></SubTab>;
  const at = cells(wh.groups, 3.6e6), ad = cells(dow.groups, 3.6e6), am = cells(mix.groups);
  const tot = new Map<string, number>();
  (wh.groups || []).forEach((g) => tot.set(String(g.key[0]), (tot.get(String(g.key[0])) || 0) + numOrZero(g.value) / 3.6e6));
  const all = [...tot.values()].reduce((a, b) => a + b, 0);
  const hours = HOURS.map((x) => ({ h: x.key, v: [...at].filter(([k]) => k.endsWith(`|${x.key}`)).reduce((a, [, v]) => a + v, 0) })).sort((a, b) => b.v - a.v), three = hours.slice(0, 3).reduce((a, x) => a + x.v, 0);
  const kt = new Map<string, number>(), ak = cells(kw.groups);
  (kw.groups || []).forEach((g) => kt.set(String(g.key[0]), (kt.get(String(g.key[0])) || 0) + numOrZero(g.value)));
  const busy = [...kt].sort((a, b) => b[1] - a[1]).slice(0, 12);
  const uniq = (l: Row[] | null) => [...new Set((l || []).map((g) => String(g.key[0])))];
  const dows = uniq(dow.groups).sort((a, b) => Number(a) - Number(b)), kinds = uniq(mix.groups);
  return (
    <SubTab p={p} title={!wh.groups ? "Waiting by hour is not shown" : all > 0 ? `Three hours of the day (${hours.slice(0, 3).map((x) => `${x.h.padStart(2, "0")}:00`).join(", ")} UTC) hold ${pct((100 * three) / all)} of the wait for a free slot` : "No query waited for a free slot"}>
      {!wh.groups ? <Gone title="Not shown" why={wh.why} /> : all > 0 && <>
        <HourGrids p={p} />
        <Section title="By weekday"><HeatGrid rows={dows.map((d) => ({ key: d, label: DOW[Number(d) % 7] || d }))} cols={HOURS} value={(r, c) => ad.get(`${r}|${c}`) ?? null} fmt={hrs} unit="waited" label="Hours waited by weekday and hour" /></Section>
      </>}
      {busy.length > 0 && <Section title="Queries by warehouse and hour" of="the busiest warehouses, UTC"><HeatGrid rows={busy.map(([k]) => ({ key: k, label: k }))} cols={HOURS} value={(r, c) => ak.get(`${r}|${c}`) ?? null} fmt={fmtInt} unit="queries" label="Queries by warehouse and hour" /></Section>}
      {kinds.length > 0 && <Section title="What runs at which hour" of="queries in the period, UTC"><HeatGrid rows={kinds.map((k) => ({ key: k, label: k }))} cols={HOURS} value={(r, c) => am.get(`${r}|${c}`) ?? null} fmt={fmtInt} unit="queries" label="Queries by kind and hour" /></Section>}
    </SubTab>
  );
}

function History(p: ScreenProps) {
  const a = useAgg("sf_qry_daily_by_warehouse", p.filters, p.findingsById, ["usage_date"], "blocked_s", ALSO), dates = datesOf(p.meta, p.filters.window);
  if (a.loading) return <SubTab p={p} title="…"><LoadingRows rows={4} /></SubTab>;
  if (!a.groups) return <SubTab p={p} title="Waiting by day is not shown"><Gone title="Not shown" why={a.why} /></SubTab>;
  const m = new Map(a.groups.map((g) => [String(g.key[0]).slice(0, 10), g])), list = windowDayList(p.meta, p.filters.window, m.keys());
  const one = (f: (g: Row) => number) => list.map((day) => ({ day, value: m.has(day) ? f(m.get(day)!) : null }));
  const w = one((g) => hoursOf(g, "blocked_s") + hoursOf(g, "queued_overload_s") + hoursOf(g, "queued_provisioning_s")).filter((x) => x.day !== dates.partialDay && x.value != null);
  const half = Math.floor(w.length / 2), s = (l: typeof w) => l.reduce((x, y) => x + y.value!, 0);
  return (
    <SubTab p={p} title={half ? `${hrs(s(w.slice(0, half)))} waited in the first ${n1(half, "day")}, ${hrs(s(w.slice(w.length - half)))} in the last ${fmtInt(half)}` : "Too few days to compare"}>
      <Section title="All together, a day"><AllDays p={p} /></Section>
      {([["Waited on locked tables", "blocked_s"], ["Waited for a free slot", "queued_overload_s"], ["Waited for a start", "queued_provisioning_s"], ["Compile: work, not a wait", "compilation_s"]] as const).map(([t, k]) => (
        <Section key={k} title={t}><DayBars color={k === "blocked_s" ? "var(--lock)" : /overload/.test(k) ? "var(--full)" : /provision/.test(k) ? "var(--start)" : "var(--compile)"} days={one((g) => hoursOf(g, k))} fmt={hrs} unit="a day" partial={dates.partialDay} label={t} height={90} /></Section>))}
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "hour", label: "By hour", View: Hour }, tab("locks", "Locks", LOCKS), tab("compile", "Compile", COMPILE), { key: "history", label: "History", View: History }, checksPart(TOPIC, IDS)],
  replaces: { "queries.waiting": "main", "queries.trend": "history" },
};
