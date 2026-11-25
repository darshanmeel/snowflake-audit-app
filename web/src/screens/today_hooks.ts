// web/src/screens/today_hooks.ts -- everything the Today pages read, in one hook, and the input of the headline built from it.
// Money comes from screens/totals.ts, so Today prints the same figures as the cost pages.
import { fmtDayShort, fmtInt } from "../format";
import { useFindingData } from "../components/hooks";
import { datesOf, srcOf, useChange, useContract, useLimits, useSpend, useSrc, useUserTypes, useWaste } from "./totals";
import type { Src } from "./totals";
import { bypassItems, brokenCounts, failoverOf, isOn, pipeItems, rankDates, silentOf, streamItems, taskItems, waitsOf, peopleOf } from "./today_data";
import type { DateItem } from "./today_data";
import { contractItemOf } from "./contract_item";
import type { TodayIn } from "./today_headline";
import type { Filters } from "../types";
import type { ScreenProps } from "./registry";

type ById = ScreenProps["findingsById"];

/** A check read only when `on`: a sub-tab fetches what it shows and nothing else. */
export function useSrcIf(on: boolean, id: string, filters: Filters, byId: ById, limit = 5000): Src {
  const present = on && (!byId || !!byId[id]);
  const st = useFindingData(present ? id : null, filters.window, filters.accountIds, limit);
  if (!on) return { id, loading: false, rows: null, data: null, disc: 0, why: null, shown: 0, total: 0, cut: false, empty: false, truncatedAt: null };
  return srcOf(id, st, present);
}

/** A count taken from a list the export did not cut; a cut list gives no count, never a smaller one. */
const intact = (s: Src, n: number): number | null => (s.rows && !s.cut ? n : null);

export function useToday(p: ScreenProps) {
  const { filters, meta, findingsById: by } = p;
  const dates = datesOf(meta, filters.window);
  const streams = useSrc("sf_stream_stale", filters, by), mon = useSrc("sf_cost_resource_monitor_projection", filters, by), cov = useSrc("sf_cost_resource_monitor_coverage", filters, by);
  const auth = useSrc("sf_secx_user_auth_state", filters, by), noMfa = useSrc("sf_sec_users_without_mfa", filters, by);
  const tasks = useSrc("sf_task_failures", filters, by), copy = useSrc("sf_load_copy_errors", filters, by), silent = useSrc("sf_task_silent_failures", filters, by);
  const repl = useSrc("sf_repl_group_health", filters, by);
  const ct = useContract(filters, by), lim = useLimits(filters, by), spend = useSpend(filters, meta, by), change = useChange(filters, by, meta), types = useUserTypes(filters, by);
  const wasteT = useWaste(by, dates.days);
  const loading = [streams, mon, auth, noMfa, tasks, copy, repl].some((s) => s.loading) || ct.runwayDays.loading || spend.loading || change.loading;

  const ci = contractItemOf(ct), contractItem: DateItem[] = ci ? [ci] : [];
  const stream = streamItems(streams.rows), monitors = lim.pace.items, bypass = bypassItems(auth.rows, dates.dataThrough);
  const items = rankDates([...stream, ...monitors, ...contractItem, ...bypass]);
  const taskList = taskItems(tasks.rows), pipeList = pipeItems(copy.rows), silentFig = silentOf(silent.cut ? null : silent.rows);
  const counts = brokenCounts(taskList, pipeList);
  const people = peopleOf(auth.rows, noMfa.rows);
  const hot = new Set(monitors.map((m) => m.name));
  const stopKeys = new Set((cov.rows || []).filter((r) => hot.has(String(r.monitor_name)) && isOn(r.has_suspend)).map((r) => `${r.account_id}|${r.warehouse_id ?? r.warehouse_name}`));
  const fail = failoverOf(repl.rows);
  const failWhy = repl.why || (repl.rows && !fail ? "every group is not assessed: a group seen only on its primary has no copy to judge" : null);

  // The date a role can act on: FinOps the limits and the contract, the CFO the contract. A bypass end is a date to watch, not a headline.
  const KINDS: Record<string, string[]> = { governance: [], finops: ["limit", "contract"], cfo: ["contract"] };
  const nearestFor = (role: string) => items.find((x) => x.kind !== "lost" && x.kind !== "bypass" && (!KINDS[role] || KINDS[role].includes(x.kind))) || null;
  const nearStream = stream.filter((x) => !x.lost && x.days != null).sort((a, b) => a.days! - b.days!)[0] || null;
  const dateLabel = (x: DateItem) => x.kind === "limit" ? (x.passed ? `Limit of monitor ${x.name} is passed` : `Limit of monitor ${x.name} is reached in ${x.days!.toFixed(1)} days`)
    : x.kind === "contract" ? (ct.state === "exhausted" ? "The prepaid balance is used up" : `The contract runs out about ${x.when ? fmtDayShort(x.when) : "soon"}`) : `The MFA bypass of ${x.name} ends ${x.when ? fmtDayShort(x.when) : "soon"}`;
  const unread = [!streams.rows ? "streams" : null, !mon.rows ? "monitors" : null, ct.state === "not_run" ? "the contract" : null, !auth.rows ? "sign-ins" : null].filter(Boolean) as string[];
  const input = (role: string): TodayIn => { const nearest = nearestFor(role); return {
    role,
    stream: nearStream ? { name: nearStream.name, days: nearStream.days! } : null,
    lostStreams: streams.rows ? stream.filter((x) => x.lost).length : null,
    date: nearest ? { name: nearest.name, kind: nearest.kind as "limit" | "contract" | "bypass", days: nearest.days, passed: nearest.passed, label: dateLabel(nearest) } : null,
    tasks: intact(tasks, counts.tasks), pipes: intact(copy, counts.pipes), loads: intact(copy, counts.loads), tasksPart: counts.tasksPart, pipesPart: counts.pipesPart, loadsPart: counts.loadsPart,
    spend: spend.total.value, pct: change.pct, noEarlier: change.noEarlier, changeWhy: change.why, stopWarehouses: cov.rows && monitors.length ? stopKeys.size : null, limitsNear: lim.pace.n,
    waste: wasteT.waste.value,
    people: people ? people.passwordOnly : null, admins: people ? people.admins : null,
    contract: { state: ct.state, runsOut: ct.depletion ? fmtDayShort(ct.depletion) : null, endDate: ct.endDate ? fmtDayShort(ct.endDate) : null, short: ct.short.value, currency: ct.currency, why: ct.runwayDays.why },
    failover: fail ? (fail.bad[0] ? { name: fail.bad[0].name, kind: fail.bad[0].kind, hours: fail.bad[0].lag } : "none") : null,
    datedRead: !!mon.rows && !!auth.rows && ct.state !== "not_run" && ct.state !== "loading", unread,
    why: spend.total.why || tasks.why || streams.why,
  }; };
  return { wasteT, dates, streams, mon, cov, auth, noMfa, tasks, copy, silent, repl, ct, lim, spend, change, types, loading, items, stream, monitors, bypass, taskList, pipeList, counts, silentFig, people, fail, failWhy, stopKeys, input, dateLabel };
}
export type TodayT = ReturnType<typeof useToday>;
export { fmtInt, waitsOf };
