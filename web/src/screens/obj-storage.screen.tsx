// web/src/screens/obj-storage.screen.tsx -- Objects > Storage: what grew, in which database, and what a byte kept is for (live, old versions,
// Fail-safe, clones, files in stages). Dollars here are per month.
import { fmtDayShort, fmtInt } from "../format";
import { CxBars, CxTable } from "../components/cx";
import { DayBars } from "../components/pics";
import { DrawerBus } from "../components/drawer";
import { numOrZero, useFindingData } from "../components/hooks";
import { LoadingRows, ObjectLink } from "../components/kit";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { srcOf, useSrc } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, byValue, cash, checksPart, idsOf, n1, pct, say, sumOf, tab, totalOf, usd } from "./topic_kit";
import { GONE_BY } from "./obj_parts";
import type { Block, Col } from "./topic_kit";
import { tb } from "./obj_parts";
import { isOn, num } from "./today_data";
import { MixTable, StorageMix, mixOf } from "../components/storage_mix";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "obj-storage", TIB = 1024 ** 4;
const T: Col = { k: "table_fqn", label: "Table", link: "table", width: "minmax(180px, 2fr)" };
const TN: Col = { k: "table_name", label: "Table", link: "table", width: "minmax(160px, 1.6fr)", render: (r) => <span className="k-ob">{`${r.database_name}.${r.schema_name}.${r.table_name}`}</span>, value: (r) => `${r.database_name}.${r.schema_name}.${r.table_name}` };
const bad = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";
const DB: Col = { k: "database_name", label: "Database", link: "database" };
const worth = (rows: Row[], k: string) => sumOf(rows.filter(bad), (r) => usd(r, k));

const WHY: Block[] = [
  { id: "sf_storage_growth_by_database", noun: ["database", "databases"], sort: "growth_bytes", n: 30, pic: (_r, _s, p) => <WhatGrew p={p} />, cols: [DB, { k: "start_bytes", label: "Was" }, { k: "end_bytes", label: "Is" }, { k: "growth_bytes", label: "Grew" }, { k: "table_growth_bytes", label: "Live and Time Travel", help: "Growth of live data, Time Travel and clone bytes. Snowflake's history keeps them as one figure." }, { k: "failsafe_growth_bytes", label: "Fail-safe", help: "Growth of Fail-safe." }, { k: "growth_pct", label: "Change" }, { k: "projected_added_usd_month", label: "Adds a month" }, { k: "est_storage_usd_month", label: "A month now" }, { k: "waste_reason", label: "To know", width: "minmax(200px, 2fr)" }],
    title: (rows) => { const g = rows.filter((r) => (num(r.growth_bytes) ?? 0) > 0), w = [...g].sort(byValue((r) => num(r.growth_bytes)))[0]; return w ? `${n1(g.length, "database")} grew; ${w.database_name} the most: ${tb(num(w.growth_bytes)! / TIB)}` : "No database grew"; } },
];
WHY.push({ id: "sf_storage_table_rows_monthly", noun: ["table and month", "tables and months"], sort: "net_rows", n: 25, cols: [T, { k: "month_start", label: "Month", kind: "day" }, { k: "rows_added", label: "Rows added" }, { k: "rows_removed", label: "Removed" }, { k: "net_rows", label: "Net" }, { k: "active_days", label: "Days" }],
  title: (rows) => { const m = new Map<string, number>(); rows.forEach((r) => m.set(String(r.table_fqn), (m.get(String(r.table_fqn)) || 0) + (num(r.net_rows) ?? 0))); const w = [...m].sort((a, b) => b[1] - a[1])[0]; return w && w[1] > 0 ? `Table ${w[0].split(".").pop()} gained the most rows: ${fmtInt(Math.round(w[1]))}, not bytes` : null; } });
const HIST: Block[] = [
  { id: "sf_storage_time_travel_heavy", noun: ["table", "tables"], sort: "time_travel_bytes", cols: [T, { k: "retention_days", label: "Keeps, days" }, { k: "active_bytes", label: "Live" }, { k: "time_travel_bytes", label: "Old versions" }, { k: "tt_to_active_pct", label: "Of live" }, { k: "est_storage_usd_month", label: "A month" }, { k: "est_saving_usd_month_if_1_day", label: "Saved at 1 day" }, { k: "waste_reason", label: "Why" }],
    title: (rows) => { const tt = sumOf(rows, (r) => num(r.time_travel_bytes)), live = sumOf(rows, (r) => num(r.active_bytes)); return tt != null && live != null ? `${tb(tt / TIB)} of old versions beside ${tb(live / TIB)} of live data, on the listed tables` : null; } },
  { id: "sf_storage_retention_policy", noun: ["database", "databases"], sort: "est_saving_usd_month", cols: [DB, { k: "database_retention_days", label: "Keeps, days" }, { k: "max_table_retention_days", label: "Longest table" }, { k: "over_policy_tables", label: "Tables over the rule" }, { k: "tables_total", label: "Of tables" }, { k: "time_travel_bytes", label: "Old versions" }, { k: "est_saving_usd_month", label: "Saving a month" }, { k: "waste_reason", label: "Why" }] },
];
const FS: Block[] = [{ id: "sf_storage_failsafe_on_staging", noun: ["table", "tables"], sort: "failsafe_bytes", cols: [T, { k: "looks_staging", label: "Looks temporary" }, { k: "active_bytes", label: "Live" }, { k: "failsafe_bytes", label: "Safety copy" }, { k: "failsafe_to_active_ratio", label: "Times the live data", kind: "x" }, { k: "est_saving_usd_month", label: "Saving a month" }, { k: "waste_reason", label: "Why" }],
  title: (rows) => { const t = worth(rows.filter((r) => isOn(r.looks_staging)), "est_saving_usd_month"), m = worth(rows, "est_saving_usd_month"), rest = m ? m - (t || 0) : 0; return m ? `${cash(m)} a month for 7-day safety copies: ${t ? `${cash(t)} of tables that look temporary` : "none of tables that look temporary"}${rest > 0.5 ? `, ${cash(rest)} to check first` : ""}` : "No table pays for a safety copy it does not need"; } }];
const REW: Block[] = [
  { id: "sf_use_table_churn", noun: ["table", "tables"], sort: "churn_x_per_day", cols: [TN, { k: "rows_added", label: "Rows added" }, { k: "rows_removed", label: "Removed" }, { k: "rows_updated", label: "Changed" }, { k: "churn_x_per_day", label: "Rewritten a day", kind: "x" }, { k: "active_gb", label: "Live" }, { k: "time_travel_gb", label: "Old versions" }, { k: "est_history_usd_month", label: "Old versions a month" }] },
  { id: "sf_storage_churn_unread", noun: ["table", "tables"], sort: "est_saving_usd_month", cols: [TN, { k: "rows_changed", label: "Rows changed" }, { k: "read_queries", label: "Reads" }, { k: "churn_gb", label: "Old versions made" }, { k: "active_gb", label: "Live" }, { k: "est_saving_usd_month", label: "Saving a month" }, { k: "waste_reason", label: "Why" }] },
];
const CLN: Block[] = [
  { id: "sf_storage_clone_retained_bytes", noun: ["table", "tables"], sort: "retained_for_clone_bytes", cols: [T, { k: "is_dropped", label: "Dropped" }, { k: "retained_for_clone_bytes", label: "Kept for a clone" }, { k: "live_tables_in_group", label: "Live tables sharing it" }, { k: "est_storage_usd_month", label: "A month" }, { k: "waste_reason", label: "Why" }] },
  { id: "sf_use_unused_clones", noun: ["clone", "clones"], sort: "est_saving_usd_month", cols: [T, { k: "source_table", label: "Clone of" }, { k: "clone_age_days", label: "Age, days" }, { k: "still_written", label: "Still written" }, { k: "own_gb", label: "Its own" }, { k: "est_saving_usd_month", label: "Saving a month" }] },
];
const STAGES: Block[] = [
  { id: "sf_storage_stale_stage_files", noun: ["stage", "stages"], sort: "bytes", cols: [{ k: "stage_full_name", label: "Stage (file area)", link: "object", width: "minmax(180px, 2fr)" }, { k: "stage_type", label: "Kind" }, { k: "bytes", label: "Size" }, { k: "file_count", label: "Files" }, { k: "newest_file_age_days", label: "Newest file, days old" }, { k: "owner_state", label: "Owner" }, { k: "finding", label: "Finding" }, { k: "est_saving_usd_month", label: "Saving a month" }],
    title: (rows) => { const f = rows.filter(bad), m = worth(rows, "est_saving_usd_month"); return f.length && m ? `${n1(f.length, "stage")} keep old files: ${cash(m)} a month` : "No stage keeps old files worth removing"; } },
  { id: "sf_storage_stage_bytes", noun: ["row", "rows"], cols: [{ k: "stage_scope", label: "Stages" }, { k: "start_stage_bytes", label: "Was" }, { k: "end_stage_bytes", label: "Is" }, { k: "growth_bytes", label: "Grew" }, { k: "stage_share_pct", label: "Of all storage" }, { k: "stale_named_stages", label: "Stages not touched" }, { k: "est_storage_usd_month", label: "A month" }, { k: "waste_reason", label: "Why" }] },
];
const EXP: Block[] = [
  { id: "sf_storage_lifecycle_policy_failures", noun: ["rule", "rules"], keyCol: "policy_full_name", cols: [{ k: "policy_full_name", label: "Delete-after rule" }, { k: "table_full_name", label: "Table", link: "table" }, { k: "runs", label: "Runs" }, { k: "failed_runs", label: "Failed" }, { k: "failures_in_a_row", label: "In a row" }, { k: "last_success_time", label: "Last good" }, { k: "rows_expired", label: "Rows removed" }, { k: "finding", label: "Finding" }],
    title: (rows) => { const f = rows.filter(bad); return f.length ? `${fmtInt(f.length)} of ${n1(rows.length, "delete-after rule")} do not run: data is kept past its date` : "Every delete-after rule runs"; } },
  { id: "sf_storage_archive_retrieval", noun: ["row", "rows"], keyCol: "row_label", cols: [{ k: "row_label", label: "Archive" }, { k: "archive_storage_tier", label: "Tier" }, { k: "gb_retrieved", label: "Taken back" }, { k: "archive_cool_gb_now", label: "Cool" }, { k: "archive_cold_gb_now", label: "Cold" }, { k: "est_current_usd_list", label: "Spend" }, { k: "reasons", label: "To know" }] },
  { id: "sf_storage_dropped_not_purged", noun: ["dropped table", "dropped tables"], sort: "est_saving_usd_month", cols: [T, { k: "last_dropped_at", label: "Dropped" }, GONE_BY, { k: "billed_bytes", label: "Still paid" }, { k: "est_storage_usd_month", label: "A month" }, { k: "waste_reason", label: "Why" }] },
];
const BAK: Block[] = [{ id: "sf_storage_backup_snapshot", noun: ["backup set", "backup sets"], sort: "est_upper_usd_month", cols: [{ k: "set_name", label: "Backup set" }, { k: "object_name", label: "Of" }, { k: "policy_name", label: "Rule" }, { k: "backups", label: "Backups" }, { k: "own_bytes", label: "Its own" }, { k: "retained_bytes_upper", label: "Kept, at most" }, { k: "est_storage_usd_month", label: "A month" }, { k: "est_upper_usd_month", label: "At most a month" }, { k: "reasons", label: "To know" }] }];
const OLD: Block[] = [{ id: "sf_storage_schema_sprawl", pic: (_r, _s, p) => <EverySplit p={p} />, noun: ["schema", "schemas"], sort: "total_bytes", cols: [{ k: "schema_fqn", label: "Schema", width: "minmax(180px, 2fr)" }, { k: "schema_owner", label: "Owner", link: "role" }, { k: "base_tables", label: "Tables" }, { k: "empty_tables", label: "Empty" }, { k: "unread_tables", label: "Not read" }, { k: "total_bytes", label: "Size" }, { k: "unread_bytes", label: "Not read" }, { k: "idle_days", label: "Idle days" }, { k: "est_storage_usd_month", label: "A month" }, { k: "waste_reason", label: "Why" }] }];
const IDS = idsOf(WHY, HIST, FS, REW, CLN, STAGES, EXP, BAK, OLD).concat("sf_storage_monthly_by_type");

/** A net growth has databases that shrank in it, so one database is never "of" it. */
export function growthTitle(name: string, most: number, net: number, shrank: number): string {
  const sign = net >= 0 ? "+" : "−";
  return shrank < 0 ? `${name} grew by ${tb(most / TIB)}, the most; others shrank by ${tb(-shrank / TIB)}, ${sign}${tb(Math.abs(net) / TIB)} in all` : `${name} grew by ${tb(most / TIB)}, the most of ${tb(net / TIB)}`;
}
/** What grew: live data with Time Travel against Fail-safe, the last two full months. Snowflake keeps no more history than that split. */
function WhatGrew({ p }: { p: ScreenProps }) {
  const id = "sf_storage_monthly_by_type", st = useFindingData(p.findingsById[id] ? id : null, p.filters.window, p.filters.accountIds, 5000, null, true, ["row_kind:database"]), s = srcOf(id, st, !!p.findingsById[id]);
  if (s.loading) return <LoadingRows rows={3} />;
  if (!s.rows) return <Gone title="What grew is not shown" why={s.why} />;
  const l = monthChange(s.rows);
  if (!l.length) return null;
  const c = (v: number) => (v === 0 ? "0" : `${v > 0 ? "+" : "−"}${tb(Math.abs(v) / TIB)}`);
  return (
    <div className="k-mb"><h3 className="k-tk-h3">{`What grew, ${fmtDayShort(l[0].from)} month to ${fmtDayShort(l[0].to)} month (full months, daily average)`}</h3>
      <CxTable ariaLabel="What grew" noun="databases" n={10} cols={[{ label: "Database" }, { label: "Live data and Time Travel", num: true }, { label: "Fail-safe", num: true }, { label: "Hybrid and archive", num: true }, { label: "In all", num: true }]}
        rows={l.map((x) => ({ key: x.name, cells: [<ObjectLink key="d" kind="database" id={x.name} name={x.name} goTo={p.goTo} />, c(x.table), c(x.failsafe), c(x.other), c(x.table + x.failsafe + x.other)] }))}
        foot="Snowflake's storage history keeps live data, Time Travel and clone bytes as one figure, so the growth cannot be split further. Their split today is in the table below." /></div>
  );
}
/** Change of each database between the last two full months, the largest change first. */
export function monthChange(rows: Row[]): { name: string; table: number; failsafe: number; other: number; from: string; to: string }[] {
  const full = rows.filter((r) => r.row_kind === "database" && !isOn(r.is_partial_month) && r.month_start), months = [...new Set(full.map((r) => String(r.month_start).slice(0, 10)))].sort().slice(-2);
  if (months.length < 2) return [];
  const m = new Map<string, { table: number; failsafe: number; other: number }>();
  full.forEach((r) => {
    const i = months.indexOf(String(r.month_start).slice(0, 10));
    if (i < 0) return;
    const k = String(r.database_name), x = m.get(k) || { table: 0, failsafe: 0, other: 0 }, f = i ? 1 : -1;
    x.table += f * (num(r.table_bytes) ?? 0); x.failsafe += f * (num(r.failsafe_bytes) ?? 0); x.other += f * ((num(r.hybrid_bytes) ?? 0) + (num(r.archive_bytes) ?? 0));
    m.set(k, x);
  });
  const all = (x: { table: number; failsafe: number; other: number }) => Math.abs(x.table + x.failsafe + x.other);
  return [...m].map(([name, x]) => ({ name, ...x, from: months[0], to: months[1] })).filter((x) => x.table || x.failsafe || x.other).sort((a, b) => all(b) - all(a));
}
/** Every database and every schema, each part with its size and its cost a month. */
function EverySplit({ p }: { p: ScreenProps }) {
  const id = "sf_storage_monthly_by_type", st = useFindingData(p.findingsById[id] ? id : null, p.filters.window, p.filters.accountIds, 5000, null, true, ["row_kind:schema"]), s = srcOf(id, st, !!p.findingsById[id]);
  if (s.loading) return <LoadingRows rows={3} />;
  if (!s.rows) return <Gone title="Storage by part is not shown" why={s.why} />;
  const m = mixOf(s.rows, s.disc);
  return (
    <div className="k-mb">
      <h3 className="k-tk-h3">Databases: what each part costs a month</h3><div className="k-mb"><MixTable p={p} rows={m.dbs} noun="databases" /></div>
      <h3 className="k-tk-h3">Schemas: what each part costs a month</h3><MixTable p={p} rows={m.schemas} noun="schemas" />
    </div>
  );
}
/** What the storage is made of: the account, the largest databases and schemas, each in its four parts. */
const StorageMixBox = (p: ScreenProps) => <StorageMix {...({ filters: p.filters, findings: p.findings, findingsById: p.findingsById, meta: p.meta || {}, goTo: p.goTo, area: "storage", subtab: "summary", allFindingsIndex: p.findingsById, dims: {} } as any)} />;
function Main(p: ScreenProps) {
  const f = p.filters, by = p.findingsById;
  const g = useSrc("sf_storage_growth_by_database", f, by), st = useSrc("sf_storage_stage_bytes", f, by), tt = useSrc("sf_storage_time_travel_heavy", f, by);
  const rows = [...(g.rows || [])].sort(byValue((r) => num(r.growth_bytes))), start = totalOf(g, (r) => num(r.start_bytes)), end = totalOf(g, (r) => num(r.end_bytes)), grew = totalOf(g, (r) => num(r.growth_bytes)), add = totalOf(g, (r) => usd(r, "projected_added_usd_month"));
  // What the growth already costs: the price a byte has now, times the bytes that came.
  const now$ = totalOf(g, (r) => usd(r, "est_storage_usd_month")), grow$ = now$ != null && end && grew != null ? (now$ * grew) / end : null;
  const top = rows[0], topG = top ? num(top.growth_bytes) ?? 0 : 0, s0 = (st.rows || [])[0], hist = totalOf(tt, (r) => num(r.time_travel_bytes)), live = totalOf(tt, (r) => num(r.active_bytes));
  const up = grew != null && start != null && grew > 0.02 * start;
  const h = end == null || start == null ? missing("Stored data", g.why || "the list is cut") : up ? say("Stored data grew from ", B(tb(start / TIB)), " to ", B(tb(end / TIB)), ...(grow$ ? [": ", B(cash(grow$)), " more each month"] : []), ".") : say("Stored data is ", B(tb(end / TIB)), ", about the same as before.");
  const shown = rows.filter((r) => (num(r.growth_bytes) ?? 0) > 0).slice(0, 6), rest = rows.filter((r) => !shown.includes(r)), restG = rest.reduce((a, r) => a + (num(r.growth_bytes) ?? 0), 0), max = Math.max(1, ...shown.map((r) => num(r.growth_bytes)!), numOrZero(s0 && s0.growth_bytes));
  const per = (b: number) => (now$ != null && end ? cash((now$ * b) / end) : "–");
  const bar = (v: number, hot: boolean, t: string) => <span className="k-tk-segbar"><i style={{ width: `${(70 * Math.max(0, v)) / max}%`, background: hot ? "var(--accent)" : undefined }} /><b className="k-num">{t}</b></span>;
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={g.loading || st.loading || tt.loading} h={h} rule="money first, per month; then the rules that do not run. Not added up: the same bytes can be in two rows."
      facts={<>
        <Fact k={top ? `Database ${top.database_name}` : "Largest growth"} v={top && topG > 0 ? `+${tb(topG / TIB)}` : g.rows ? "no growth" : money(null, g.why)} n={top && topG > 0 ? `+${per(topG)} a month` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "why" })} />
        <Fact k="Files in stages, counted apart" v={s0 ? `${tb(numOrZero(s0.start_stage_bytes) / TIB)} to ${tb(numOrZero(s0.end_stage_bytes) / TIB)}` : money(null, st.why)} n={s0 && usd(s0, "est_storage_usd_month") != null ? `${cash(usd(s0, "est_storage_usd_month")!)} a month in all` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "stages" })} />
        <Fact k="Old versions, not live data" v={hist != null && live != null ? `${tb(hist / TIB)} beside ${tb(live / TIB)}` : money(null, tt.why || "the list is cut")} n={tt.rows ? `${n1(tt.rows.length, "table")} with the most` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "hist" })} />
      </>}
      title={top && grew && topG > 0 ? growthTitle(String(top.database_name), topG, grew, rows.reduce((a, r) => a + Math.min(0, num(r.growth_bytes) ?? 0), 0)) : topG > 0 ? `${top.database_name} grew by ${tb(topG / TIB)}, the most` : "No database grew"} go={<GoPart p={p} topic={TOPIC} part="why">Why it grew</GoPart>}
      picture={<><div className="k-oldblock">{StorageMixBox(p)}</div>{!g.rows ? <Gone title="Growth is not shown" why={g.why} /> : (
        <CxTable ariaLabel="Growth by database" noun="databases" cols={[{ label: "Database" }, { label: "Grew in this period", width: "minmax(320px, 3fr)" }, { label: "A month, for that", num: true }]}
          rows={[...shown.map((r, i) => ({ key: String(r.database_name), onOpen: () => DrawerBus.open({ id: "sf_storage_growth_by_database", col: "database_name", val: String(r.database_name) } as any), cells: [<ObjectLink key="d" kind="database" id={String(r.database_name)} name={String(r.database_name)} goTo={p.goTo} />, bar(num(r.growth_bytes)!, i === 0, `+${tb(num(r.growth_bytes)! / TIB)}${num(r.growth_pct) != null ? `, +${pct(num(r.growth_pct)!)}` : ", new"}${num(r.failsafe_growth_bytes) ? `, Fail-safe ${num(r.failsafe_growth_bytes)! > 0 ? "+" : "−"}${tb(Math.abs(num(r.failsafe_growth_bytes)!) / TIB)} of it` : ""}`), `+${per(num(r.growth_bytes)!)}`] })),
            ...(rest.length ? [{ key: "rest", cells: [<span key="r" className="k-mut">{`other ${fmtInt(rest.length)}`}</span>, `${restG >= 0 ? "+" : "−"}${tb(Math.abs(restG) / TIB)}`, `${restG >= 0 ? "+" : "−"}${per(Math.abs(restG))}`] }] : []),
            ...(s0 ? [{ key: "stages", cells: ["Files in stages", bar(numOrZero(s0.growth_bytes), false, `${numOrZero(s0.growth_bytes) >= 0 ? "+" : "−"}${tb(Math.abs(numOrZero(s0.growth_bytes)) / TIB)}`), usd(s0, "est_storage_usd_month") != null ? `${cash(usd(s0, "est_storage_usd_month")!)} in all` : "–"] }] : [])]}
          foot={add != null ? `At the same pace another ${cash(add)} a month in 30 days.` : undefined} />)}</>} />
  );
}
function Months(p: ScreenProps) {
  const s = useSrc("sf_storage_monthly_by_type", p.filters, p.findingsById), rows = (s.rows || []).filter((r) => r.row_kind === "account").sort((a, b) => String(a.month_start).localeCompare(String(b.month_start)));
  const a = rows[0], z = rows[rows.length - 1], KINDS: [string, string, string][] = [["active_bytes", "live", "var(--d1)"], ["time_travel_bytes", "old versions", "var(--d2)"], ["failsafe_bytes", "safety copy", "var(--d3)"], ["retained_for_clone_bytes", "kept for a clone", "var(--accent)"], ["stage_bytes", "files in stages", "var(--h3)"]];
  return (
    <SubTab p={p} title={s.loading ? "…" : a && z && a !== z ? `From ${tb(numOrZero(a.total_bytes) / TIB)} to ${tb(numOrZero(z.total_bytes) / TIB)} in ${fmtInt(rows.length)} months` : "Storage by month"}>
      {!s.rows ? !s.loading && <Gone title="Not shown" why={s.why} /> : <>
        <Section title="All storage, a month"><DayBars days={rows.map((r) => ({ day: String(r.month_start).slice(0, 10), value: num(r.total_tb) }))} fmt={tb} unit="average of the month" partial={z && z.is_partial_month ? String(z.month_start).slice(0, 10) : null} label="Storage by month" /></Section>
        <Section title="What the latest month is made of">{z && <CxBars ariaLabel="Storage by kind" layout="grid" items={KINDS.map(([k, l]) => ({ key: k, label: l, value: numOrZero(z[k]), valueText: tb(numOrZero(z[k]) / TIB), share: numOrZero(z.total_bytes) ? pct((100 * numOrZero(z[k])) / numOrZero(z.total_bytes)) : undefined })).filter((x) => x.value > 0)} foot={z.is_partial_month ? `${fmtDayShort(String(z.month_start).slice(0, 10))} on: a month not over yet.` : undefined} />}</Section>
      </>}
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, tab("why", "Why it grew", WHY), { key: "months", label: "13 months", View: Months }, tab("made", "By database & schema", OLD), tab("hist", "Old versions", HIST), tab("fs", "Fail-safe", FS), tab("rew", "Rewritten", REW), tab("cln", "Clones", CLN), tab("stages", "Stages", STAGES), tab("exp", "Expiry", EXP), tab("bak", "Backups", BAK), checksPart(TOPIC, IDS)],
  replaces: { "storage.summary": "main", "storage.growth": "why", "storage.retention": "hist", "storage.backups": "bak" },
};
