// web/src/screens/today_main.tsx -- the main tab of Today, one per role: the headline, at most three facts, one picture whose
// title is its finding, at most five actions and one line per kind. Every figure comes from today_hooks.ts and totals.ts; a line
// carries the figure of its own sub-tab. Method text is a hover or the footer, never a grey paragraph.
import React from "react";
import { fmtDayShort, fmtInt, fmtMoney } from "../format";
import { ActionList, LoadingBars, State } from "../components/kit";
import { DrawerBus } from "../components/drawer";
import { areasForRole, roleAreasFor } from "../components/frame_nav";
import { useActions } from "../tabs/tab_actions";
import { BasisFoot, Band, Dash, Fact, Gone, PicTake, days } from "./cost_kit";
import { DayMarks, marksOf } from "./cost_days";
import { Runway } from "./cost-contract.screen";
import { useSplit } from "./cost-who.screen";
import { todayHeadline } from "./today_headline";
import { byWorth, toKitActions } from "./fix_kit";
import { SavingCards } from "./waste_groups";
import { todayList } from "./today_actions";
import { useSrcIf, useToday } from "./today_hooks";
import { kindOfUser, sensitiveOf, waitsOf } from "./today_data";
import type { TodayT } from "./today_hooks";
import type { DateItem } from "./today_data";
import type { ScreenProps } from "./registry";
import "./today.css";

const ROLE_WORD: Record<string, string> = { data_engineer: "data engineer", finops: "FinOps", governance: "governance", cto: "CTO", cfo: "CFO" };
const usd = (v: number) => fmtMoney(v, 0);
const sgn = (v: number) => `${v >= 0 ? "+" : "−"}${usd(Math.abs(v))}`;
const hrs = (v: number) => `${v < 100 ? v.toFixed(1) : fmtInt(Math.round(v))} h`;
const cutWhy = (s: { truncatedAt: number | null; why: string | null }) => (s.truncatedAt != null ? `cut at ${fmtInt(s.truncatedAt)} rows by the export, so no total is taken` : s.why || "the list is cut");

// ─────────── The picture of dates: what is lost, passed or near, on one scale of days
const whatOf = (x: DateItem) => (x.kind === "lost" ? `stream ${x.name}` : x.kind === "limit" ? `monitor ${x.name}` : x.kind === "contract" ? "contract" : `MFA bypass of ${x.name}`);
export function DateLine({ items, goTo }: { items: DateItem[]; goTo?: ScreenProps["goTo"] }) {
  const rows = items.slice(0, 9);
  const max = Math.max(7, ...rows.map((x) => (x.days != null && x.days > 0 ? x.days : 0)));
  return (
    <div className="k-dl" role="list" aria-label="Dates ahead, in days from the data cut-off">
      {rows.map((x) => {
        const at = x.lost ? 0 : x.passed ? 0 : Math.min(1, Math.max(0, (x.days ?? 0) / max));
        const soon = !x.lost && !x.passed && x.days != null && x.days <= 2;
        return (
          <div key={x.key} className="k-dlrow" role="listitem">
            <span className="k-dlname"><button type="button" className="k-rowlink" onClick={() => (x.kind === "contract" ? goTo && goTo({ tab: "cost-contract" }) : DrawerBus.open({ id: x.check, col: x.col, val: x.val } as any))} title={x.detail}>{whatOf(x)}</button></span>
            <span className="k-dltrack"><i className={x.lost || x.passed ? "k-dlbad" : soon ? "k-dlsoon" : "k-dlok"} style={{ left: `${at * 100}%` }} /></span>
            <span className="k-dlwhen">{x.lost ? `lost${x.when ? `, ${fmtDayShort(x.when)}` : ""}` : x.passed ? "passed" : x.days == null ? "no date" : `${days(x.days)} d left`}</span>
          </div>
        );
      })}
      <div className="k-dlax k-xs k-mut"><span>data cut-off</span><span>{`${days(max)} days ahead`}</span></div>
    </div>
  );
}
function datesTitle(t: TodayT): string {
  const lost = t.items.filter((x) => x.lost).length, passed = t.items.filter((x) => !x.lost && x.passed).length;
  const near = t.items.filter((x) => !x.lost && !x.passed && x.days != null).sort((a, b) => a.days! - b.days!)[0];
  const x = [lost ? `${fmtInt(lost)} ${lost === 1 ? "stream lost" : "streams lost"} data already` : null, passed ? `${fmtInt(passed)} ${passed === 1 ? "limit or date is" : "limits or dates are"} passed` : null,
    near ? `the next date is ${days(near.days!)} days away` : null].filter(Boolean);
  return x.length ? x.join("; ") : "Nothing is dated or lost";
}

// ─────────── Lines: one per kind, each a link to its sub-tab, each with the figure of that sub-tab
interface Line { label: string; text: React.ReactNode; to: string }
function Lines({ lines, go }: { lines: Line[]; go: (k: string) => void }) {
  return (
    <section className="k-sec">
      {lines.map((l) => (
        <div key={l.label} className="k-line"><b>{l.label}</b><span>{l.text}</span><button type="button" className="k-textlink" onClick={() => go(l.to)}>Open</button></div>
      ))}
    </section>
  );
}
const curOf = (t: TodayT, v: number) => (t.ct.usd ? usd(v) : `${fmtInt(Math.round(v))} ${t.ct.currency}`);

/** What fails now, per kind, from the CRITICAL rows; a cut list gives no count. */
function brokenLine(t: TodayT): React.ReactNode {
  if (!t.tasks.rows && !t.copy.rows) return <Dash why={t.tasks.why} />;
  if (t.tasks.cut || t.copy.cut) return <Dash why={cutWhy(t.tasks.cut ? t.tasks : t.copy)} />;
  const c = t.counts, part = c.tasksPart + c.pipesPart + c.loadsPart;
  return `${fmtInt(c.tasks)} tasks and ${fmtInt(c.pipes)} pipes fail${c.loads ? `, ${fmtInt(c.loads)} loads into tables` : ""}${part ? `; ${fmtInt(part)} more in part` : ""}${t.silentFig ? `; ${fmtInt(t.silentFig.runs)} failed runs told nobody` : ""}`;
}
function contractLine(t: TodayT): React.ReactNode {
  const ct = t.ct;
  if (ct.state === "exhausted") return "the prepaid balance is used up; usage bills on demand";
  if (ct.state === "not_run" || ct.state === "none") return <Dash why={ct.runwayDays.why} />;
  if (ct.runwayDays.value == null) return <Dash why={ct.runwayDays.why} />;
  return `${ct.balance.value != null ? `${curOf(t, ct.balance.value)} left, ` : ""}lasts ${days(ct.runwayDays.value)} days at the recent burn${ct.short.value != null ? `; ${curOf(t, ct.short.value)} short at the end date` : ""}`;
}
function failLine(t: TodayT): React.ReactNode {
  if (!t.fail) return <Dash why={t.failWhy} />;
  const f = t.fail.bad[0];
  if (!f) return "no failover copy needs a repair";
  return f.kind === "no_copy" ? `${f.name} has no completed refresh` : f.kind === "failed" ? `the latest refresh of ${f.name} failed` : `${f.name} is ${f.lag != null ? `${f.lag.toFixed(0)} h` : "late"} behind${f.schedule != null ? `, its schedule is ${f.schedule < 10 ? f.schedule.toFixed(1) : fmtInt(Math.round(f.schedule))} h` : ", schedule not recorded"}`;
}

function TimeText({ p }: { p: ScreenProps }) {
  const pr = useSrcIf(true, "query_warehouse_pressure", p.filters, p.findingsById);
  if (pr.loading) return <>…</>;
  if (pr.cut) return <Dash why={cutWhy(pr)} />;
  const w = waitsOf(pr.rows);
  if (!w) return <Dash why={pr.why} />;
  const total = w.lock + w.full + w.start;
  return total > 0 ? `queries waited ${hrs(total)}: locks ${hrs(w.lock)}, a full warehouse ${hrs(w.full)}, the warehouse start ${hrs(w.start)}` : "no query waited in this period";
}
function SensText({ p, t }: { p: ScreenProps; t: TodayT }) {
  const s = useSrcIf(true, "sf_gov_sensitive_data_access", p.filters, p.findingsById);
  if (s.loading || t.types.loading) return <>…</>;
  if (s.cut) return <Dash why={cutWhy(s)} />;
  const f = sensitiveOf(s.rows, t.types.types);
  return f ? `${fmtInt(f.reads)} reads of real values on ${fmtInt(f.tables)} tables: ${fmtInt(f.people)} by people, ${fmtInt(f.services)} by services` : <Dash why={s.why || t.types.why} />;
}
function ChangesText({ p }: { p: ScreenProps }) {
  const s = useSrcIf(true, "sf_sec_privileged_grant_changes", p.filters, p.findingsById);
  if (s.loading) return <>…</>;
  if (!s.rows) return <Dash why={s.why} />;
  if (s.cut) return <Dash why={cutWhy(s)} />;
  const n = s.rows.filter((r) => r.status === "CRITICAL" || r.status === "WARN").length;
  return `${fmtInt(n)} ${n === 1 ? "grant of power" : "grants of power"} to confirm`;
}
function WhoText({ p }: { p: ScreenProps }) {
  const sp = useSplit(p);
  if (sp.loading) return <>…</>;
  return sp.ok && sp.pct != null ? `${Math.round(sp.pct)}% of the spend, ${usd(sp.none)}, has no cost center` : <Dash why={sp.why} />;
}

function linesOf(role: string, t: TodayT, p: ScreenProps): Line[] {
  const moneyText = t.change.delta.value != null ? `${sgn(t.change.delta.value)} against the days before${t.change.risers[0] ? `; the largest part is ${t.change.risers[0].svc.toLowerCase().replace(/_/g, " ")}, ${sgn(t.change.risers[0].delta)}` : ""}` : <Dash why={t.change.delta.why} />;
  const riskText = t.people ? `${fmtInt(t.people.passwordOnly)} people sign in with a password only; ${fmtInt(t.people.admins)} are administrators` : <Dash why={t.noMfa.why} />;
  if (role === "finops" || role === "cfo") return [{ label: "Money", text: moneyText, to: "money" }, { label: "Contract", text: contractLine(t), to: "contract" }, { label: "Who pays", text: <WhoText p={p} />, to: "who" }];
  if (role === "governance") return [{ label: "Risk", text: riskText, to: "risk" }, { label: "Sensitive data", text: <SensText p={p} t={t} />, to: "sens" }, { label: "Changes", text: <ChangesText p={p} />, to: "chg" }, { label: "Broken", text: brokenLine(t), to: "broken" }];
  if (role === "cto") return [{ label: "Money", text: moneyText, to: "money" }, { label: "Contract", text: contractLine(t), to: "contract" }, { label: "Failover", text: failLine(t), to: "failover" },
    { label: "All areas", text: `${fmtInt(areasForRole(role).filter((a) => a.id !== "today").length)} areas, one line each`, to: "areas" }];
  return [{ label: "Broken", text: brokenLine(t), to: "broken" }, { label: "Time", text: <TimeText p={p} />, to: "time" }, { label: "Money", text: moneyText, to: "money" }, { label: "Risk", text: riskText, to: "risk" }];
}

// ─────────── Facts, at most three per role
function GovFacts({ p, t }: { p: ScreenProps; t: TodayT }) {
  const s = useSrcIf(true, "sf_gov_sensitive_data_access", p.filters, p.findingsById), n = useSrcIf(true, "sf_sec_network_policy_coverage", p.filters, p.findingsById);
  const pp = t.people;
  const sens = s.loading || t.types.loading ? null : s.cut ? null : sensitiveOf(s.rows, t.types.types);
  const unmaskedCols = s.rows && !s.cut ? new Set(s.rows.filter((r) => String(r.unmasked_columns || "").trim() !== "").flatMap((r) => String(r.unmasked_columns).split(/[;,]\s*/).map((c) => `${r.table_fqn}|${c}`))).size : null;
  const anyIp = n.rows && !n.cut ? n.rows.filter((r) => r.scope === "USER" && kindOfUser(r.user_type, r.user_name) === "person" && !r.effective_policy && r.status !== "NOT_ASSESSED") : null;
  const acctNone = n.rows ? n.rows.some((r) => r.scope === "ACCOUNT" && !r.effective_policy) : false;
  return (
    <>
      <Fact k="People with a password only" scope="acct" v={pp ? `${fmtInt(pp.passwordOnly)}${pp.people != null ? ` of ${fmtInt(pp.people)}` : ""}` : <Dash why={t.noMfa.why} />} n={pp ? `${fmtInt(pp.admins)} are administrators` : undefined} />
      <Fact k="Unmasked sensitive columns read" scope="acct" v={s.loading ? "…" : unmaskedCols != null ? `${fmtInt(unmaskedCols)} columns` : <Dash why={s.cut ? cutWhy(s) : s.why} />} n={sens ? `${fmtInt(sens.reads)} reads on ${fmtInt(sens.tables)} tables` : undefined} />
      <Fact k="Can sign in from any address" scope="acct" v={n.loading ? "…" : anyIp ? `${fmtInt(anyIp.length)} people` : <Dash why={n.cut ? cutWhy(n) : n.why} />} n={anyIp && anyIp.length ? (acctNone ? "no network policy on the account" : "no network policy on the person") : acctNone ? "no network policy on the account" : undefined} />
    </>
  );
}

function factsOf(role: string, t: TodayT, p: ScreenProps) {
  const total = (rows: any[] | null, k: string) => (rows ? new Set(rows.map((x) => String(x[k]))).size : null);
  const totalTasks = total(t.tasks.rows, "task_full_name"), c = t.counts;
  const money = (f: { loading: boolean; value: number | null; why: string | null }) => (f.loading ? "…" : f.value != null ? usd(f.value) : <Dash why={f.why} />);
  const d = t.dates.days;
  const tasksF = <Fact key="t" k="Tasks that fail" scope="acct" v={t.tasks.rows ? (t.tasks.cut ? <Dash why={cutWhy(t.tasks)} /> : `${fmtInt(c.tasks)}${totalTasks != null ? ` of ${fmtInt(totalTasks)} tasks` : " tasks"}`) : <Dash why={t.tasks.why} />}
    n={t.tasks.rows && !t.tasks.cut ? [c.tasksPart ? `${fmtInt(c.tasksPart)} more fail in part` : null, t.silentFig ? `${fmtInt(t.silentFig.runs)} failed runs told nobody` : null].filter(Boolean).join("; ") || undefined : undefined} onClick={() => p.goTo({ tab: "today", subtab: "broken" })} />;
  const streamsF = <Fact key="s" k="Streams" scope="acct" v={t.streams.rows ? `${fmtInt(t.stream.filter((x) => x.lost).length)} lost` : <Dash why={t.streams.why} />}
    n={t.streams.rows ? `${fmtInt(t.stream.filter((x) => !x.lost).length)} more flagged, not yet stale` : undefined} />;
  const filesFailed = t.pipeList.filter((x) => x.kind === "pipe" && x.crit).reduce((a, x) => a + (x.failed || 0), 0);
  const pipesF = <Fact key="p" k="Pipes with failed files" scope="acct" v={t.copy.rows ? (t.copy.cut ? <Dash why={cutWhy(t.copy)} /> : `${fmtInt(c.pipes)} pipes`) : <Dash why={t.copy.why} />}
    n={t.copy.rows && !t.copy.cut ? [filesFailed ? `${fmtInt(filesFailed)} files failed` : null, c.loads ? `${fmtInt(c.loads)} loads into tables fail apart` : null, c.pipesPart ? `${fmtInt(c.pipesPart)} more fail in part` : null].filter(Boolean).join("; ") || undefined : undefined} />;
  const lim = t.lim;
  if (role === "finops") return [
    <Fact key="a" k={`Spend, ${d} days`} scope="acct" v={money(t.spend.total)} n={t.change.pct != null ? `${t.change.pct >= 0 ? "up" : "down"} ${Math.round(Math.abs(t.change.pct))}% on the days before` : t.change.why || undefined} />,
    <Fact key="b" k="Limits passed or on pace" scope="acct" v={lim.pace.n != null ? `${fmtInt(lim.pace.n)} of ${fmtInt(lim.pace.of || 0)} monitors` : <Dash why={t.mon.why || cutWhy(t.mon)} />} onClick={() => p.goTo({ tab: "today", subtab: "contract" })}
      n={[lim.pace.nearest ? (lim.pace.nearest.passed ? `${lim.pace.nearest.name} is passed` : `${lim.pace.nearest.name} in ${days(lim.pace.nearest.days)} days`) : null, lim.pace.notJudged ? `${fmtInt(lim.pace.notJudged)} not judged` : null].filter(Boolean).join("; ") || undefined} />,
    <Fact key="c" k="Nothing stops" scope="acct" v={lim.noStop.n != null ? `${fmtInt(lim.noStop.n)} of ${fmtInt(lim.noStop.of || 0)} warehouses` : lim.noStop.usd.loading ? "…" : <Dash why={lim.noStop.usd.why} />}
      n={[lim.noStop.usd.value != null ? `${usd(lim.noStop.usd.value)} of spend, ${d} days` : lim.noStop.n ? lim.noStop.usd.why : null, lim.noStop.hidden ? `${fmtInt(lim.noStop.hidden)} not visible to this role` : null].filter(Boolean).join("; ") || undefined} />,
  ];
  if (role === "cfo") {
    const ct = t.ct, cur = (v: number) => curOf(t, v);
    return [
      <Fact key="a" k={`Spent, ${d} days`} scope="acct" v={money(t.spend.total)} n={t.change.delta.value != null ? `${sgn(t.change.delta.value)} on the days before` : t.change.delta.why || undefined} />,
      <Fact key="b" k="Contract left" scope="org" v={ct.balance.loading ? "…" : ct.balance.value != null ? cur(ct.balance.value) : <Dash why={ct.balance.why} />} n={ct.burn.value != null ? `${cur(ct.burn.value)} a day at the recent burn` : undefined} />,
      <Fact key="c" k="Short at the end date" scope="org" v={ct.short.loading ? "…" : ct.short.value != null ? cur(ct.short.value) : <Dash why={ct.short.why} />} n={ct.endDate ? `contract ends ${fmtDayShort(ct.endDate)}` : undefined} />,
    ];
  }
  if (role === "governance") return [<GovFacts key="g" p={p} t={t} />];
  if (role === "cto") {
    const f = t.fail && t.fail.bad[0];
    return [tasksF, <Fact key="f" k="Failover copy" scope="acct" v={t.fail ? (f ? (f.kind === "no_copy" ? "no copy" : f.kind === "failed" ? "refresh failed" : f.lag != null ? `${f.lag.toFixed(0)} h behind` : "late") : "none need a repair") : <Dash why={t.failWhy} />} n={f ? f.name : undefined} />,
      <Fact key="m" k={`Spend, ${d} days`} scope="acct" v={money(t.spend.total)} n={t.change.pct != null ? `${t.change.pct >= 0 ? "up" : "down"} ${Math.round(Math.abs(t.change.pct))}%` : undefined} />];
  }
  return [tasksF, streamsF, pipesF];
}

// ─────────── The picture of each role
function Funnel({ t }: { t: TodayT }) {
  const pp = t.people;
  if (!pp) return <Gone title="Sign-ins are not shown" why={t.noMfa.why} />;
  const steps = ([["All people", pp.people], ["No second factor", pp.noMfa], ["of them with a password", pp.withPassword], ["use only a password", pp.passwordOnly], ["and are administrators", pp.admins]] as [string, number | null][]).filter((s) => s[1] != null) as [string, number][];
  const max = Math.max(1, ...steps.map((s) => s[1]));
  return (
    <div className="k-fun" role="img" aria-label={steps.map((s) => `${s[0]} ${s[1]}`).join(", ")}>
      {steps.map(([l, v]) => (
        <React.Fragment key={l}><span>{l}</span><span className="k-funbar"><i className={l === "use only a password" ? "k-funhot" : undefined} style={{ width: `${(100 * v) / max}%` }} /></span><b className="k-num">{fmtInt(v)}</b></React.Fragment>
      ))}
    </div>
  );
}

const NEAR_DAYS = 45;
function Picture({ role, t, p }: { role: string; t: TodayT; p: ScreenProps }) {
  if (role === "cfo") {
    const c = t.ct, run = c.runwayDays.value, end = c.daysToEnd.value;
    if (c.state === "exhausted") return <section className="k-sec"><State tone="warn" title="The prepaid balance is used up">{`Usage bills on demand${c.endDate ? ` until the contract ends on ${fmtDayShort(c.endDate)}` : ""}.`}</State></section>;
    if (c.state === "no_end") return <section className="k-sec"><State tone="warn" title="The contract has no end date in this export">{`The balance lasts ${run != null ? days(run) : "–"} days at the recent burn, with no end date to set it against.`}</State></section>;
    if (run == null || end == null) return <Gone title="The contract is not shown" why={c.runwayDays.why} />;
    return <section className="k-sec"><PicTake title={run < end ? `The balance runs dry ${c.gapDays ?? days(end - run)} days before the contract ends` : "The balance lasts to the end date"} of={`whole organization, in ${c.currency}`} /><Runway c={c} from={t.dates.dataThrough} /></section>;
  }
  if (role === "governance") {
    const pp = t.people;
    return <section className="k-sec"><PicTake title={pp ? `${fmtInt(pp.passwordOnly)}${pp.people != null ? ` of ${fmtInt(pp.people)}` : ""} people get in with a password alone` : "Sign-ins are not shown"} of="people only; services and SYSTEM not counted; sign-ins in the period" /><Funnel t={t} /></section>;
  }
  // Dates far away say nothing today: the spend of each day is drawn instead.
  const near = t.items.some((x) => x.lost || x.passed || (x.days != null && x.days <= NEAR_DAYS));
  if (role === "finops" || (!near && t.spend.days && !t.streams.loading)) {
    const s = t.spend;
    if (!s.days) return <Gone title="Spend per day is not shown" why={s.total.why} />;
    const marks = marksOf(s.service, s.days.map((d) => d.day), s.partialDay), n = new Set(marks.map((m) => m.day)).size;
    return <section className="k-sec"><PicTake title={marks.length ? `${fmtInt(n)} ${n === 1 ? "day stands" : "days stand"} out above ${n === 1 ? "its" : "their"} usual spend` : "No day stands out above its usual spend"} of="filled: the billing line far above its own typical day" /><DayMarks days={s.days} marks={marks} partialDay={s.partialDay} /></section>;
  }
  if (t.streams.loading) return <LoadingBars />;
  if (!t.items.length) {
    const unread = t.input(role).unread;
    if (!t.streams.rows && !t.mon.rows) return <Gone title="Dates are not shown" why={t.streams.why || t.mon.why} />;
    return <PicTake title={unread.length ? `Nothing is lost, passed or dated in what was read; ${unread.join(", ")} not read` : "Nothing is lost, passed or dated in this export"} of="streams, monitors, the contract and MFA bypasses" />;
  }
  return <section className="k-sec"><PicTake title={datesTitle(t)} of="days count from the end of the data" /><DateLine items={t.items} goTo={p.goTo} /></section>;
}

export function TodayMain(p: ScreenProps) {
  const role = p.role || "data_engineer";
  const t = useToday(p);
  const fixList = useActions(p.findingsById, roleAreasFor(role), p.filters);
  const fixes = React.useMemo(() => toKitActions(fixList.actions, t.dates.days), [fixList.actions, t.dates.days]);
  const list = todayList(role, t, fixes, p.goTo, t.dates.days);
  // A quiet day still shows five things to do: the largest of all fixes fill the list.
  const have = new Set(list.actions.flatMap((a) => [a.key, ...((a as any).checks || [])]));
  const acts = [...list.actions, ...(list.actions.length < 5 ? fixes.filter((f) => !have.has(f.key) && !(f.checks || []).some((c) => have.has(c))).sort(byWorth).slice(0, 5 - list.actions.length).map((f) => ({ ...f, group: "More to fix" })) : [])];
  const h = t.loading ? null : todayHeadline(t.input(role));
  const lost = t.stream.filter((x) => x.lost).length;
  const sub = `${ROLE_WORD[role] || role}: ${t.dates.days} days to ${fmtDayShort(t.dates.partialDay || t.dates.dataThrough)}${lost && role !== "cfo" ? `; ${fmtInt(lost)} ${lost === 1 ? "stream lost" : "streams lost"} data already` : ""}`;
  return (
    <div className="k-mainp">
      <Band h={h} text={t.loading ? "…" : undefined} sub={sub} facts={t.loading ? undefined : <>{factsOf(role, t, p)}</>} />
      <Picture role={role} t={t} p={p} />
      {role !== "governance" && <SavingCards p={p} />}
      <section className="k-sec">
        <ActionList actions={acts} rule={list.rule} groups={{ ...list.groups, "More to fix": "from all fixes, the largest first" }} worth="At stake" dataTo={t.dates.asOf} go={<button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "fix-first" })}>All fixes, by kind</button>} />
      </section>
      <Lines lines={linesOf(role, t, p)} go={(k) => p.goTo({ tab: "today", subtab: k })} />
      <BasisFoot basis={`${t.dates.basis}; days left count from the end of ${fmtDayShort(t.dates.dataThrough)}`} partial={t.dates.partialDay ? fmtDayShort(t.dates.partialDay) : null} cut={t.spend.cutAt != null ? `spend is cut at ${fmtInt(t.spend.cutAt)} rows by the export, a lower bound` : null} />
    </div>
  );
}
