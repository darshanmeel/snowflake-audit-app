// web/src/screens/today_tabs.tsx -- the sub-tabs of Today: Broken, Time, Money, Risk, Sensitive data, Changes, Contract,
// Who pays, Failover and All areas. One subject each, a takeaway first, then a picture or the whole list. A figure that is
// not there reads "–" with why; a list the export cut says so and gives no total.
import React from "react";
import { fmtDayShort, fmtInt, fmtMoney, fmtTimeShort } from "../format";
import { Gap, LoadingBars, LoadingRows, State, Take, UserName } from "../components/kit";
import { ChangeBars, WaitBars } from "../components/pics";
import { CxTable } from "../components/cx";
import { DrawerBus } from "../components/drawer";
import { numOrZero, useDims, warehouseName } from "../components/hooks";
import { areasForRole } from "../components/frame_nav";
import { MARK_WORD, areaFacts } from "../components/frame_menu";
import { serviceWords } from "../tabs/tab_cost";
import { Band, CheckLink, CutNote, Dash, Gone, days } from "./cost_kit";
import { Runway } from "./cost-contract.screen";
import { useSplit } from "./cost-who.screen";
import { DateLine, datesTitle } from "./today_main";
import { useToday, useSrcIf } from "./today_hooks";
import { failoverOf, isFlagged, num, scheduleHours, sensitiveOf, waitsOf } from "./today_data";
import { useWaste } from "./totals";
import type { ScreenProps } from "./registry";

const open = (id: string, col?: string, val?: string) => () => DrawerBus.open({ id, col, val } as any);
const hrs = (v: number) => `${v < 100 ? v.toFixed(1) : fmtInt(Math.round(v))} h`;
const usd = (v: number) => fmtMoney(v, 0);
const sgn = (v: number) => `${v >= 0 ? "+" : "−"}${usd(Math.abs(v))}`;

// ─────────── Broken
export function Broken(p: ScreenProps) {
  const t = useToday(p);
  if (t.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  const lost = t.stream.filter((x) => x.lost);
  const rows = [
    ...lost.map((x) => ({ key: x.key, state: "Lost", crit: true, name: x.name, what: `stream, ${x.detail}`, last: x.when ? `lost ${fmtDayShort(x.when)}` : null, check: x.check, col: x.col, val: x.val })),
    ...t.taskList.map((x) => ({ key: x.key, state: /^.*stopped, last ran/.test(x.detail) ? "Stopped" : x.crit ? "Fails now" : "Fails in part", crit: x.crit, name: x.name, what: `task, ${x.detail}`, last: x.row.last_success_time ? fmtTimeShort(x.row.last_success_time) : null, check: x.check, col: x.col, val: x.val })),
    ...t.pipeList.map((x) => ({ key: x.key, state: x.crit ? "Drops files" : "Drops some files", crit: x.crit, name: x.name, what: `${x.kind === "pipe" ? "pipe" : "bulk load into a table"}, ${x.detail}`, last: null as string | null, check: x.check, col: x.col, val: x.val })),
  ];
  const n = rows.length, cc = t.counts, now = cc.tasks + cc.pipes + cc.loads, part = cc.tasksPart + cc.pipesPart + cc.loadsPart;
  const s = t.silentFig;
  if (!t.tasks.rows && !t.copy.rows && !t.streams.rows) return <><Band text="What is broken is not shown" /><Gone title="No failing task, pipe or stream to list" why={t.tasks.why || t.copy.why} /></>;
  const cutAny = t.tasks.cut || t.copy.cut;
  return (
    <div>
      <Band text={cutAny ? "The export cut the list of failures, so no count is taken from it" : n ? `${fmtInt(now)} ${now === 1 ? "thing fails" : "things fail"} now and ${fmtInt(part)} in part${lost.length ? `; ${lost.length === 1 ? "the data of 1 stream is" : `the data of ${fmtInt(lost.length)} streams is`} gone` : ""}` : "Nothing is broken in this export"} />
      {t.items.length > 0 && <><Take title={datesTitle(t)} of="days count from the end of the data" /><DateLine items={t.items} goTo={p.goTo} /></>}
      <Take title="Every failing task, pipe and stream, the worst first" of="what failed; who reads it is not mapped" />
      <CxTable ariaLabel="Broken now" cols={[{ label: "State" }, { label: "What" }, { label: "Last good" }]}
        rows={rows.map((r) => ({ key: r.key, status: r.crit ? "CRITICAL" : "WARN", onOpen: open(r.check, r.col, r.val), cells: [r.state, <span key="n"><b>{r.name}</b> <span className="k-xs k-mut">{r.what}</span></span>, r.last || <Gap>not recorded</Gap>] }))}
        n={25} noun="rows" empty="No task, pipe or stream is flagged." />
      <CutNote s={t.tasks} /><CutNote s={t.copy} />
      <Take level={3} title={s ? `${fmtInt(s.runs)} failed runs told nobody` : "Failed runs told nobody are not shown"} of={s ? `${fmtInt(s.roots)} root tasks have no alert; the list of tasks that fail quietly is in Checks` : t.silent.cut ? "the check's list is cut by the export: no total is taken from it" : t.silent.why} />
    </div>
  );
}

// ─────────── Time
export function Time(p: ScreenProps) {
  const pr = useSrcIf(true, "query_warehouse_pressure", p.filters, p.findingsById), lk = useSrcIf(true, "sf_query_blocked_lock_waits", p.filters, p.findingsById);
  const dims = useDims();
  if (pr.loading) return <><Band text="…" /><LoadingBars /></>;
  const w = waitsOf(pr.cut ? null : pr.rows);
  if (!w) return <><Band text="Waiting time is not shown" /><Gone title="No waiting time to draw" why={pr.cut ? "the list is cut by the export" : pr.why} /><CutNote s={pr} /></>;
  const total = w.lock + w.full + w.start;
  const per = (pr.rows || []).map((r) => ({ id: String(r.warehouse_id), lock: (num(r.blocked_s_sum) ?? 0) / 3600, full: (num(r.waiting_at_capacity_s_sum) ?? 0) / 3600, start: (num(r.waiting_for_compute_s_sum) ?? 0) / 3600, compile: (num(r.compile_s_sum) ?? 0) / 3600 }))
    .sort((a, b) => b.lock + b.full + b.start - (a.lock + a.full + a.start) || a.id.localeCompare(b.id));
  const shown = per.slice(0, 6), rest = per.slice(6);
  const rows = shown.map((x) => ({ key: x.id, name: <span>{warehouseName(dims, x.id)}<span className="k-xs k-mut">{` (${x.id})`}</span></span>, lock: x.lock, full: x.full, start: x.start, compile: x.compile }));
  if (rest.length) rows.push({ key: "rest", name: <span>{`${fmtInt(rest.length)} other warehouses, together`}</span>, lock: rest.reduce((a, x) => a + x.lock, 0), full: rest.reduce((a, x) => a + x.full, 0), start: rest.reduce((a, x) => a + x.start, 0), compile: rest.reduce((a, x) => a + x.compile, 0) });
  const worstLock = lk.rows && !lk.cut ? [...lk.rows].sort((a, b) => numOrZero(b.blocked_minutes) - numOrZero(a.blocked_minutes))[0] : null;
  const lockAll = lk.rows && lk.rows[0] ? num(lk.rows[0].account_blocked_minutes) : null;
  const biggest = [["locks", w.lock], ["a free slot", w.full], ["the warehouse start", w.start]].sort((a: any, b: any) => b[1] - a[1])[0] as [string, number];
  return (
    <div>
      <Band text={total > 0 ? `Queries waited ${hrs(total)}: most of it for ${biggest[0]}` : "No query waited in this period"} />
      <Take title={`Locks ${hrs(w.lock)}, no free slot ${hrs(w.full)}, warehouse start ${hrs(w.start)}`} of="query hours: queries waiting at the same time count each" />
      <WaitBars rows={rows} fmt={hrs} label="Hours queries waited, by warehouse" />
      {worstLock && w.lock > 0 && (
        <p className="k-sm">{`The longest lock wait is on ${String(worstLock.object_name)}: ${hrs(numOrZero(worstLock.blocked_minutes) / 60)}${lockAll ? `, ${Math.round((100 * numOrZero(worstLock.blocked_minutes)) / lockAll)}% of the lock wait of the account` : ""}, ${fmtInt(numOrZero(worstLock.blocked_statements))} statements. `}
          <CheckLink id="sf_query_blocked_lock_waits" col="object_name" val={String(worstLock.object_name)}>Open the row</CheckLink></p>
      )}
      <p className="k-xs k-mut">{`Compile ${hrs(w.compile)}, apart from the waits.`}</p>
    </div>
  );
}

// ─────────── Money
export function Money(p: ScreenProps) {
  const t = useToday(p), wst = useWaste(p.findingsById, t.dates.days);
  if (t.loading) return <><Band text="…" /><LoadingBars /></>;
  const mv = t.change.movers;
  if (!mv) return <><Band text="What moved the spend is not shown" /><Gone title="No change to draw" why={t.change.delta.why} /></>;
  const sorted = [...mv.all].filter((g) => Math.max(g.cur, g.prev) >= 0.5).sort((a, b) => Math.max(b.cur, b.prev) - Math.max(a.cur, a.prev) || a.svc.localeCompare(b.svc));
  const n = sorted.length <= 8 ? 8 : 7, shown = sorted.slice(0, n), rest = sorted.slice(n), most = [...sorted].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0];
  const rows = shown.map((g) => ({ key: g.svc, name: <CheckLink id="cost_period_over_period" col="billing_origin_product" val={g.svc}>{serviceWords(g.svc)}</CheckLink>, before: g.prev, now: g.cur, hot: g === most }));
  if (rest.length) rows.push({ key: "rest", name: <span>{`${fmtInt(rest.length)} smaller ${rest.length === 1 ? "service" : "services"}`}</span>, before: rest.reduce((a, g) => a + g.prev, 0), now: rest.reduce((a, g) => a + g.cur, 0), hot: false });
  const top = [...sorted].sort((a, b) => b.delta - a.delta)[0], lead = shown[0];
  return (
    <div>
      <Band text={lead ? `${serviceWords(lead.svc)} is ${mv.cur > 0 ? Math.round(100 * lead.cur / mv.cur) : 0}% of the spend, ${usd(lead.cur)}, ${sgn(lead.delta)}${top && top !== lead && top.delta >= 0.5 ? `; the largest rise is ${serviceWords(top.svc)}, ${sgn(top.delta)}` : ""}` : `Spend ${mv.delta >= 0 ? "rose" : "fell"} by ${usd(Math.abs(mv.delta))}`} />
      <Take title="Spend per billing line, before and now" of={`this account, ${t.dates.days} days against the ${t.dates.days} before, metered at your effective rate`} go={<button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "cost-change" })}>Spend &amp; change</button>} />
      <ChangeBars rows={rows} fmt={usd} words={["before", "now"]} label="Spend per billing line, before and now" />
      <Take level={3} title="Three figures, each on its own" of="not added up: the same money can be in two of them" />
      <div className="k-facts">
        {([["Possible waste", wst.waste, "stop waste", `${t.dates.days} days`], ["Possible saving", wst.saving, "save", `${t.dates.days} days`], ["Storage to clear", wst.storage, "save", "a month"]] as const).map(([k, f, kind, basis]) => (
          <div key={k} className="k-fact"><span className="k-k">{k}</span><span className="k-v">{f.value != null ? usd(f.value) : <Dash why={f.why} />}</span><span className="k-n"><span className={`k-kc k-${kind === "save" ? "save" : "cut"}`}>{kind}</span>{` ${basis}, ${f.source}`}</span></div>
        ))}
      </div>
    </div>
  );
}

// ─────────── Risk
export function Risk(p: ScreenProps) {
  const t = useToday(p);
  if (t.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  const pp = t.people;
  if (!pp) return <><Band text="Sign-ins are not shown" /><Gone title="No sign-in data" why={t.noMfa.why} /></>;
  const rowOf = new Map((t.noMfa.rows || []).map((r) => [String(r.user_name), r]));
  return (
    <div>
      <Band text={`${fmtInt(pp.passwordOnly)}${pp.people != null ? ` of ${fmtInt(pp.people)}` : ""} people get in with a password alone`} />
      <Take title="People who sign in with a password and no second factor" of="people only, administrators first" />
      <CxTable ariaLabel="People with a password only" chart="Password sign-ins" cols={[{ label: "Person" }, { label: "Administrator roles" }, { label: "Password sign-ins", num: true }, { label: "Last sign-in" }]}
        rows={pp.names.map((n) => { const r = rowOf.get(n)!; return { key: n, status: String(r.admin_roles || "") ? "CRITICAL" : "WARN", onOpen: open("sf_sec_users_without_mfa", "user_name", n),
          cells: [<UserName key="u" name={n} type={r.user_type} />, String(r.admin_roles || "") || "none", fmtInt(numOrZero(r.password_only_logins)), r.last_success_login ? fmtTimeShort(r.last_success_login) : <Gap>not recorded</Gap>] }; })}
        n={25} noun="people" empty="Nobody signs in with a password only." />
      <CutNote s={t.noMfa} />
      {t.bypass.length > 0 && <><Take level={3} title={`${fmtInt(t.bypass.length)} MFA ${t.bypass.length === 1 ? "bypass" : "bypasses"} in force`} of="a bypass lets a person in without the second factor until its date" />
        <CxTable ariaLabel="MFA bypasses" cols={[{ label: "Person" }, { label: "Runs to" }]} rows={t.bypass.map((b) => ({ key: b.key, onOpen: open(b.check, b.col, b.val), cells: [<UserName key="u" name={b.name} type={b.row ? b.row.user_type : null} />, b.when ? fmtDayShort(b.when) : <Gap>not recorded</Gap>] }))} /></>}
    </div>
  );
}

// ─────────── Sensitive data
export function Sensitive(p: ScreenProps) {
  const t = useToday(p), s = useSrcIf(true, "sf_gov_sensitive_data_access", p.filters, p.findingsById);
  if (s.loading || t.types.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  const fig = s.cut ? null : sensitiveOf(s.rows, t.types.types);
  if (!fig) return <><Band text="Reads of sensitive data are not shown" /><Gone title="No reads to count" why={s.cut ? "the list is cut by the export: no total is taken from it" : s.why || t.types.why} /><CutNote s={s} /></>;
  const by = new Map<string, number>();
  (s.rows || []).filter((r) => String(r.unmasked_columns || "").trim() !== "").forEach((r) => by.set(String(r.table_fqn), (by.get(String(r.table_fqn)) || 0) + numOrZero(r.queries)));
  const tables = [...by.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return (
    <div>
      <Band text={`${fmtInt(fig.reads)} reads of real values on ${fmtInt(fig.tables)} tables: ${fmtInt(fig.people)} by people, ${fmtInt(fig.services)} by services, ${fmtInt(fig.system)} by SYSTEM${fig.unknown ? `, ${fmtInt(fig.unknown)} kind not recorded` : ""}`} />
      <Take title="Tables whose sensitive columns were read unmasked, the most reads first" of="a read: at least one sensitive column came back with its real value" />
      <CxTable ariaLabel="Unmasked reads by table" chart="Reads" cols={[{ label: "Table" }, { label: "Reads", num: true }]} rows={tables.map(([n, q]) => ({ key: n, onOpen: open("sf_gov_sensitive_data_access", "table_fqn", n), cells: [n, fmtInt(q)] }))} n={20} noun="tables" empty="No sensitive column was read unmasked." />
    </div>
  );
}

// ─────────── Changes
export function Changes(p: ScreenProps) {
  const s = useSrcIf(true, "sf_sec_privileged_grant_changes", p.filters, p.findingsById);
  if (s.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  if (!s.rows) return <><Band text="Changes are not shown" /><Gone title="No changes to list" why={s.why} /></>;
  const rows = s.rows.filter(isFlagged).sort((a, b) => String(b.change_time).localeCompare(String(a.change_time)));
  return (
    <div>
      <Band text={`${fmtInt(rows.length)} grants of power to confirm`} />
      <Take title="Grants of power, the latest first" of="each one is a change to confirm with the person or service that made it" />
      <CxTable ariaLabel="Privileged grant changes" cols={[{ label: "When" }, { label: "Change" }, { label: "To" }, { label: "On" }, { label: "By" }]}
        rows={rows.map((r, i) => ({ key: `${r.change_time}|${i}`, status: r.status, onOpen: open("sf_sec_privileged_grant_changes", "grantee", String(r.grantee)), cells: [fmtTimeShort(r.change_time), `${String(r.change_type || "").toLowerCase()} ${String(r.privilege || "")}`, String(r.grantee || ""), `${String(r.object_type || "")} ${String(r.object_name || "")}`.trim(), String(r.user_name || r.granted_by_role || "") || <Gap>not recorded</Gap>] }))}
        n={25} noun="changes" empty="No change of power is flagged." />
      <CutNote s={s} />
    </div>
  );
}

// ─────────── Contract and limits
export function Contract(p: ScreenProps) {
  const t = useToday(p);
  if (t.loading) return <><Band text="…" /><LoadingBars /></>;
  const c = t.ct, pace = t.lim.pace, run = c.runwayDays.value, end = c.daysToEnd.value;
  const band = c.state === "exhausted" ? "The prepaid balance is used up; usage bills on demand" : run != null && end != null ? (run < end ? `The balance runs dry ${c.gapDays ?? days(end - run)} days before the contract ends` : "The balance lasts to the end date")
    : c.state === "no_end" ? "The contract has no end date in this export" : "The contract is not shown";
  const rows = [...pace.items, ...pace.idle];
  return (
    <div>
      <Band text={band} />
      {c.state === "exhausted" ? <State tone="warn" title="The prepaid balance is used up">{`Usage bills on demand${c.endDate ? ` until the contract ends on ${fmtDayShort(c.endDate)}` : ""}.`}</State>
        : run != null && end != null ? <><Take title="The balance against the days to the end date" of={`whole organization, in ${c.currency}`} /><Runway c={c} from={t.dates.dataThrough} /></> : <Gone title="The contract is not shown" why={c.runwayDays.why} />}
      <Take level={3} title={pace.n != null ? `${fmtInt(pace.n)} of ${fmtInt(pace.of || 0)} monitors are passed or on pace to pass their quota${pace.notJudged ? `; ${fmtInt(pace.notJudged)} not judged` : ""}` : "Monitors are not shown"} of="one that only notifies stops nothing" />
      {pace.n != null ? <CxTable ariaLabel="Monitors passed or near their quota" cols={[{ label: "Monitor" }, { label: "Days left", num: true }, { label: "Now" }]}
        rows={rows.map((x) => ({ key: x.key, status: x.row ? (x.passed ? "CRITICAL" : x.row.status) : null, onOpen: open(x.check, x.col, x.val), cells: [x.name, x.passed ? "passed" : x.days == null ? "–" : days(x.days), x.detail] }))} empty="No monitor is passed or on pace to pass its quota." /> : <Gone title="No monitors to list" why={t.mon.why || (t.mon.cut ? "the list is cut by the export" : null)} />}
      <CutNote s={t.mon} />
    </div>
  );
}

// ─────────── Who pays
export function Who(p: ScreenProps) {
  const sp = useSplit(p);
  if (sp.loading) return <><Band text="…" /><LoadingBars /></>;
  if (!sp.ok) return <><Band text="The split by cost center is not shown" /><Gone title="No split to draw" why={sp.why} /></>;
  const tot = sp.total || 0;
  return (
    <div>
      <Band text={sp.pct != null ? `${Math.round(sp.pct)}% of the spend, ${usd(sp.none)}, has no cost center` : "The split by cost center"} />
      <Take title="Spend by cost center, the largest first" of="this account; spend with no cost center tag is the last row" go={<button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "cost-who" })}>Who pays</button>} />
      <CxTable ariaLabel="Spend by cost center" chart="Spend" cols={[{ label: "Cost center" }, { label: "Spend", num: true }, { label: "Share", num: true }]}
        rows={[...sp.centers.map((c) => ({ key: c.name, cells: [c.name, usd(c.usd), tot ? `${Math.round((100 * c.usd) / tot)}%` : "–"] })), { key: "none", cells: [<span key="n">No cost center</span>, usd(sp.none), tot ? `${Math.round((100 * sp.none) / tot)}%` : "–"] }]} n={15} noun="cost centers" />
    </div>
  );
}

// ─────────── Failover
export function Failover(p: ScreenProps) {
  const s = useSrcIf(true, "sf_repl_group_health", p.filters, p.findingsById);
  if (s.loading) return <><Band text="…" /><LoadingRows rows={5} /></>;
  if (!s.rows) return <><Band text="Failover is not shown" /><Gone title="No groups to list" why={s.why} /></>;
  const f = failoverOf(s.rows);
  if (!f) return <><Band text="Failover is not shown" /><Gone title="No group to judge" why="every group is not assessed: a group seen only on its primary has no copy to judge" /></>;
  const rows = [...s.rows].sort((a, b) => (num(b.lag_hours) ?? -1) - (num(a.lag_hours) ?? -1) || String(a.group_name).localeCompare(String(b.group_name)));
  const badBy = new Map(f.bad.map((x) => [x.name, x.kind])), verdict = (r: Record<string, any>) => (r.status === "NOT_ASSESSED" ? r.status : badBy.has(String(r.group_name)) ? (badBy.get(String(r.group_name)) === "behind" ? "WARN" : "CRITICAL") : "OK");
  const top = f.bad[0], sched = (h: number | null) => (h == null ? "schedule not recorded" : `its schedule is ${h < 10 ? h.toFixed(1) : fmtInt(Math.round(h))} h`);
  return (
    <div>
      <Band text={s.cut ? "The export cut the groups, so no verdict is taken from the list" : top ? (top.kind === "no_copy" ? `${top.name} has no completed refresh` : top.kind === "failed" ? `The latest refresh of ${top.name} failed` : `${top.name} is ${top.lag != null ? `${top.lag.toFixed(0)} h` : "late"} behind, ${sched(top.schedule)}`) : "No failover or replication group needs a repair"} />
      <Take title="Every replication and failover group, the furthest behind first" of="behind: time since the last good copy" />
      <CxTable ariaLabel="Replication and failover groups" cols={[{ label: "Group" }, { label: "Kind" }, { label: "Behind", num: true }, { label: "Schedule", num: true }, { label: "Refreshes failed", num: true }]}
        rows={rows.map((r) => ({ key: String(r.group_name), status: verdict(r), onOpen: open("sf_repl_group_health", "group_name", String(r.group_name)), cells: [String(r.group_name), String(r.group_type || r.kind || "") || <Gap>not recorded</Gap>, num(r.lag_hours) == null ? <Gap>not recorded</Gap> : hrs(num(r.lag_hours)!),
          num(scheduleOf(r)) == null ? <Gap>not recorded</Gap> : hrs(num(scheduleOf(r))!), num(r.refreshes) == null ? "–" : `${fmtInt(num(r.failed_refreshes) ?? 0)} of ${fmtInt(num(r.refreshes)!)}`] }))} n={20} noun="groups" />
      <CutNote s={s} />
    </div>
  );
}
const scheduleOf = (r: Record<string, any>) => scheduleHours(r.replication_schedule);

// ─────────── All areas
export function Areas(p: ScreenProps) {
  const facts = React.useMemo(() => areaFacts(p.role, p.findings, p.meta), [p.role, p.findings, p.meta]);
  const areas = areasForRole(p.role).filter((a) => a.id !== "today");
  return (
    <div>
      <Band text={`One line for each of ${fmtInt(areas.length)} areas`} />
      <Take title="The worst finding of each area, in plain words" of="a mark: act now, or look" />
      <CxTable ariaLabel="Areas" cols={[{ label: "Area" }, { label: "Mark" }, { label: "Worst finding" }]}
        rows={areas.map((a) => { const f = facts[a.id]; return { key: a.id, onOpen: () => p.goTo({ tab: a.topics[0].id }), cells: [a.label, f && f.mark ? MARK_WORD[f.mark] : "–", f && f.fact ? f.fact : <Dash why="no check of this area ran" />] }; })} />
    </div>
  );
}
