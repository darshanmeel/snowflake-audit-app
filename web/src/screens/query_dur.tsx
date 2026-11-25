// web/src/screens/query_dur.tsx -- Performance > Queries > How long: queries by how long they took, per day, warehouse, user, role and kind.
import React from "react";
import { fmtDayShort, fmtInt, plainText } from "../format";
import { CxTable } from "../components/cx";
import { LoadingRows, ObjectLink } from "../components/kit";
import { HeatGrid, StackDays } from "../components/pics";
import { numOrZero } from "../components/hooks";
import { Gone } from "./cost_kit";
import { Seg } from "./look_parts";
import { datesOf, useAgg, windowDayList } from "./totals";
import { Section, SubTab, hrs, n1 } from "./topic_kit";
import type { ScreenProps } from "./registry";
import type { Row } from "../types";

export const DUR = "sf_query_duration_daily";
const BANDS = ["m5_to_15", "m15_to_30", "m30_to_60", "over_60m"] as const;
const ALSO = [...BANDS, "elapsed_h", "mostly_waited", "failed_queries"];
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
const cellsOf = (d: Dur) => [fmtInt(d.queries), fmtInt(d.queries - from(d, "5")), ...MINS.map(([k]) => (from(d, k) ? fmtInt(from(d, k)) : "0")), hrs(d.h), d.waited ? fmtInt(d.waited) : "0", d.failed ? fmtInt(d.failed) : "0"];
const COLS = ["Queries", "Under 5 min", "5 min +", "15 min +", "30 min +", "1 hour +", "Time in all", "Mostly waited", "Failed"].map((label) => ({ label, num: true }));

const Plain = ({ title, children }: { p: ScreenProps; title: React.ReactNode; children: React.ReactNode }) => <Section title={title}>{children}</Section>;
/** The sub-tab; on a warehouse's own page (`only`) the same for that warehouse. */
export function Durations({ only, ...p }: ScreenProps & { only?: string }) {
  const bys = only ? BYS.slice(1) : BYS;
  const [by, setBy] = React.useState<By>(bys[0][0]), [pick, setWh] = React.useState(""), wh = only || pick, [kind, setKind] = React.useState(""), [min, setMin] = React.useState<Min>("30");
  const a = useAgg(DUR, p.filters, p.findingsById, [by === "warehouse_name" ? "account_id" : by, "warehouse_name", "work_kind"], "queries", ALSO);
  const d = useAgg(DUR, p.filters, p.findingsById, ["usage_date", "warehouse_name", "work_kind"], "queries", ALSO), dates = datesOf(p.meta, p.filters.window);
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
    <Shell p={p} title={`${fmtInt(from(all, "60"))} of ${n1(all.queries, "query", "queries")} ran an hour or more, ${fmtInt(from(all, "30"))} 30 minutes or more, ${fmtInt(from(all, "5"))} 5 minutes or more${scope ? ` (${scope})` : ""}`}>
      <div className="k-mb" style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
        {!only && <select className="ax-input" aria-label="Warehouse" value={wh} onChange={(e) => setWh(e.target.value)}><option value="">All warehouses</option>{whs.map((x) => <option key={x}>{x}</option>)}</select>}
        <select className="ax-input" aria-label="Kind of work" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">All kinds of work</option>{kinds.map((x) => <option key={x}>{x}</option>)}</select>
        <span className="k-xs k-mut">{`Time from submit to end, waiting included. A query over an hour is in every "+" column before it.${d.truncatedAt != null ? " The list is cut: the counts are at least these." : ""}`}</span>
      </div>
      <Section title="Queries of 5 minutes and more, a day">
        <StackDays days={days} fmt={fmtInt} partial={dates.partialDay} label="Long queries a day" series={BANDS.map((b, i) => ({ key: b, label: ["5 to 15 min", "15 to 30 min", "30 to 60 min", "over 1 hour"][i], color: ["var(--d3)", "var(--d2)", "var(--start)", "var(--crit)"][i], values: days.map((x) => (perDay.has(x) ? perDay.get(x)!.bands[i] : 0)) }))} />
      </Section>
      <Section title={`By ${label[1].toLowerCase()}`}>
        <div className="k-mb"><Seg label="Break down by" value={by} options={bys.map(([k, t]): [By, string] => [k, t])} onPick={setBy} /></div>
        {a.loading ? <LoadingRows rows={4} /> : !a.groups ? <Gone title="Not shown" why={a.why} /> : <CxTable ariaLabel={`Queries by how long they ran, by ${label[1].toLowerCase()}`} noun="rows" n={15} minWidth={860} cols={[{ label: label[1], width: "minmax(180px, 2fr)" }, ...COLS]}
          rows={list.map(([k, x]) => ({ key: k || "-", cells: [k && label[2] ? <ObjectLink key="n" kind={label[2]} id={k} name={k} goTo={p.goTo} /> : k || "not recorded", ...cellsOf(x)] }))} />}
      </Section>
      {!only && <Section title={first ? `${first[0]} has the most of ${word} and more: ${fmtInt(from(first[1], min))}` : `No query ran ${word} or more`}>
        <div className="k-mb"><Seg label="Ran at least" value={min} options={MINS} onPick={setMin} /></div>
        {first && <HeatGrid label={`Queries of ${word} and more, by warehouse and day`} unit="queries" fmt={fmtInt} showValue={days.length <= 14} rows={top.slice(0, 20).map(([k]) => ({ key: k, label: <ObjectLink kind="warehouse" id={k} name={k} goTo={p.goTo} /> }))} cols={days.map((x) => ({ key: x, label: String(Number(x.slice(8, 10))) }))} value={(r, c) => (grid.has(`${r}|${c}`) ? from(grid.get(`${r}|${c}`)!, min) : 0)} />}
        {top.length > 20 && <p className="k-xs k-mut">{`${fmtInt(top.length - 20)} more warehouses: choose one above.`}</p>}
      </Section>}
      <Section title="Day by day">
        <CxTable ariaLabel="Queries by how long they ran, by day" noun="days" n={10} minWidth={860} cols={[{ label: "Day", width: "minmax(120px, 1fr)" }, ...COLS]}
          rows={[...days].reverse().map((x) => ({ key: x, cells: [`${fmtDayShort(x)}${x === dates.partialDay ? " (partial)" : ""}`, ...cellsOf(perDay.get(x) || { queries: 0, bands: [0, 0, 0, 0], h: 0, waited: 0, failed: 0 })] }))} />
      </Section>
    </Shell>
  );
}
