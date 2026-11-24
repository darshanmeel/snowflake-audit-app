// web/src/components/check_picture.tsx -- one picture per check. The design names a wish (check_visual.ts);
// the check's own columns decide what can be drawn, so a check nobody drew still gets its picture. Every
// figure is summed on the server over all rows, or read from its largest rows and then not summed at all.
import React from "react";
import { Api } from "../api";
import { fmtInt, fmtMoney } from "../format";
import { CHECK_VISUAL } from "./check_visual";
import type { Picture } from "./check_visual";
import { CxBars } from "./cx";
import { HeatGrid, ChangeBars, DayBars, Linked, WaitBars } from "./pics";
import type { DayValue } from "./pics";
import { aggModeFor } from "./columns";
import type { ApiColumn, PlannedColumn } from "./columns";
import { groupsToRows, useFindingAgg } from "./hooks";
import { LoadingBars, Take } from "./kit";
import { resolveName } from "./names";
import { cellRefKind, metricValueText } from "./finding_detail";
import { costServiceWords } from "./ap_cost";
import type { ColumnPlan } from "./finding_detail";
import { windowSpan } from "./overview_tile";
import type { Filters, Meta, Row } from "../types";

const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
export const nameOfCell = (col: string, kind: string | null | undefined, v: unknown): string => {
  if (v == null || v === "") return "not recorded";
  if (col === "billing_origin_product") return costServiceWords(String(v));
  const ref = cellRefKind(col, kind);
  return (ref && resolveName(ref, null, v)) || String(v);
};

/** The check's column of days: one row a day, not a first or last date. */
export const dayColumnOf = (cols: { name: string }[]) => (cols.find((c) => /^(day|usage_date|run_date|event_date|login_date|access_date)$/i.test(c.name)) || { name: null }).name;
const PAIRS: [string, string, string, string][] = [
  ["source_fqn", "target_fqn", "source", "target"], ["procedure_name", "table_fqn", "procedure", "table"], ["grantee", "securable", "who", "object"],
  ["role_name", "table_fqn", "role", "table"], ["grantee_name", "role", "who", "role"], ["source_region", "target_region", "from region", "to region"],
];
interface ChangePair { before: string; now: string }
/** A before column and its now column, of an amount, a share or a time: est_previous_x / est_current_x, or prev_x / x. */
export function changePairOf(cols: { name: string }[]): ChangePair | null {
  const names = new Set(cols.filter((c) => !c.name.endsWith("_disc")).map((c) => c.name));
  for (const n of names) {
    for (const [from, to] of [["previous", "current"], ["before", "after"], ["prev_", ""], ["last_month", "projected"]] as const) {
      if (!n.includes(from)) continue;
      const now = n.replace(from, to);
      // Counts of days or runs behind a figure are its size, not its change.
      if (now !== n && names.has(now) && !/(^|_)(days|runs|count|samples?)(_|$)/.test(now)) return { before: n, now };
    }
  }
  return null;
}
interface WaitCols { by: string; div: number; lock?: string; full?: string; start?: string; compile?: string }
/** Columns of waiting time with one unit (ms or s); needs a warehouse and at least one kind of wait. */
export function waitColsOf(cols: { name: string }[]): WaitCols | null {
  const names = cols.map((c) => c.name);
  const by = ["warehouse_id", "warehouse_name"].find((n) => names.includes(n));
  const unit = (n: string) => (/_ms(_|$)/.test(n) ? 3_600_000 : /(_s_sum$|_secs?(_|$)|_seconds(_|$))/.test(n) ? 3600 : 0);
  const pick = (re: RegExp) => names.find((n) => re.test(n) && unit(n) > 0);
  const c = { lock: pick(/lock|blocked/), full: pick(/waiting_at_capacity|queued_overload|queued_ms/), start: pick(/waiting_for_compute|provision/), compile: pick(/compil/) };
  const used = [c.lock, c.full, c.start].filter(Boolean) as string[];
  if (!by || !used.length) return null;
  const units = new Set([...used, ...(c.compile ? [c.compile] : [])].map(unit));
  return units.size === 1 ? { by, div: [...units][0], ...c } : null;
}
interface HeatCols { row: string; hour: string }
export function heatColsOf(cols: { name: string }[]): HeatCols | null {
  const names = cols.map((c) => c.name);
  const hour = ["hour_of_day", "hour"].find((n) => names.includes(n));
  const row = ["weekday", "day_of_week", "weekday_num"].find((n) => names.includes(n));
  return hour && row ? { row, hour } : null;
}
export function linkColsOf(cols: { name: string }[]) {
  const names = new Set(cols.map((c) => c.name));
  return PAIRS.find(([a, b]) => names.has(a) && names.has(b)) || null;
}
// Groups come back undiscounted: money is shown after the same discount as every other $ on the page.
const afterDiscount = (data: unknown, m: PlannedColumn | null | undefined) => (m && m.kind === "money" ? 1 - (Number((data as Row | null)?.discount_pct) || 0) : 1);
const summable = (m: PlannedColumn | null | undefined) => !!m && aggModeFor(m) === "sum" && m.kind !== "pct";

/** The pictures a check's columns can carry, most telling first. */
export function possiblePictures(cols: ApiColumn[], plan: Pick<ColumnPlan, "keyMetric" | "entity">): Picture[] {
  const out: Picture[] = [];
  if (waitColsOf(cols)) out.push("waits");
  if (linkColsOf(cols)) out.push("linked");
  if (changePairOf(cols)) out.push("change");
  if (heatColsOf(cols) && summable(plan.keyMetric)) out.push("heat");
  if (dayColumnOf(cols) && (summable(plan.keyMetric) || !plan.keyMetric)) out.push("days");
  if (plan.entity && plan.keyMetric) out.push("bars");
  return out;
}
/** The design's wish when the columns allow it, else what the columns suggest: a change, waits, days, bars. */
export function pictureFor(id: string, cols: ApiColumn[], plan: Pick<ColumnPlan, "keyMetric" | "entity">): Picture | null {
  const can = possiblePictures(cols, plan), wish = CHECK_VISUAL[id];
  if (wish && can.includes(wish)) return wish;
  return (["change", "waits", "days", "bars", "linked", "heat"] as Picture[]).find((p) => can.includes(p)) || null;
}

/** Every day of the window, oldest first; a day without a row stays null. */
export function daysOfWindow(byDay: Map<string, number>, meta: Meta | null | undefined, windowDays: number): DayValue[] {
  const s = windowSpan(meta && meta.as_of_date, windowDays, meta && meta.snapshot_days);
  const keys = [...byDay.keys()].sort();
  const first = s ? s.first : keys.length ? Date.parse(`${keys[0]}T00:00:00Z`) : null;
  const last = s ? s.partialDay ?? s.last : keys.length ? Date.parse(`${keys[keys.length - 1]}T00:00:00Z`) : null;
  const out: DayValue[] = [];
  if (first == null || last == null) return out;
  for (let t = first; t <= last; t += 86_400_000) { const day = new Date(t).toISOString().slice(0, 10); out.push({ day, value: byDay.has(day) ? byDay.get(day)! : null }); }
  return out;
}

export interface PictureProps {
  /** Only these statuses, when the headline amount is the flagged rows'. */
  statuses?: string[] | null;
  id: string; cols: ApiColumn[]; plan: ColumnPlan; filters: Filters; meta?: Meta | null; match?: string[] | null; basis: string }

// A column that only places a row (its hour, its weekday) is never summed.
const PLACE = /^(hour|hour_of_day|day_of_week|weekday_num|weekday|month|year)$/;
function measured(p: PictureProps): PictureProps {
  const m = p.plan.keyMetric, w = waitColsOf(p.cols);
  if (m && !PLACE.test(m.name)) return p;
  const better = p.plan.visible.find((c) => w && c.name === w.full) || p.plan.visible.find((c) => c.numeric && !PLACE.test(c.name) && summable(c)) || null;
  return { ...p, plan: { ...p.plan, keyMetric: better } };
}

export function CheckPicture(props: PictureProps) {
  const p = measured(props);
  const which = pictureFor(p.id, p.cols, p.plan);
  // A narrowed check shows one object's rows: the aggregate endpoint has no such filter, so no picture over all.
  if (!which || (p.match && p.match.length && which !== "change" && which !== "linked")) return null;
  const C = { waits: Waits, linked: Links, change: Change, heat: Heat, days: Days, bars: Bars }[which];
  return <C {...p} />;
}

const metricLabel = (m: PlannedColumn | null | undefined) => (m ? `${m.label}${m.unit ? `, ${m.unit}` : ""}` : "rows");
const fmtMetric = (m: PlannedColumn | null | undefined) => (v: number): string => { if (m && m.kind === "money") return fmtMoney(v, Math.abs(v) < 1 ? 2 : 0); const t = m ? metricValueText(m, v) : null; return typeof t === "string" ? t : fmtInt(v); };
const isMoney = (m: PlannedColumn | null | undefined) => !!m && m.kind === "money";

function useTopRows({ id, filters, match, statuses }: PictureProps, sort: string, n: number, desc = true): Row[] | null {
  const [rows, setRows] = React.useState<Row[] | null>(null);
  const key = JSON.stringify([id, filters.window, filters.accountIds, match, statuses, sort, n, desc, Api.tagFilterKey(), Api.ownerFilterKey(), Api.dimFilterKey()]);
  React.useEffect(() => {
    let live = true;
    setRows(null);
    Api.finding(id, filters.window, filters.accountIds, n, 0, undefined, statuses, match, { sort, desc })
      .then((d: Row) => { if (live) setRows((d.rows || []).filter((r: Row) => !r.is_total_row)); })
      .catch(() => { if (live) setRows([]); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return rows;
}

function Bars(p: PictureProps) {
  const { plan } = p, m = plan.keyMetric!, ent = plan.entity!;
  return summable(m) ? <BarsSummed {...p} m={m} ent={ent} /> : <BarsLargest {...p} m={m} ent={ent} />;
}
type BarsProps = PictureProps & { m: PlannedColumn; ent: string };
const entKind = (p: PictureProps, ent: string) => (p.cols.find((c) => c.name === ent) || { kind: null }).kind;

function BarsSummed(p: BarsProps) {
  const { m, ent, plan } = p;
  const st = useFindingAgg(p.id, p.filters.window, p.filters.accountIds, [ent], "sum", m.name, { top: 8, statuses: p.statuses });
  if (st.phase === "loading") return <LoadingBars days={8} />;
  const k = afterDiscount(st.data, m);
  const list = (st.outcome === "ok_rows" ? groupsToRows(st.data, [ent], "v") : []).filter((r) => num(r.v) != null).map((r) => ({ ...r, v: Number(r.v) * k } as Row));
  if (!list.length) return null;
  const raw = num((st.data as Row).total_value), total = raw == null ? null : raw * k, shown = list.reduce((a, r) => a + Number(r.v), 0);
  const groups = num((st.data as Row).group_count), rest = total != null ? total - shown : 0;
  const fmt = fmtMetric(m), noun = plan.entityNoun ? plan.entityNoun.p : "others";
  const name = nameOfCell(ent, entKind(p, ent), list[0][ent]);
  const others = groups != null ? groups - list.length : 0;
  const share = total && total > 0 && list.length > 1 ? Math.round((100 * Number(list[0].v)) / total) : null;
  return (
    <>
      <Take title={share != null ? `${name} is ${share}% of ${fmt(total!)}` : `${name}: ${fmt(Number(list[0].v))}`} of={`${metricLabel(m)} per ${plan.entityNoun ? plan.entityNoun.s : "object"}${p.statuses ? ", flagged rows" : ""}, ${p.basis}`} />
      <CxBars ariaLabel={`${metricLabel(m)} per ${noun}`} layout="grid" labelWidth={300}
        items={[...list.map((r, i) => ({ key: `${i}|${r[ent]}`, label: nameOfCell(ent, entKind(p, ent), r[ent]), value: Number(r.v), valueText: fmt(Number(r.v)) })),
          ...(others > 0 && rest > 0 ? [{ key: "other", label: `other ${fmtInt(others)} ${noun}`, value: rest, valueText: fmt(rest), tone: "other" as const }] : [])]} />
    </>
  );
}

function BarsLargest(p: BarsProps) {
  const { m, ent, plan } = p;
  const rows = useTopRows(p, m.name, 8);
  if (!rows) return <LoadingBars days={8} />;
  const list = rows.filter((r) => num(r[m.name]) != null);
  if (!list.length) return null;
  const fmt = fmtMetric(m);
  return (
    <>
      <Take title={`${nameOfCell(ent, entKind(p, ent), list[0][ent])}: ${fmt(Number(list[0][m.name]))}`} of={`${metricLabel(m)}, the largest rows, ${p.basis}; not added up`} />
      <CxBars ariaLabel={`${metricLabel(m)}, the largest rows${plan.entityNoun ? ` by ${plan.entityNoun.s}` : ""}`} layout="grid" labelWidth={300}
        items={list.map((r, i) => ({ key: String(i), label: nameOfCell(ent, entKind(p, ent), r[ent]), value: Number(r[m.name]), valueText: isMoney(m) ? fmt(Number(r[m.name])) : metricValueText(m, r[m.name], r) || fmt(Number(r[m.name])), status: r.status }))} />
    </>
  );
}

function Days(p: PictureProps) {
  const day = dayColumnOf(p.cols)!, m = p.plan.keyMetric;
  const st = useFindingAgg(p.id, p.filters.window, p.filters.accountIds, [day], m ? "sum" : "count", m ? m.name : null, { top: 400 });
  if (st.phase === "loading") return <LoadingBars />;
  const k = afterDiscount(st.data, m);
  const rows = (st.outcome === "ok_rows" ? groupsToRows(st.data, [day], "v") : []).map((r) => ({ ...r, v: num(r.v) == null ? null : Number(r.v) * k } as Row));
  if (!rows.length) return null;
  const by = new Map<string, number>(rows.filter((r) => r[day] && num(r.v) != null).map((r) => [String(r[day]).slice(0, 10), Number(r.v)]));
  const days = daysOfWindow(by, p.meta, p.filters.window), vals = [...by.values()].sort((a, b) => a - b);
  if (!vals.length) return null;
  const peak = [...by.entries()].reduce((a, b) => (b[1] > a[1] ? b : a)), mid = vals[Math.floor(vals.length / 2)];
  const s = windowSpan(p.meta && p.meta.as_of_date, p.filters.window, p.meta && p.meta.snapshot_days);
  const fmt = fmtMetric(m);
  return (
    <>
      <Take title={mid > 0 && peak[1] >= 1.5 * mid ? `The highest day is ${(peak[1] / mid).toFixed(1)} times a typical one` : "No day stands out"}
        of={`${metricLabel(m)} per day, ${p.basis}; typical is the middle day, ${fmt(mid)}; a cause is not recorded here`} />
      <DayBars days={days} fmt={fmt} unit={m && !isMoney(m) ? m.unit || m.label.toLowerCase() : m ? "" : "rows"} label={metricLabel(m)}
        partial={s && s.partialDay != null ? new Date(s.partialDay).toISOString().slice(0, 10) : null} />
    </>
  );
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function Heat(p: PictureProps) {
  const { row, hour } = heatColsOf(p.cols)!, m = p.plan.keyMetric!;
  const st = useFindingAgg(p.id, p.filters.window, p.filters.accountIds, [row, hour], "sum", m.name, { top: 400 });
  if (st.phase === "loading") return <LoadingBars days={24} />;
  const k = afterDiscount(st.data, m);
  const cells = (st.outcome === "ok_rows" ? groupsToRows(st.data, [row, hour], "v") : []).map((r) => ({ ...r, v: num(r.v) == null ? null : Number(r.v) * k } as Row));
  if (!cells.length) return null;
  const by = new Map(cells.map((r) => [`${r[row]}|${Number(r[hour])}`, num(r.v)]));
  const keys = [...new Set(cells.map((r) => String(r[row])))];
  const rank = (k: string) => { const i = WD.findIndex((d) => k.toLowerCase().startsWith(d.toLowerCase())); return i >= 0 ? (i + 6) % 7 : Number(k); };
  // A numbered weekday is the ISO day when it reaches 7, else 0 is Sunday.
  const iso = keys.includes("7");
  const dayName = (k: unknown) => (/^\d$/.test(String(k)) ? WD[iso ? Number(k) % 7 : Number(k)] || String(k) : String(k));
  keys.sort((a, b) => rank(a) - rank(b));
  const peak = cells.reduce((a, b) => ((num(b.v) || 0) > (num(a.v) || 0) ? b : a), cells[0]);
  const fmt = fmtMetric(m);
  return (
    <>
      <Take title={`Highest: ${dayName(peak[row])}, ${String(peak[hour]).padStart(2, "0")}:00`} of={`${metricLabel(m)} per weekday and hour, UTC, ${p.basis}`} />
      <HeatGrid label={metricLabel(m)} colLabel="hour, UTC" unit={isMoney(m) ? "" : m.unit || m.label.toLowerCase()} fmt={fmt}
        rows={keys.map((k) => ({ key: k, label: dayName(k) }))} cols={Array.from({ length: 24 }, (_, h) => ({ key: String(h), label: h % 3 ? "" : String(h).padStart(2, "0") }))}
        value={(r, c) => { const v = by.get(`${r}|${Number(c)}`); return v === undefined ? null : v; }} />
    </>
  );
}

function Waits(p: PictureProps) {
  const w = waitColsOf(p.cols)!;
  const kinds = (["full", "lock", "start", "compile"] as const).filter((k) => w[k]);
  const main = kinds[0];
  const st = useFindingAgg(p.id, p.filters.window, p.filters.accountIds, [w.by], "sum", w[main]!, { top: 1000, also: kinds.slice(1).map((k) => w[k]!) });
  if (st.phase === "loading") return <LoadingBars days={8} />;
  const raw = st.outcome === "ok_rows" ? groupsToRows(st.data, [w.by], w[main]!) : [];
  // Ranked by one kind of wait, a longer list would leave out warehouses: no picture then.
  const cutList = st.outcome === "ok_rows" && num((st.data as Row).group_count) != null && Number((st.data as Row).group_count) > raw.length;
  const h = (r: Row, k: "lock" | "full" | "start" | "compile") => { const v = w[k] ? num(r[w[k]!]) : null; return v == null ? null : v / w.div; };
  const waited = (r: Row) => (h(r, "lock") || 0) + (h(r, "full") || 0) + (h(r, "start") || 0);
  const rows = raw.filter((r) => waited(r) > 0).sort((a, b) => waited(b) - waited(a));
  if (!rows.length || cutList) return null;
  const fmt = (v: number) => (v >= 1 ? `${v.toFixed(1)} h` : v * 60 >= 1 ? `${Math.round(v * 60)} min` : `${Math.round(v * 3600)} s`);
  const name = (r: Row) => nameOfCell(w.by, entKind(p, w.by), r[w.by]);
  const shown = rows.slice(0, 8), rest = rows.slice(8).reduce((a, r) => a + waited(r), 0);
  return (
    <>
      <Take title={`Queries waited longest on ${name(rows[0])}: ${fmt(waited(rows[0]))}`} of={`query hours, not clock hours: several queries can wait at once; ${p.basis}`} />
      <WaitBars fmt={fmt} label="Waiting time per warehouse" rows={shown.map((r) => ({ key: String(r[w.by]), name: name(r), lock: h(r, "lock"), full: h(r, "full"), start: h(r, "start"), compile: h(r, "compile") }))} />
      {rest > 0 && <p className="k-xs k-mut">{`Other ${fmtInt(rows.length - shown.length)} warehouses: ${fmt(rest)}.`}</p>}
    </>
  );
}

function Change(p: PictureProps) {
  const c = changePairOf(p.cols)!, ent = p.plan.entity || (p.plan.visible.find((x) => !x.numeric && x.name !== "status") || { name: "" }).name;
  const changed = p.cols.find((x) => x.name === c.now.replace("current", "change"));
  const rows = useTopRows(p, changed ? changed.name : c.now, 8);
  const col = p.plan.visible.find((x) => x.name === c.now) || p.plan.hidden.find((x) => x.name === c.now) || null;
  if (!rows) return <LoadingBars days={8} />;
  const list = rows.filter((r) => num(r[c.now]) != null || num(r[c.before]) != null);
  if (!list.length || !ent) return null;
  const fmt = fmtMetric(col as PlannedColumn | null);
  const name = (r: Row) => nameOfCell(ent, entKind(p, ent), r[ent]);
  const d = (r: Row) => (num(r[c.now]) ?? 0) - (num(r[c.before]) ?? 0);
  const big = list.filter((r) => num(r[c.before]) != null && num(r[c.now]) != null).sort((a, b) => Math.abs(d(b)) - Math.abs(d(a)))[0];
  return (
    <>
      <Take title={big ? `${name(big)} ${d(big) > 0 ? "rose" : d(big) < 0 ? "fell" : "did not change"}${d(big) ? ` by ${fmt(Math.abs(d(big)))}` : ""}` : "No earlier period in this export"}
        of={`${col ? col.label : c.now} against the period before, ${changed ? "largest rise first" : `the ${fmtInt(list.length)} largest rows`}, ${p.basis}`} />
      <ChangeBars fmt={fmt} label="Before and now" words={["before", "now"]} rows={list.map((r, i) => ({ key: String(i), name: name(r), before: num(r[c.before]), now: num(r[c.now]) }))} />
    </>
  );
}

function Links(p: PictureProps) {
  const [a, b, la, lb] = linkColsOf(p.cols)!, m = p.plan.keyMetric;
  const rows = useTopRows(p, m ? m.name : a, 12);
  if (!rows) return <LoadingBars days={12} />;
  const links = rows.filter((r) => r[a] && r[b]).map((r) => ({ from: String(r[a]), to: String(r[b]), value: m ? num(r[m.name]) || 0 : 1, bad: r.status === "CRITICAL" }));
  if (!links.length) return null;
  const fan = new Map<string, number>();
  links.forEach((l) => fan.set(l.to, (fan.get(l.to) || 0) + 1));
  const hub = [...fan.entries()].sort((x, y) => y[1] - x[1])[0];
  return (
    <>
      <Take title={hub[1] > 1 ? `${hub[0]} has ${fmtInt(hub[1])} of the ${fmtInt(links.length)} largest links` : `The ${fmtInt(links.length)} largest links`} of={`${la} to ${lb}, ${m ? metricLabel(m) : "one line per row"}, ${p.basis}; red: the row is critical`} />
      <Linked links={links} left={la} right={lb} fmt={fmtMetric(m)} unit={m ? metricLabel(m) : "rows"} cut={rows.length === 12} />
    </>
  );
}
