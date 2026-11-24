// web/src/screens/today_hooks.ts -- everything the Today pages read, in one hook, and the input of the headline built from it.
// Money comes from screens/totals.ts, so Today prints the same figures as the cost pages.
import { fmtDayShort, fmtInt } from "../format";
import { useFindingData } from "../components/hooks";
import { datesOf, srcOf, useChange, useContract, useLimits, useSpend, useSrc, useUserTypes } from "./totals";
import type { Src } from "./totals";
import { bypassItems, monitorItems, num, peopleOf, pipeItems, rankDates, silentOf, streamItems, taskItems, waitsOf, isFlagged } from "./today_data";
import type { DateItem } from "./today_data";
import type { TodayIn } from "./today_headline";
import type { Filters } from "../types";
import type { ScreenProps } from "./registry";

type ById = ScreenProps["findingsById"];

/** A check read only when `on`: a sub-tab fetches what it shows and nothing else. */
export function useSrcIf(on: boolean, id: string, filters: Filters, byId: ById, limit = 5000): Src {
  const present = on && (!byId || !!byId[id]);
  const st = useFindingData(present ? id : null, filters.window, filters.accountIds, limit);
  if (!on) return { id, loading: false, rows: null, data: null, disc: 0, why: null, shown: 0, total: 0, cut: false };
  return srcOf(id, st, present);
}

/** What a flagged check names, counted only from a list the export did not cut; a cut list falls back to the check's own count. */
function countOf(s: Src, items: number, own: { flagged?: number | null; listed_only?: boolean } | null | undefined): number | null {
  if (!s.rows) return null;
  if (!s.cut) return items;
  return own && own.flagged != null && !own.listed_only ? Number(own.flagged) : null;
}

export function useToday(p: ScreenProps) {
  const { filters, meta, findingsById: by } = p;
  const dates = datesOf(meta, filters.window);
  const streams = useSrc("sf_stream_stale", filters, by), mon = useSrc("sf_cost_resource_monitor_projection", filters, by), cov = useSrc("sf_cost_resource_monitor_coverage", filters, by);
  const auth = useSrc("sf_secx_user_auth_state", filters, by), noMfa = useSrc("sf_sec_users_without_mfa", filters, by);
  const tasks = useSrc("sf_task_failures", filters, by), copy = useSrc("sf_load_copy_errors", filters, by), silent = useSrc("sf_task_silent_failures", filters, by);
  const repl = useSrc("sf_repl_group_health", filters, by);
  const ct = useContract(filters, by), lim = useLimits(filters, by), spend = useSpend(filters, meta, by), change = useChange(filters, by, meta), types = useUserTypes(filters, by);
  const loading = [streams, mon, auth, noMfa, tasks, copy, repl].some((s) => s.loading) || ct.runwayDays.loading || spend.loading || change.loading;

  const run = ct.runwayDays.value, end = ct.daysToEnd.value, runsOut = run != null && end != null && run < end;
  const contractItem: DateItem[] = runsOut ? [{
    key: "contract", kind: "contract", name: "contract", id: null, days: run, passed: run! <= 0, lost: false, when: ct.depletion,
    detail: `${ct.depletion ? `empty about ${fmtDayShort(ct.depletion)}` : "empty before its end date"}, ${ct.endDate ? `ends ${fmtDayShort(ct.endDate)}` : "end date not recorded"}`, check: "sf_cost_contract_balance_burn", row: ct.row,
  }] : [];
  const stream = streamItems(streams.rows), monitors = monitorItems(mon.rows), bypass = bypassItems(auth.rows, dates.dataThrough);
  const items = rankDates([...stream, ...monitors, ...contractItem, ...bypass]);
  const taskList = taskItems(tasks.rows), pipeList = pipeItems(copy.rows), silentFig = silentOf(silent.cut ? null : silent.rows);
  const people = peopleOf(auth.rows, noMfa.rows);
  const hot = new Set(monitors.map((m) => m.name));
  const stopKeys = new Set((cov.rows || []).filter((r) => hot.has(String(r.monitor_name)) && (r.has_suspend === true || r.has_suspend === "true")).map((r) => `${r.account_id}|${r.warehouse_id ?? r.warehouse_name}`));
  const replBad = (repl.rows || []).filter((r) => isFlagged(r) && (num(r.lag_hours) ?? 0) > 0).sort((a, b) => (num(b.lag_hours) ?? 0) - (num(a.lag_hours) ?? 0));

  // The date a role can act on: governance owns the bypass, FinOps the limits and the contract, the CFO the contract.
  const KINDS: Record<string, string[]> = { governance: ["bypass"], finops: ["limit", "contract"], cfo: ["contract"] };
  const nearestFor = (role: string) => items.find((x) => x.kind !== "lost" && (!KINDS[role] || KINDS[role].includes(x.kind))) || null;
  const nearStream = stream.filter((x) => !x.lost && x.days != null).sort((a, b) => a.days! - b.days!)[0] || null;
  const dateLabel = (x: DateItem) => x.kind === "limit" ? (x.passed ? `Limit of monitor ${x.name} is passed` : `Limit of monitor ${x.name} is reached in ${x.days!.toFixed(1)} days`)
    : x.kind === "contract" ? `The contract runs out about ${x.when ? fmtDayShort(x.when) : "soon"}` : `The MFA bypass of ${x.name} ends ${x.when ? fmtDayShort(x.when) : "soon"}`;
  const input = (role: string): TodayIn => { const nearest = nearestFor(role); return {
    role,
    stream: nearStream ? { name: nearStream.name, days: nearStream.days! } : null,
    lostStreams: streams.rows ? stream.filter((x) => x.lost).length : null,
    date: nearest && nearest.kind !== "lost" ? { name: nearest.name, kind: nearest.kind as "limit" | "contract" | "bypass", days: nearest.days, passed: nearest.passed, label: dateLabel(nearest) } : null,
    tasks: countOf(tasks, taskList.length, p.findingsById["sf_task_failures"]?.affected), pipes: countOf(copy, pipeList.length, null),
    spend: spend.total.value, pct: change.pct, stopWarehouses: cov.rows && monitors.length ? stopKeys.size : null, limitsNear: mon.rows ? monitors.length : null,
    people: people ? people.passwordOnly : null, admins: people ? people.admins : null,
    contract: runsOut ? { runsOut: ct.depletion ? fmtDayShort(ct.depletion) : null, endDate: ct.endDate ? fmtDayShort(ct.endDate) : null, short: ct.short.value, currency: ct.currency } : null,
    failoverHours: repl.rows ? (replBad[0] ? num(replBad[0].lag_hours) : 0) : null,
    why: spend.total.why || tasks.why || streams.why,
  }; };
  return { dates, streams, mon, cov, auth, noMfa, tasks, copy, silent, repl, ct, lim, spend, change, types, loading, items, stream, monitors, bypass, taskList, pipeList, silentFig, people, replBad, stopKeys, input, dateLabel };
}
export type TodayT = ReturnType<typeof useToday>;
export { fmtInt, waitsOf };
