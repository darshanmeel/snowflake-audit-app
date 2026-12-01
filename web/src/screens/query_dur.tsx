// web/src/screens/query_dur.tsx -- Performance > Queries > How long: queries by how long they took, per day, warehouse, user, role and kind.
import { Names, useNames } from "../components/names";
import React from "react";
import { fmtDayShort, fmtInt, plainText } from "../format";
import { CxTable } from "../components/cx";
import { LoadingRows, ObjectLink } from "../components/kit";
import { HeatGrid, StackDays } from "../components/pics";
import { numOrZero, useFindingData } from "../components/hooks";
import { openProfile } from "../components/profile";
import { shapeNameOf, useShapeNames } from "../components/shapes";
import { Gone } from "./cost_kit";
import { Seg } from "./look_parts";
import { datesOf, srcOf, useAgg, windowDayList } from "./totals";
import { Section, SubTab, cash, gb, hrs, n1, secs, usd } from "./topic_kit";
import type { ScreenProps } from "./registry";
import type { Row } from "../types";

/** The totals and charts; the split by user and role has its own, larger check. */
// One check: per user rows, and per warehouse rows marked as total rows (never cut).
export const DUR = "sf_query_duration_daily", WHO = "sf_query_duration_daily", LIST = "sf_query_long_list";
const BANDS = ["m5_to_15", "m15_to_30", "m30_to_60", "over_60m"] as const;
export const ALSO = [...BANDS, "elapsed_h", "mostly_waited", "failed_queries"];
type Min = "5" | "15" | "30" | "60";
const FROM: Record<Min, number> = { "5": 0, "15": 1, "30": 2, "60": 3 };
const MINS: [Min, string][] = [["5", "5 min and more"], ["15", "15 min"], ["30", "30 min"], ["60", "1 hour"]];
type By = "warehouse_name" | "user_name" | "role_name" | "work_kind";
const BYS: [By, string, string][] = [["warehouse_name", "Warehouse", "warehouse"], ["user_name", "User", "user"], ["role_name", "Role", "role"], ["work_kind", "Kind of work", ""]];

export interface Dur { queries: number; bands: number[]; h: number; waited: number; failed: number }
/** Groups added up by one of their keys. */
export function durBy(groups: Row[], key: (g: Row) => string): Map<string, Dur> {
  const m = new Map<string, Dur>();
  groups.forEach((g) => {
    const a = g.also || {}, d = m.get(key(g)) || { queries: 0, bands: [0, 0, 0, 0], h: 0, waited: 0, failed: 0 };
    d.queries += numOrZero(g.value); BANDS.forEach((b, i) => { d.bands[i] += numOrZero(a[b]); });
    d.h += numOrZero(a.elapsed_h); d.waited += numOrZero(a.mostly_waited); d.failed += numOrZero(a.failed_queries);
    m.set(key(g), d);
  });
  return m;
}
/** The queries that took `min` minutes or more. */
export const from = (d: Dur, min: Min): number => d.bands.slice(FROM[min]).reduce((a, x) => a + x, 0);
/** Which long queries the list shows. */
interface Pick { min: Min; by?: By; key?: string; day?: string; wh?: string }
const cellsOf = (d: Dur, open?: (m: Min) => void) => [fmtInt(d.queries), fmtInt(d.queries - from(d, "5")), ...MINS.map(([k]) => (!from(d, k) ? "0" : open ? <button key={k} type="button" className="k-textlink" title="Show these queries" onClick={() => open(k)}>{fmtInt(from(d, k))}</button> : fmtInt(from(d, k)))), hrs(d.h), d.waited ? fmtInt(d.waited) : "0", d.failed ? fmtInt(d.failed) : "0"];
const COLS = ["Queries", "Under 5 min", "5 min +", "15 min +", "30 min +", "1 hour +", "Time in all", "Mostly waited", "Failed"].map((label) => ({ label, num: true }));

const SHOW = 5000;
const Q_COLS = [{ label: "Started (UTC)", width: "minmax(84px, .8fr)" }, { label: "Query id", width: "minmax(130px, 1.1fr)" }, { label: "Query pattern", width: "minmax(120px, 1.4fr)" }, { label: "User", width: "minmax(110px, 1fr)" }, { label: "Warehouse", width: "minmax(110px, 1fr)" }, { label: "Kind" }, { label: "Took", num: true }, { label: "Ran", num: true }, { label: "Waited", num: true }, { label: "Compiled", num: true }, { label: "Read", num: true }, { label: "Spilled", num: true }, { label: "Spend", num: true }, { label: "Result" }];
/** The query id, a link to the query in Snowsight where the export knows the organization and the account. */
function QueryId({ id }: { id: string }) {
  const base = Names.getSnowsightBase();
  return base ? <a href={`${base}/#/compute/history/queries/${encodeURIComponent(id)}/detail`} target="_blank" rel="noreferrer" title={`Open ${id} in Snowsight`}><code>{`${id.slice(0, 8)}…${id.slice(-4)}`}</code> ↗</a> : <code>{id}</code>;
}
/** The queries behind a count, the longest first. Their text is in Snowsight, by the query id. */
function LongList({ p, pick, wh, kind, onAll, jump }: { p: ScreenProps; pick: Pick; wh: string; kind: string; onAll?: () => void; jump: boolean }) {
  const box = React.useRef<HTMLDivElement>(null), at = JSON.stringify(pick);
  React.useEffect(() => { if (jump) box.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [at, jump]);
  const present = !!p.findingsById[LIST], w = pick.wh || (pick.by === "warehouse_name" ? pick.key : "") || wh;
  // The server takes one column to match, so it gets the narrowest; the rest is left out here.
  const match = pick.by && pick.by !== "warehouse_name" && pick.key ? [`${pick.by}:${pick.key}`] : w ? [`warehouse_name:${w}`] : pick.day ? [`usage_date:${pick.day}`] : null;
  const st = useFindingData(present ? LIST : null, p.filters.window, p.filters.accountIds, SHOW, null, false, match), s = srcOf(LIST, st, present);
  useShapeNames(p.filters.window, p.filters.accountIds);
  useNames();
  const word = MINS.find(([k]) => k === pick.min)![1].replace(" and more", "");
  const rows = (s.rows || []).filter((r) => numOrZero(r.elapsed_s) >= Number(pick.min) * 60 && (!w || r.warehouse_name === w) && (!kind || r.work_kind === kind) && (!pick.day || String(r.usage_date).slice(0, 10) === pick.day) && (!pick.by || !pick.key || String(r[pick.by] ?? "") === pick.key)).sort((x, y) => numOrZero(y.elapsed_s) - numOrZero(x.elapsed_s));
  const of = [pick.by && pick.key, pick.wh && `on ${pick.wh}`, pick.day && fmtDayShort(pick.day), kind && plainText(kind)].filter(Boolean).join(", ");
  return (
    <div ref={box}>
      <Section title={s.loading ? "…" : !s.rows ? "The queries one by one are not shown" : `${n1(rows.length, "query", "queries")} of ${word} and more${of ? `: ${of}` : ""}`} go={onAll ? <button type="button" className="k-textlink" onClick={onAll}>All of them</button> : undefined}>
        <p className="k-sm k-mut k-mb">{`The longest first. ${Names.getSnowsightBase() ? "The query id opens the query in Snowsight, with its text and profile" : "Paste the query id into Snowsight, Query History, to see its text and profile"}. Snowsight keeps them 14 days, and your role must be allowed to see the query.`}</p>
        {s.loading ? <LoadingRows rows={4} /> : !s.rows ? <Gone title="Not shown" why={s.why} /> : <CxTable ariaLabel="Long queries" noun="queries" n={15} minWidth={1120} cols={Q_COLS}
          rows={rows.slice(0, 500).map((r) => ({ key: String(r.query_id), cells: [String(r.start_time).slice(0, 16).replace("T", " "), <QueryId key="i" id={String(r.query_id)} />,
            r.query_parameterized_hash ? <button key="q" type="button" className="k-textlink" onClick={() => openProfile(p.goTo, "shape", String(r.query_parameterized_hash))}>{shapeNameOf(String(r.query_parameterized_hash), r, p.filters.window).name}</button> : "–",
            r.user_name ? <ObjectLink key="u" kind="user" id={String(r.user_name)} name={String(r.user_name)} goTo={p.goTo} /> : "not recorded", <ObjectLink key="w" kind="warehouse" id={String(r.warehouse_name)} name={String(r.warehouse_name)} goTo={p.goTo} />,
            String(r.work_kind), <b key="t">{secs(numOrZero(r.elapsed_s))}</b>, secs(numOrZero(r.execution_s)), secs(numOrZero(r.queued_s) + numOrZero(r.start_s) + numOrZero(r.blocked_s)), secs(numOrZero(r.compile_s)),
            gb(numOrZero(r.scanned_gb)), numOrZero(r.spilled_gb) ? gb(numOrZero(r.spilled_gb)) : "0", usd(r, "est_usd_list") == null ? "–" : cash(usd(r, "est_usd_list")!), String(r.execution_status || "").toUpperCase() === "SUCCESS" ? "ok" : `${plainText(String(r.execution_status || "failed").toLowerCase())}${r.error_code ? ` ${r.error_code}` : ""}`] }))} empty={`No query of ${word} and more here.`} />}
        {rows.length > 500 && <p className="k-xs k-mut">{`The 500 longest of ${fmtInt(rows.length)}.`}</p>}
        {s.cut && <p className="k-xs k-mut">{`The list reads the ${fmtInt(SHOW)} longest; pick a warehouse, a user or a day for the rest.`}</p>}
      </Section>
    </div>
  );
}

const Plain = ({ title, children }: { p: ScreenProps; title: React.ReactNode; children: React.ReactNode }) => <Section title={title}>{children}</Section>;
/** The sub-tab; on a warehouse's own page (`only`) the same for that warehouse. */
export function Durations({ only, ...p }: ScreenProps & { only?: string }) {
  const bys = only ? BYS.slice(1) : BYS;
  const [by, setBy] = React.useState<By>(bys[0][0]), [pick, setWh] = React.useState(""), wh = only || pick, [kind, setKind] = React.useState(""), [min, setMin] = React.useState<Min>("30"), [shown, setShown] = React.useState<Pick | null>(null);
  const perUser = by === "user_name" || by === "role_name";
  const a = useAgg(WHO, p.filters, p.findingsById, [by === "warehouse_name" ? "account_id" : by, "warehouse_name", "work_kind"], "queries", ALSO, "sum", !perUser);
  const d = useAgg(DUR, p.filters, p.findingsById, ["usage_date", "warehouse_name", "work_kind"], "queries", ALSO, "sum", true), dates = datesOf(p.meta, p.filters.window);
  const Shell = only ? Plain : SubTab;
  if (d.loading) return <Shell p={p} title="…"><LoadingRows rows={5} /></Shell>;
  if (!d.groups) return <Shell p={p} title="How long queries ran is not shown"><Gone title="Not shown" why={d.why} /></Shell>;
  const at = (g: Row, i: number) => String(g.key[i] ?? ""), kept = (g: Row) => (!wh || at(g, 1) === wh) && (!kind || at(g, 2) === kind);
  const whs = [...new Set(d.groups.map((g) => at(g, 1)))].sort(), kinds = [...new Set(d.groups.map((g) => at(g, 2)))].sort(), dayG = d.groups.filter(kept);
  const all = [...durBy(dayG, () => "all").values()][0] || { queries: 0, bands: [0, 0, 0, 0], h: 0, waited: 0, failed: 0 };
  const perDay = durBy(dayG, (g) => at(g, 0).slice(0, 10)), days = windowDayList(p.meta, p.filters.window, perDay.keys());
  const grid = durBy(dayG, (g) => `${at(g, 1)}|${at(g, 0).slice(0, 10)}`), perWh = durBy(dayG, (g) => at(g, 1));
  const top = [...perWh].filter(([, x]) => from(x, min)).sort((x, y) => from(y[1], min) - from(x[1], min));
  const list = [...durBy((a.groups || []).filter(kept), (g) => (by === "warehouse_name" ? at(g, 1) : at(g, 0)))].sort((x, y) => from(y[1], "30") - from(x[1], "30") || from(y[1], "5") - from(x[1], "5") || y[1].queries - x[1].queries);
  const word = MINS.find(([k]) => k === min)![1].replace(" and more", ""), label = BYS.find(([k]) => k === by)!, first = top[0];
  const scope = [wh && !only && `on ${wh}`, kind && plainText(kind)].filter(Boolean).join(", ");
  return (
    <Shell p={p} title={`${fmtInt(from(all, "60"))} of ${n1(all.queries, "query", "queries")} ran an hour or more; ${fmtInt(from(all, "30"))} ran 30 minutes or more and ${fmtInt(from(all, "5"))} ran 5 minutes or more${scope ? ` (${scope})` : ""}`}>
      <div className="k-mb" style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
        {!only && <select className="ax-input" aria-label="Warehouse" value={wh} onChange={(e) => setWh(e.target.value)}><option value="">All warehouses</option>{whs.map((x) => <option key={x}>{x}</option>)}</select>}
        <select className="ax-input" aria-label="Kind of work" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">All kinds of work</option>{kinds.map((x) => <option key={x}>{x}</option>)}</select>
        <span className="k-xs k-mut">{`Time from submit to end, waiting included. A query over an hour is in every "+" column before it.`}</span>
      </div>
      <Section title="Queries of 5 minutes and more, a day">
        <StackDays days={days} fmt={fmtInt} partial={dates.partialDay} label="Long queries a day" series={BANDS.map((b, i) => ({ key: b, label: ["5 to 15 min", "15 to 30 min", "30 to 60 min", "over 1 hour"][i], color: ["var(--d3)", "var(--d2)", "var(--start)", "var(--crit)"][i], values: days.map((x) => (perDay.has(x) ? perDay.get(x)!.bands[i] : 0)) }))} />
      </Section>
      <Section title={`By ${label[1].toLowerCase()}`}>
        {a.truncatedAt != null && <p className="k-xs k-mut k-mb">This split is cut in the export: its counts are at least these. The totals above are whole.</p>}
        <div className="k-mb"><Seg label="Break down by" value={by} options={bys.map(([k, t]): [By, string] => [k, t])} onPick={setBy} /></div>
        {a.loading ? <LoadingRows rows={4} /> : !a.groups ? <Gone title="Not shown" why={a.why} /> : <CxTable ariaLabel={`Queries by how long they ran, by ${label[1].toLowerCase()}`} noun="rows" n={15} minWidth={860} cols={[{ label: label[1], width: "minmax(180px, 2fr)" }, ...COLS]}
          rows={list.map(([k, x]) => ({ key: k || "-", cells: [k && label[2] ? <ObjectLink key="n" kind={label[2]} id={k} name={k} goTo={p.goTo} /> : k || "not recorded", ...cellsOf(x, (m) => setShown({ min: m, by, key: k }))] }))} />}
      </Section>
      {!only && <Section title={first ? `${first[0]} has the most of ${word} and more: ${fmtInt(from(first[1], min))}` : `No query ran ${word} or more`}>
        <div className="k-mb"><Seg label="Ran at least" value={min} options={MINS} onPick={setMin} /></div>
        {first && <HeatGrid label={`Queries of ${word} and more, by warehouse and day`} unit="queries" fmt={fmtInt} showValue={days.length <= 14} rows={top.slice(0, 20).map(([k]) => ({ key: k, label: <ObjectLink kind="warehouse" id={k} name={k} goTo={p.goTo} /> }))} cols={days.map((x) => ({ key: x, label: String(Number(x.slice(8, 10))) }))} value={(r, c) => (grid.has(`${r}|${c}`) ? from(grid.get(`${r}|${c}`)!, min) : 0)} onPick={(r, c) => setShown({ min, wh: r, day: c })} />}
        {top.length > 20 && <p className="k-xs k-mut">{`${fmtInt(top.length - 20)} more warehouses: choose one above.`}</p>}
      </Section>}
      <LongList p={p} pick={shown || { min }} wh={wh} kind={kind} onAll={shown ? () => setShown(null) : undefined} jump={!!shown} />
      <Section title="Day by day">
        <CxTable ariaLabel="Queries by how long they ran, by day" noun="days" n={10} minWidth={860} cols={[{ label: "Day", width: "minmax(120px, 1fr)" }, ...COLS]}
          rows={[...days].reverse().map((x) => ({ key: x, cells: [`${fmtDayShort(x)}${x === dates.partialDay ? " (partial)" : ""}`, ...cellsOf(perDay.get(x) || { queries: 0, bands: [0, 0, 0, 0], h: 0, waited: 0, failed: 0 }, (m) => setShown({ min: m, day: x }))] }))} />
      </Section>
    </Shell>
  );
}
