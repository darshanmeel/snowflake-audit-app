// web/src/screens/obj-activity.screen.tsx -- Objects > Activity: which tables lost or gained use, what is read and what is written, who uses it
// and when. A fall compares the first with the last full week of the period; a cause is not proven.
import { fmtDayShort, fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { DayBars, HeatGrid } from "../components/pics";
import { DrawerBus } from "../components/drawer";
import { LoadingRows, ObjectLink } from "../components/kit";
import { numOrZero } from "../components/hooks";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { datesOf, useAgg, useSrc, useSrcAll, windowDayList } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, cash, checksPart, gb, idsOf, n1, pct, say, shortName, sumOf, tab, usd } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { explorerPart } from "./obj_parts";
import { isOn, num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "obj-activity", DAILY = "sf_use_table_daily", ACT = "sf_use_table_activity", LAST = "sf_use_last_active";
const T: Col = { k: "table_fqn", label: "Table", link: "table", width: "minmax(180px, 2fr)" };
const OBJS: Block[] = [
  { id: ACT, noun: ["table", "tables"], sort: "read_queries", n: 40, keep: (r) => r.row_level === "table" && !isOn(r.is_total_row), cols: [T, { k: "usage_class", label: "Use" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "readers", label: "Readers" }, { k: "writers", label: "Writers" }, { k: "active_days", label: "Days used" }, { k: "last_read_at", label: "Last read" }, { k: "last_write_at", label: "Last write" }, { k: "storage_gb", label: "Size" }], title: (rows) => `${n1(rows.length, "table")}, the most read first` },
  { id: "sf_use_procedure_calls", noun: ["call", "calls"], sort: "started_at", keyCol: "procedure_name", cols: [{ k: "procedure_name", label: "Procedure", link: "object", width: "minmax(180px, 2fr)" }, { k: "started_at", label: "When", kind: "text" }, { k: "user_name", label: "Who", link: "user" }, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "elapsed_s", label: "Took" }, { k: "est_usd_list", label: "Spend" }] },
];
const CHG: Block[] = [
  { id: "sf_use_table_churn", noun: ["table", "tables"], sort: "churn_x_per_day", keyCol: "table_name", cols: [{ k: "table_name", label: "Table", width: "minmax(180px, 2fr)", value: (r) => `${r.database_name}.${r.schema_name}.${r.table_name}`, render: (r) => `${r.database_name}.${r.schema_name}.${r.table_name}` }, { k: "rows_added", label: "Rows added" }, { k: "rows_removed", label: "Removed" }, { k: "rows_updated", label: "Changed" }, { k: "churn_x_per_day", label: "Rewritten a day", kind: "x" }, { k: "active_days", label: "Days" }, { k: "active_gb", label: "Size" }] },
  { id: "sf_use_table_procedures", noun: ["procedure and table", "procedures and tables"], sort: "writes", cols: [{ k: "procedure_name", label: "Procedure", link: "object", width: "minmax(180px, 2fr)" }, T, { k: "reads", label: "Reads" }, { k: "writes", label: "Writes" }, { k: "ddl_statements", label: "Changes its shape" }, { k: "calls", label: "Calls" }, { k: "last_at", label: "Last" }] },
];
const PEOPLE: Block[] = [
  { id: "sf_use_user_data_io", noun: ["user", "users"], sort: "read_queries", n: 25, keep: (r) => r.row_level === "user" || r.row_level == null, cols: [{ k: "user_name", label: "Who", link: "user" }, { k: "user_type", label: "Kind" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "tables_read", label: "Tables read" }, { k: "tables_written", label: "Written" }, { k: "active_days", label: "Days" }, { k: "last_activity_at", label: "Last seen" }, { k: "top_tables", label: "Most", width: "minmax(180px, 2fr)" }], title: (rows) => `${n1(rows.length, "user")} read or wrote a table` },
  { id: "sf_use_table_readers", noun: ["table and user", "tables and users"], sort: "read_queries", n: 25, cols: [T, { k: "user_name", label: "Who", link: "user" }, { k: "user_type", label: "Kind" }, { k: "role_name", label: "With role", link: "role" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "active_days", label: "Days" }, { k: "last_at", label: "Last" }] },
];
const IDS = [...idsOf(OBJS, CHG, PEOPLE), DAILY, LAST, "sf_use_access_hours", "sf_use_streamlit_access"];

export interface Fall { fqn: string; first: number; last: number; pct: number; uses: number[]; step: string | null }
/** A table's use in its first and last week: at least 20 uses in the first, and the day the use changed most between the two sides. */
export function fallsOf(byTable: Map<string, Map<string, number>>, days: string[]): Fall[] {
  if (days.length < 14) return [];
  const a = days.slice(0, 7), z = days.slice(-7), mean = (v: number[]) => v.reduce((x, y) => x + y, 0) / (v.length || 1);
  return [...byTable].map(([fqn, m]): Fall => {
    const uses = days.map((d) => m.get(d) || 0), first = a.reduce((s, d) => s + (m.get(d) || 0), 0), last = z.reduce((s, d) => s + (m.get(d) || 0), 0);
    let step: string | null = null, best = 0;
    for (let i = 3; i < days.length - 3; i += 1) { const drop = mean(uses.slice(0, i)) - mean(uses.slice(i)); if (drop > best) { best = drop; step = days[i]; } }
    return { fqn, first, last, pct: first ? (100 * (last - first)) / first : 0, uses, step };
  }).filter((f) => f.first >= 20).sort((x, y) => x.pct - y.pct || x.fqn.localeCompare(y.fqn));
}
function useDaily(p: ScreenProps) {
  const r = useAgg(DAILY, p.filters, p.findingsById, ["table_fqn", "usage_date"], "read_queries", ["write_queries"]), dates = datesOf(p.meta, p.filters.window);
  const by = new Map<string, Map<string, number>>(), reads = new Map<string, number>(), writes = new Map<string, number>();
  (r.groups || []).forEach((g) => {
    const t = String(g.key[0]), d = String(g.key[1]).slice(0, 10), rd = numOrZero(g.value), wr = numOrZero(g.also && g.also.write_queries);
    if (!by.has(t)) by.set(t, new Map());
    by.get(t)!.set(d, (by.get(t)!.get(d) || 0) + rd + wr); reads.set(d, (reads.get(d) || 0) + rd); writes.set(d, (writes.get(d) || 0) + wr);
  });
  const days = windowDayList(p.meta, p.filters.window, reads.keys()), full = days.filter((d) => d !== dates.partialDay);
  return { r, days, reads, writes, falls: fallsOf(by, full), full, partial: dates.partialDay, tables: by.size };
}
const LOST = -33;
/** Dark is a busy day of that table, pale a quiet one, empty no use. */
function Rows7({ list, days, goTo }: { list: Fall[]; days: string[]; goTo: ScreenProps["goTo"] }) {
  return (
    <div className="k-tk-act">
      {list.map((f) => { const max = Math.max(1, ...f.uses); return [
        <span key={f.fqn} className="k-ell"><ObjectLink kind="table" id={f.fqn} name={shortName(f.fqn)} goTo={goTo} /></span>,
        <span key={`${f.fqn}d`} className="k-tk-actd" role="img" aria-label={`${shortName(f.fqn)}: ${fmtInt(f.first)} uses in the first week, ${fmtInt(f.last)} in the last`}>{f.uses.map((v, i) => <i key={days[i]} title={`${fmtDayShort(days[i])}: ${fmtInt(v)} uses`} style={{ background: v ? `var(--h${Math.max(1, Math.min(5, Math.ceil((5 * v) / max)))})` : undefined }} />)}</span>,
        <b key={`${f.fqn}p`} className="k-num k-r">{`${f.pct >= 0 ? "+" : "−"}${pct(Math.abs(f.pct))}${f.step ? `, ${fmtDayShort(f.step)}` : ""}`}</b>]; })}
    </div>
  );
}
function Main(p: ScreenProps) {
  const d = useDaily(p), last = useSrcAll(LAST, p.filters, p.findingsById), hrs = useSrc("sf_use_access_hours", p.filters, p.findingsById);
  const lost = d.falls.filter((f) => f.pct <= LOST), step = new Map<string, number>(); lost.forEach((f) => f.step && step.set(f.step, (step.get(f.step) || 0) + 1));
  const day = [...step].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0], sum = (l: string[], m: Map<string, number>) => l.reduce((a, x) => a + (m.get(x) || 0), 0), a = sum(d.full.slice(0, 7), d.reads), z = sum(d.full.slice(-7), d.reads);
  const wnr = (last.rows || []).filter((r) => r.row_level === "object" && r.use_pattern === "written_not_read" && !isOn(r.is_total_row)), g = sumOf(wnr, (r) => num(r.storage_gb));
  const h = !d.r.groups ? missing("The use of tables", d.r.why) : d.full.length < 14 ? say(`${fmtInt(d.tables)} tables were used; the period is too short to compare two weeks.`) : lost.length && day && day[1] >= 2 ? say(B(n1(day[1], "table")), " lost a third or more of their use on ", B(fmtDayShort(day[0])), ".") : lost.length ? say(B(n1(lost.length, "table")), " lost a third or more of their use.") : say("No busy table lost a third of its use.");
  const show = [...lost.slice(0, 5), ...d.falls.filter((f) => f.pct >= 100).slice(-2)].slice(0, 7);
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={d.r.loading || last.loading} h={h}
      facts={<>
        <Fact k={d.full.length >= 14 ? `Reads, last week against the first` : "Reads"} v={a ? `${z >= a ? "+" : "−"}${pct(Math.abs((100 * (z - a)) / a))}` : d.r.groups ? fmtInt(z) : money(null, d.r.why)} n={`${fmtInt(d.tables)} busiest tables`} />
        <Fact k="Written, never read" v={last.rows ? n1(wnr.length, "object") : money(null, last.why)} n={g ? gb(g) : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "rw" })} />
        <Fact k="Hours with the most use" v={hrs.rows ? "see Who, when" : money(null, hrs.why)} n="by weekday and hour, UTC" onClick={() => p.goTo({ tab: TOPIC, subtab: "people" })} />
      </>}
      title={lost.length ? `${fmtInt(lost.length)} of ${fmtInt(d.falls.length)} busy tables lost a third or more; the day each changed most is named` : "Use of the busiest tables, a day"} of="Same day as something else is not proof of a cause" go={<><GoPart p={p} topic={TOPIC} part="rw">Read or written</GoPart> <GoPart p={p} topic="obj-find" part="profile">Open any name</GoPart></>}
      picture={!d.r.groups ? <Gone title="Use is not shown" why={d.r.why} /> : <>
        <DayBars days={d.days.map((x) => ({ day: x, value: d.reads.get(x) ?? null }))} unit="reads of the busiest tables" partial={d.partial} label="Reads a day" height={70} />
        {show.length > 0 && <Rows7 list={show} days={d.full} goTo={p.goTo} />}</>} />
  );
}
const PAT: [string, string, string][] = [["read_and_written", "Read and written", "var(--d1)"], ["written_not_read", "Written, never read", "var(--accent)"], ["read_not_written", "Read, not written", "var(--d2)"], ["no_read_no_write", "Neither", "var(--d3)"]];
function ReadWritten(p: ScreenProps) {
  const s = useSrcAll(LAST, p.filters, p.findingsById), act = useSrc("sf_storage_table_compute_cost", p.filters, p.findingsById), rows = (s.rows || []).filter((r) => r.row_level === "object" && !isOn(r.is_total_row) && PAT.some(([k]) => k === r.use_pattern));
  const cost = new Map((act.rows || []).filter((r) => r.row_level === "table").map((r) => [`${r.database_name}.${r.schema_name}.${r.table_name}`, r])), of = (k: string) => rows.filter((r) => r.use_pattern === k), $ = (l: Row[]) => sumOf(l, (r) => { const c = cost.get(String(r.object_fqn)); return c ? usd(c, "est_storage_usd_month") : null; });
  const un = of("written_not_read");
  return (
    <SubTab p={p} title={s.loading ? "…" : !s.rows ? "Use is not shown" : `${n1(un.length, "object")} are written and never read`}>
      {s.loading ? <LoadingRows rows={4} /> : !s.rows ? <Gone title="Not shown" why={s.why} /> : <>
        <Section title="Every table and view, by how it is used" of="over all the history the export holds"><CxTable ariaLabel="Read or written" noun="groups" cols={[{ label: "Use" }, { label: "Objects", num: true }, { label: "Size", num: true }, { label: "Storage a month", num: true }]} rows={PAT.map(([k, l]) => { const x = of(k), m = $(x), g = sumOf(x, (r) => num(r.storage_gb)); return { key: k, cells: [<b key="l">{l}</b>, fmtInt(x.length), g ? gb(g) : "–", m != null ? cash(m) : "–"], onOpen: () => DrawerBus.open({ id: LAST, col: "use_pattern", val: k, label: l } as any) }; })} /></Section>
        <Section title={`Written, never read: ${fmtInt(un.length)}`} go={<GoPart p={p} topic="obj-cleanup" part="fill">What fills them</GoPart>}><CxTable ariaLabel="Written, never read" noun="objects" n={30} empty="None." cols={[{ label: "Object", width: "minmax(220px, 2fr)" }, { label: "Owner role" }, { label: "Last write" }, { label: "Size", num: true }, { label: "Built on it", num: true }]} rows={[...un].sort((a, b) => (num(b.storage_gb) ?? 0) - (num(a.storage_gb) ?? 0)).map((r) => ({ key: String(r.object_fqn), cells: [<ObjectLink key="o" kind="table" id={String(r.object_fqn)} name={String(r.object_fqn)} goTo={p.goTo} />, r.object_owner || "–", r.last_write_at ? fmtDayShort(String(r.last_write_at).slice(0, 10)) : "–", num(r.storage_gb) ? gb(num(r.storage_gb)!) : "–", r.dependents == null ? "–" : fmtInt(num(r.dependents)!)] }))} /></Section>
      </>}
    </SubTab>
  );
}
const peoplePart = tab("people", "Who, when, tool", PEOPLE), DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function People(p: ScreenProps) {
  const s = useSrc("sf_use_access_hours", p.filters, p.findingsById), r0 = (s.rows || [])[0], keys = r0 ? Object.keys(r0) : [], hk = keys.find((k) => /hour/.test(k)), dk = keys.find((k) => /day_of_week|weekday|dow/.test(k)), vk = keys.find((k) => /^(queries|accesses|query_count|uses|reads|read_queries)$/.test(k));
  const m = new Map<string, number>();
  if (hk && dk && vk) s.rows!.forEach((r) => { const k = `${r[dk]}|${r[hk]}`; m.set(k, (m.get(k) || 0) + numOrZero(r[vk])); });
  const dows = [...new Set([...m.keys()].map((k) => k.split("|")[0]))].sort((a, b) => Number(a) - Number(b));
  return <><peoplePart.View {...p} />{dows.length > 0 && <Section title="When the account is used" of="by weekday and hour, UTC"><HeatGrid rows={dows.map((d) => ({ key: d, label: DOW[Number(d) % 7] || d }))} cols={Array.from({ length: 24 }, (_, i) => ({ key: String(i), label: String(i) }))} value={(r, c) => m.get(`${r}|${c}`) ?? null} fmt={fmtInt} unit="queries" label="Use by weekday and hour" /></Section>}</>;
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "rw", label: "Read or written", View: ReadWritten }, { key: "people", label: "Who, when, tool", View: People }, tab("objs", "Objects", OBJS), tab("chg", "Changes", CHG), explorerPart("names", "One table, one story", "activity", "tables", "Pick a table: who uses it, when and with what"), checksPart(TOPIC, IDS)],
  replaces: { "activity.summary": "main", "activity.tables": "names", "activity.users": "people" },
};
