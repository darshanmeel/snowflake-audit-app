// web/src/screens/totals.ts -- the one source of every total that more than one cost screen prints: spend, change,
// forecast, contract, limits, waste, saving, storage and the dates. A figure carries its source check, its basis
// and, when it has no value, why ("–" and the reason, never $0). Screens call a hook and print what it returns;
// none of them adds up a column again.
import { aggTotal, monitorCoverage, numOrZero, sumBy, useFindingAgg, useFindingData } from "../components/hooks";
import { monitorsOf } from "./today_data";
import type { DateItem } from "./today_data";
import { COST_MONEY_COL } from "../components/tab_registry";
import { DAY_MS, windowSpan } from "../components/overview_tile";
import { NO_PRICE_READING, isUnpricedAgg, notAssessedText } from "../components/scope";
import { buildWasteWorklist, wasteMissingReason, wasteTotal } from "../components/waste_total";
import { costMovers, forecastFigures } from "../tabs/tab_cost";
import { worstContract } from "../tabs/tab_money";
import { withoutTotalRows } from "../tabs/tab_area";
import { coveredDays } from "../range_store";
import type { FetchState, Filters, Finding, Meta, Row } from "../types";

export type ById = Record<string, Finding> | null | undefined;

/** A number a screen prints: where it comes from, what it counts, and why it is missing when it is. */
export interface Figure { value: number | null; loading: boolean; source: string; basis: string; why: string | null }
export function figure(value: number | null | undefined, source: string, basis: string, why: string | null = null, loading = false): Figure {
  const v = value == null || !Number.isFinite(value) ? null : value;
  return { value: v, loading, source, basis, why: v == null && !loading ? why || "not available" : null };
}

// ─────────── Reading a check
/** Why a fetch has no rows, in words; null when it has. */
export function whyNot(s: FetchState): string | null {
  if (s.phase === "error") return s.error || "could not be loaded";
  if (s.outcome === "ok_rows") return null;
  if (s.outcome === "not_assessed") return notAssessedText(s.data).replace(/^Not assessed: /, "");
  if (s.outcome === "error") return (s.data && s.data.error) || "the check failed in the export";
  if (s.outcome === "ok_empty_window") return "no rows in this period";
  if (s.outcome === "ok_empty_filters") return "no rows under the current filters";
  return "not in this export";
}

export interface Src { id: string; loading: boolean; rows: Row[] | null; data: Row | null; disc: number; why: string | null; shown: number; total: number; cut: boolean;
  /** The check ran and found nothing: rows is [] and no reason is given. */
  empty: boolean;
  /** The export's own row cap, when it hit it: more rows exist in Snowflake and no total comes from this list. */
  truncatedAt: number | null }
export function srcOf(id: string, st: FetchState, present: boolean): Src {
  const none = { id, rows: null, data: null, disc: 0, shown: 0, total: 0, cut: false, empty: false, truncatedAt: null };
  if (!present) return { ...none, loading: false, why: "not in this export" };
  if (st.phase === "loading") return { ...none, loading: true, why: null };
  if (st.phase !== "error" && st.outcome === "ok_empty_window") {
    const e: Row = st.data || {};
    return { ...none, loading: false, rows: [], data: e, disc: numOrZero(e.discount_pct), why: null, empty: true };
  }
  const why = whyNot(st);
  const d: Row | null = st.data;
  if (why || !d) return { ...none, loading: false, why: why || "not in this export" };
  const rows: Row[] = d.rows || [];
  const total = numOrZero(d.rows_total), trunc = !!d.truncated;
  return { id, loading: false, rows, data: d, disc: numOrZero(d.discount_pct), why: null, shown: rows.length, total, cut: total > rows.length || trunc, empty: false, truncatedAt: trunc ? (d.truncated_max_rows != null ? Number(d.truncated_max_rows) : rows.length) : null };
}
/** One check's rows. `limit` is the most the screen reads; a longer check is `cut` and no total comes from it. */
export function useSrc(id: string, filters: Filters, byId: ById, limit = 5000): Src {
  const present = !byId || !!byId[id];
  const st = useFindingData(present ? id : null, filters.window, filters.accountIds, limit);
  return srcOf(id, st, present);
}

export interface AggSrc { id: string; loading: boolean; groups: Row[] | null; data: Row | null; total: number | null; disc: number; why: string | null; unpriced: boolean;
  /** The export's row cap, when it hit it: the sum is a lower bound. */
  truncatedAt: number | null }
export function aggOf(id: string, st: FetchState, present: boolean): AggSrc {
  const none = { id, groups: null, data: null, total: null, disc: 0, unpriced: false, truncatedAt: null };
  if (!present) return { ...none, loading: false, why: "not in this export" };
  if (st.phase === "loading") return { ...none, loading: true, why: null };
  const why = whyNot(st);
  const d: Row | null = st.data;
  if (why || !d) return { ...none, loading: false, why: why || "not in this export" };
  const unpriced = isUnpricedAgg(d);
  return { id, loading: false, groups: d.groups || [], data: d, total: unpriced ? null : aggTotal(d), disc: numOrZero(d.discount_pct), why: unpriced ? NO_PRICE_READING : null, unpriced, truncatedAt: d.truncated ? (d.truncated_max_rows != null ? Number(d.truncated_max_rows) : 0) : null };
}
export function useAgg(id: string, filters: Filters, byId: ById, group: string[], value: string, also?: string[], agg = "sum", totalsOnly = false): AggSrc {
  const present = !byId || !!byId[id];
  const st = useFindingAgg(present ? id : null, filters.window, filters.accountIds, group, agg, value, also || totalsOnly ? { also: also || null, totalsOnly } : null);
  return aggOf(id, st, present);
}

// ─────────── Dates and the money cut-off (one "today" for every page)
export interface Dates { asOf: string | null; dataThrough: string | null; partialDay: string | null; days: number; first: string | null; month: string | null; basis: string }
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function datesOf(meta: Meta | null | undefined, windowDays: number): Dates {
  const s = windowSpan(meta && meta.as_of_date, windowDays, meta && meta.snapshot_days);
  const cut = (meta && meta.cost_cutoff) || {};
  const ref = String(cut.partial_day || cut.data_through || (meta && meta.as_of_date) || "").slice(0, 10);
  return {
    asOf: (meta && meta.as_of_date) || null, dataThrough: s ? iso(s.last) : null, partialDay: s && s.partialDay != null ? iso(s.partialDay) : null,
    days: s ? s.days : coveredDays(windowDays), first: s ? iso(s.first) : null, month: ref ? MONTHS[Number(ref.slice(5, 7)) - 1] || null : null,
    basis: (meta && meta.price_basis && meta.price_basis.label) || "credits at the account's $ per credit",
  };
}
/** Every day of the window, today last when it is in, plus any day the data has outside it. */
export function windowDayList(meta: Meta | null | undefined, windowDays: number, dataDays: Iterable<string> = []): string[] {
  const s = windowSpan(meta && meta.as_of_date, windowDays, meta && meta.snapshot_days);
  const set = new Set<string>(dataDays);
  if (s) for (let t = s.first; t <= (s.partialDay ?? s.last); t += DAY_MS) set.add(iso(t));
  return [...set].sort();
}

// ─────────── Spend
export interface DayPoint { day: string; value: number }
export interface SpendT { total: Figure; avgDay: Figure; days: DayPoint[] | null; partialDay: string | null; service: Map<string, Map<string, number>> | null; loading: boolean;
  /** The row cap of the export when the sum is a lower bound. */
  cutAt: number | null }
const SPEND_SRC = "cost_dollarized_by_service_day";
export function spendOf(a: AggSrc, dayList: string[], partialDay: string | null, windowDays: number): SpendT {
  const basis = `${windowDays} days, metered at your effective rate`;
  if (!a.groups || a.unpriced) {
    const f = figure(null, SPEND_SRC, basis, a.why, a.loading);
    return { total: f, avgDay: figure(null, SPEND_SRC, "average full day", a.why, a.loading), days: null, partialDay, service: null, loading: a.loading, cutAt: null };
  }
  const keep = 1 - a.disc, service = new Map<string, Map<string, number>>(), by = new Map<string, number>();
  a.groups.forEach((g) => {
    const day = String(g.key[0]).slice(0, 10), svc = String(g.key[1] || "");
    const v = numOrZero(g.value) * keep;
    by.set(day, (by.get(day) || 0) + v);
    if (!service.has(svc)) service.set(svc, new Map());
    service.get(svc)!.set(day, (service.get(svc)!.get(day) || 0) + v);
  });
  const days = dayList.map((day) => ({ day, value: by.get(day) || 0 }));
  const full = days.filter((d) => d.day !== partialDay);
  return {
    total: figure(a.total, SPEND_SRC, basis, a.why), loading: false, days, partialDay, service, cutAt: a.truncatedAt,
    avgDay: figure(full.length ? full.reduce((s, d) => s + d.value, 0) / full.length : null, SPEND_SRC, "average full day", "no full day"),
  };
}
export function useSpend(filters: Filters, meta: Meta | null | undefined, byId: ById): SpendT {
  const a = useAgg(SPEND_SRC, filters, byId, ["usage_date", "billing_origin_product"], COST_MONEY_COL);
  const dates = datesOf(meta, filters.window);
  const dayList = windowDayList(meta, filters.window, a.groups ? a.groups.map((g) => String(g.key[0]).slice(0, 10)) : []);
  return spendOf(a, dayList, dates.partialDay, dates.days);
}

// ─────────── AI, on every billing line it has
/** The AI billing lines. Some accounts bill functions, agents and the coding assistants apart from AI services; AI_INFERENCE repeats AI_SERVICES. */
export const aiLines = (names: string[]): string[] => names.filter((k) => /^(AI_|CORTEX|COWORK|COPILOT)|COCO|_COWORK|INTELLIGENCE/i.test(k) && !(k === "AI_INFERENCE" && names.includes("AI_SERVICES")));
/** AI spend of the period, today's part day in it, with each line and what today holds. */
export function aiOf(sp: SpendT) {
  if (!sp.service) return null;
  const lines = aiLines([...sp.service.keys()]).map((k) => ({ k, days: sp.service!.get(k)!, v: [...sp.service!.get(k)!.values()].reduce((a, x) => a + x, 0) })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
  return { lines, now: lines.reduce((a, x) => a + x.v, 0), today: sp.partialDay ? lines.reduce((a, x) => a + (x.days.get(sp.partialDay!) || 0), 0) : 0, on: (d: string) => lines.reduce((a, x) => a + (x.days.get(d) || 0), 0) };
}
/** Its change on the period before, full days on both sides. */
export function aiChange(c: ChangeT) {
  if (!c.movers) return null;
  const on = new Set(aiLines(c.movers.all.map((x) => x.svc))), l = c.movers.all.filter((x) => on.has(x.svc)), cur = l.reduce((a, x) => a + x.cur, 0), prev = l.reduce((a, x) => a + x.prev, 0);
  return { cur, prev, delta: cur - prev };
}

// ─────────── Change against the 30 days before
export type Movers = NonNullable<ReturnType<typeof costMovers>>;
export interface ChangeT { delta: Figure; pct: number | null; prev: number | null; cur: number | null; movers: Movers | null; risers: Movers["all"]; rise: number;
  /** True only when the export has no earlier period; a check that did not run or that cannot be read is not that. */
  noEarlier: boolean; why: string | null; loading: boolean }
const CHANGE_SRC = "cost_period_over_period";
export function changeOf(s: Src, windowDays: number): ChangeT {
  const basis = `against the ${windowDays} days before`;
  const rows = s.rows ? withoutTotalRows(s.rows) : null;
  const mv = rows ? costMovers(rows, s.disc) : null;
  const unpriced = !!rows && rows.length > 0 && rows.every((r) => r.price_basis === "unpriced");
  const noEarlier = !!rows && !mv && !unpriced;
  const why = s.why || (unpriced ? NO_PRICE_READING
    : rows && rows.some((r) => r.not_assessed_reason === "previous_window_not_covered") ? `the previous ${windowDays} days are not in this export` : "no earlier period to compare");
  const risers = mv ? mv.all.filter((g) => g.delta > 0).sort((a, b) => b.delta - a.delta || a.svc.localeCompare(b.svc)) : [];
  return {
    delta: figure(mv ? mv.delta : null, CHANGE_SRC, basis, why, s.loading), pct: mv && mv.prev > 0 ? (mv.delta / mv.prev) * 100 : null, why: mv ? null : why,
    prev: mv ? mv.prev : null, cur: mv ? mv.cur : null, movers: mv, risers, rise: risers.reduce((a, g) => a + g.delta, 0), noEarlier, loading: s.loading,
  };
}
export function useChange(filters: Filters, byId: ById, meta?: Meta | null): ChangeT {
  return changeOf(useSrc(CHANGE_SRC, filters, byId), datesOf(meta, filters.window).days);
}

// ─────────── Month-end forecast
export interface ForecastT { projected: Figure; monthToDate: number | null; lastMonth: number | null; perDayVsLastPct: number | null }
const FORECAST_SRC = "sf_cost_month_end_forecast";
export function forecastOf(s: Src): ForecastT {
  const f = s.rows ? forecastFigures(s.rows, s.disc) : null;
  return {
    projected: figure(f ? f.projected : null, FORECAST_SRC, "this month so far plus the pace of the last days", s.why || "no forecast in this export", s.loading),
    monthToDate: f ? f.monthToDate : null, lastMonth: f ? f.lastMonth : null, perDayVsLastPct: f ? f.perDayVsLastPct : null,
  };
}
export const useForecast = (filters: Filters, byId: ById): ForecastT => forecastOf(useSrc(FORECAST_SRC, filters, byId));

// ─────────── Contract: the whole organization, in the contract's own currency
/** What the contract check says, in one word: the screens choose their words from it, never from a missing number. */
export type ContractState = "loading" | "not_run" | "none" | "exhausted" | "runs_out" | "lasts" | "no_end" | "ended";
export interface ContractT {
  row: Row | null; count: number; currency: string; usd: boolean; status: string | null; state: ContractState; exhausted: boolean;
  runwayDays: Figure; daysToEnd: Figure; short: Figure; balance: Figure; burn: Figure; depletion: string | null; endDate: string | null;
  /** Calendar days from the day the balance runs out to the end date; from the two dates when both are recorded. */
  gapDays: number | null;
}
const CONTRACT_SRC = "sf_cost_contract_balance_burn";
const day10 = (v: unknown) => (v ? String(v).slice(0, 10) : null);
const isOn = (v: unknown) => v === true || v === "true" || v === 1;
export function contractOf(s: Src): ContractT {
  const row = s.rows ? worstContract(s.rows) : null;
  const exhausted = !!row && isOn(row.is_exhausted);
  const why = s.why || (exhausted ? "the prepaid balance is used up" : s.rows ? (s.rows.length ? "no contract could be judged: no drawdown is seen" : "no contract is recorded in this period") : null);
  const cur = row ? String(row.currency || "USD").toUpperCase() : "USD";
  const num = (k: string) => (row && row[k] != null && Number.isFinite(Number(row[k])) ? Number(row[k]) : null);
  const unused = num("projected_unused");
  const f = (k: string, basis: string, v: number | null = num(k)) => figure(v, CONTRACT_SRC, basis, why, s.loading);
  const out: ContractT = {
    row, count: s.rows ? s.rows.filter((r) => r.status !== "NOT_ASSESSED").length : 0, currency: cur, usd: cur === "USD", status: row ? String(row.status) : null, exhausted, state: "none",
    runwayDays: f("runway_days", "days the balance lasts at the recent burn"), daysToEnd: f("days_to_contract_end", "days to the contract end date"),
    short: f("projected_unused", `short at the end date, ${cur}`, unused != null && unused < 0 ? -unused : null),
    balance: f("prepaid_balance", `prepaid balance, ${cur}`), burn: f("daily_burn", `average drawdown a day, ${cur}`),
    depletion: row ? day10(row.projected_depletion_date) : null, endDate: row ? day10(row.contract_end_date) : null, gapDays: null,
  };
  out.gapDays = out.depletion && out.endDate ? Math.round((Date.parse(out.endDate) - Date.parse(out.depletion)) / 86400000)
    : out.runwayDays.value != null && out.daysToEnd.value != null ? Math.round(out.daysToEnd.value - out.runwayDays.value) : null;
  const run = out.runwayDays.value, end = out.daysToEnd.value;
  out.state = s.loading ? "loading" : s.why ? "not_run" : !row ? "none" : exhausted ? "exhausted" : run == null ? "none" : end == null ? "no_end" : end <= 0 ? "ended" : run < end ? "runs_out" : "lasts";
  return out;
}
export const useContract = (filters: Filters, byId: ById): ContractT => contractOf(useSrc(CONTRACT_SRC, filters, byId));

// ─────────── Limits: warehouses nothing stops, monitors passed or on pace to pass their quota
export interface LimitsT {
  /** A warehouse is counted when the check flags it and no monitor that suspends covers it. Warehouses under the check's spend floor are `unflagged`, apart. */
  noStop: { n: number | null; of: number | null; unflagged: number | null; hidden: number; usd: Figure; names: { name: string; id: string; usd: number | null; flagged: boolean }[] };
  /** One count of monitors, judged only: passed or on pace, and stopping a warehouse. `of` is the judged monitors, `notJudged` the others. */
  pace: { n: number | null; passed: number; of: number | null; notJudged: number; nearest: { name: string; days: number; passed: boolean } | null; items: DateItem[]; idle: DateItem[] };
}
const COVER_SRC = "sf_cost_resource_monitor_coverage", PROJ_SRC = "sf_cost_resource_monitor_projection";
export function limitsOf(cov: Src, proj: Src): LimitsT {
  const rows = cov.rows;
  let n: number | null = null, of: number | null = null, unflagged: number | null = null, hidden = 0, usd: number | null = null, names: LimitsT["noStop"]["names"] = [];
  const flaggedRow = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";
  if (rows && !cov.cut) {
    const c = monitorCoverage(rows);
    of = c.total; hidden = c.hidden;
    const key = (r: Row) => `${r.account_id}|${r.warehouse_id ?? r.warehouse_name}`;
    const capped = new Set(rows.filter((r) => isOn(r.has_suspend)).map(key));
    const open = new Map<string, { r: Row; flagged: boolean }>();
    rows.filter((r) => r.status !== "NOT_ASSESSED" && !capped.has(key(r))).forEach((r) => {
      const cur = open.get(key(r));
      open.set(key(r), { r: cur ? cur.r : r, flagged: (cur ? cur.flagged : false) || flaggedRow(r) });
    });
    const hot = [...open.values()].filter((x) => x.flagged);
    n = hot.length; unflagged = open.size - hot.length;
    const priced = hot.filter((x) => x.r.est_window_usd_list != null);
    usd = priced.length ? priced.reduce((a, x) => a + numOrZero(x.r.est_window_usd_list) * (1 - cov.disc), 0) : null;
    names = [...open.values()].map((x) => ({ name: String(x.r.warehouse_name || "not visible to this role"), id: String(x.r.warehouse_id ?? ""), flagged: x.flagged, usd: x.r.est_window_usd_list != null ? numOrZero(x.r.est_window_usd_list) * (1 - cov.disc) : null }))
      .sort((a, b) => Number(b.flagged) - Number(a.flagged) || (b.usd ?? -1) - (a.usd ?? -1) || a.name.localeCompare(b.name));
  }
  const m = monitorsOf(proj.rows && !proj.cut ? proj.rows : null, cov.rows);
  const first = m ? m.items[0] : null;
  const usdWhy = cov.why || (cov.cut ? "the list is cut by the export" : n === 0 ? "no warehouse is flagged" : "no price in this export");
  return {
    noStop: { n, of, unflagged, hidden, usd: figure(usd, COVER_SRC, "spend over the period, of warehouses nothing stops", usdWhy, cov.loading), names },
    pace: { n: m ? m.items.length : null, passed: m ? m.items.filter((x) => x.passed).length : 0, of: m ? m.of : null, notJudged: m ? m.notJudged : 0,
      nearest: first ? { name: first.name, days: first.passed ? 0 : first.days ?? 0, passed: first.passed } : null, items: m ? m.items : [], idle: m ? m.idle : [] },
  };
}
export function useLimits(filters: Filters, byId: ById): LimitsT {
  return limitsOf(useSrc(COVER_SRC, filters, byId), useSrc(PROJ_SRC, filters, byId));
}

// ─────────── Waste, saving and storage: three kinds, each on its own, never added
export interface WasteT {
  waste: Figure; saving: Figure; storage: Figure; ran: number; total: number; notRun: number; flaggedOnly: number;
  /** Checks that ran and flag something with no amount: context checks and checks the export cannot price. */
  flaggedNoAmount: number;
  /** Of those, the checks that should have given an amount (a waste, saving or storage check) but the export cannot price. */
  unpricedFlagged: number;
  entries: ReturnType<typeof buildWasteWorklist>;
}
export function wasteOf(byId: ById, windowDays: number): WasteT {
  const entries = buildWasteWorklist(byId || {});
  const t = wasteTotal(entries);
  const part = (k: "waste" | "saving" | "month", basis: string) => {
    const x = t[k];
    return figure(x.usd, `${x.ran} of ${x.total} checks`, basis, wasteMissingReason(x));
  };
  return {
    waste: part("waste", `paid with nothing run for it, ${windowDays} days`), saving: part("saving", `a change would cut it, ${windowDays} days`),
    storage: part("month", "storage a change would free, per month"), ran: t.ran, total: t.total, notRun: t.notRun.length, flaggedOnly: t.flaggedOnly.length, entries,
    flaggedNoAmount: entries.filter((e) => e.ran && e.isFlagged && e.usd == null).length,
    unpricedFlagged: entries.filter((e) => e.ran && e.isFlagged && e.usd == null && (e.unit != null || e.unpriced)).length,
  };
}
export const useWaste = (byId: ById, windowDays: number): WasteT => wasteOf(byId, windowDays);

export { sumBy };

// ─────────── Who a user is: person, service or SYSTEM, from the grant links (rows with link_kind = user), never from a name
export interface UserTypes { loading: boolean; types: Map<string, string> | null; why: string | null }
export function userTypesOf(groups: Row[] | null, loading: boolean, why: string | null): UserTypes {
  if (!groups) return { loading, types: null, why };
  const types = new Map<string, string>();
  groups.filter((g) => g.key[0] === "user").forEach((g) => types.set(String(g.key[1]), String(g.key[2] || "")));
  return { loading: false, types, why: null };
}
export function useUserTypes(filters: Filters, byId: ById): UserTypes {
  const a = useAgg("sf_acc_grant_links", filters, byId, ["link_kind", "grantee", "user_type"], "link_kind", undefined, "count");
  return userTypesOf(a.groups, a.loading, a.why);
}
/** "6 people, 3 services; SYSTEM apart", counted from the user kinds. */
export function kindCounts(names: string[], types: Map<string, string> | null): string | null {
  if (!types) return null;
  let people = 0, services = 0, unknown = 0, system = 0;
  names.forEach((n) => {
    if (n.toUpperCase() === "SYSTEM") system += 1;
    else { const t = (types.get(n) || "").toUpperCase(); if (t === "PERSON") people += 1; else if (t === "SERVICE" || t === "LEGACY_SERVICE") services += 1; else unknown += 1; }
  });
  return `${people} people, ${services} services${unknown ? `, ${unknown} kind not recorded` : ""}${system ? "; SYSTEM apart" : ""}`;
}
