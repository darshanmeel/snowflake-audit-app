// web/src/screens/today_main.tsx -- the main tab of Today, one per role: the headline, at most three facts, one picture whose
// title is its finding, at most five actions and one line per kind. Every figure comes from today_hooks.ts and totals.ts.
import React from "react";
import { fmtDayShort, fmtInt, fmtMoney } from "../format";
import { ActionList, LoadingBars, Take } from "../components/kit";
import { DrawerBus } from "../components/drawer";
import { roleAreasFor } from "../components/frame_nav";
import { useActions } from "../tabs/tab_actions";
import { BasisFoot, Band, Dash, Fact, Gone, days } from "./cost_kit";
import { DayMarks, marksOf } from "./cost_days";
import { Runway } from "./cost-contract.screen";
import { todayHeadline } from "./today_headline";
import { toKitActions } from "./fix_kit";
import { todayList } from "./today_actions";
import { useToday } from "./today_hooks";
import type { TodayT } from "./today_hooks";
import type { DateItem } from "./today_data";
import type { ScreenProps } from "./registry";
import "./today.css";

const ROLE_WORD: Record<string, string> = { data_engineer: "data engineer", finops: "FinOps", governance: "governance", cto: "CTO", cfo: "CFO" };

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

// ─────────── Lines: one per kind, each a link to its sub-tab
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
const usd = (v: number) => fmtMoney(v, 0);
const sgn = (v: number) => `${v >= 0 ? "+" : "−"}${usd(Math.abs(v))}`;

function linesOf(role: string, t: TodayT): Line[] {
  const brokenText = t.tasks.rows || t.copy.rows
    ? `${fmtInt(t.taskList.length)} tasks and ${fmtInt(t.pipeList.length)} pipes fail${t.silentFig ? `; ${fmtInt(t.silentFig.runs)} failed runs told nobody` : ""}` : <Dash why={t.tasks.why} />;
  const moneyText = t.change.delta.value != null ? `${sgn(t.change.delta.value)} against the days before${t.change.risers[0] ? `; the largest part is ${t.change.risers[0].svc.toLowerCase().replace(/_/g, " ")}, ${sgn(t.change.risers[0].delta)}` : ""}` : <Dash why={t.change.delta.why} />;
  const ct = t.ct;
  const contractText = ct.runwayDays.value != null ? `${ct.balance.value != null ? `${ct.usd ? usd(ct.balance.value) : `${fmtInt(Math.round(ct.balance.value))} ${ct.currency}`} left, ` : ""}lasts ${days(ct.runwayDays.value)} days at the recent burn${ct.short.value != null ? `; ${ct.usd ? usd(ct.short.value) : `${fmtInt(Math.round(ct.short.value))} ${ct.currency}`} short at the end date` : ""}` : <Dash why={ct.runwayDays.why} />;
  const failText = t.repl.rows ? (t.replBad[0] ? `${String(t.replBad[0].group_name)} is ${Number(t.replBad[0].lag_hours).toFixed(0)} h behind` : "no failover copy is behind") : <Dash why={t.repl.why} />;
  const riskText = t.people ? `${fmtInt(t.people.passwordOnly)} people sign in with a password only; ${fmtInt(t.people.admins)} are administrators` : <Dash why={t.noMfa.why} />;
  if (role === "finops" || role === "cfo") return [{ label: "Money", text: moneyText, to: "money" }, { label: "Contract", text: contractText, to: "contract" }, { label: "Who pays", text: "Spend by cost center and what has none", to: "who" }];
  if (role === "governance") return [{ label: "Risk", text: riskText, to: "risk" }, { label: "Sensitive data", text: "Who read real values, people and services apart", to: "sens" }, { label: "Changes", text: "Grants of power to confirm", to: "chg" }, { label: "Broken", text: brokenText, to: "broken" }];
  if (role === "cto") return [{ label: "Money", text: moneyText, to: "money" }, { label: "Contract", text: contractText, to: "contract" }, { label: "Failover", text: failText, to: "failover" }, { label: "All areas", text: "One line for each area of the menu", to: "areas" }];
  return [{ label: "Broken", text: brokenText, to: "broken" }, { label: "Time", text: "Where queries lose time: locks, the queue, the warehouse start", to: "time" }, { label: "Money", text: moneyText, to: "money" }, { label: "Risk", text: riskText, to: "risk" }];
}

// ─────────── Facts, at most three per role
function factsOf(role: string, t: TodayT, p: ScreenProps) {
  const rows = (r: { rows: any[] | null } , k: string) => (r.rows ? new Set(r.rows.map((x) => String(x[k]))).size : null);
  const totalTasks = rows(t.tasks, "task_full_name"), totalPipes = t.copy.rows ? new Set(t.copy.rows.map((x) => String(x.pipe_full_name || x.table_full_name || ""))).size : null;
  const money = (f: { loading: boolean; value: number | null; why: string | null }) => (f.loading ? "…" : f.value != null ? usd(f.value) : <Dash why={f.why} />);
  const tasksF = <Fact key="t" k="Tasks that fail" scope="acct" v={t.tasks.rows ? `${fmtInt(t.taskList.length)}${totalTasks != null && !t.tasks.cut ? ` of ${fmtInt(totalTasks)} tasks` : " tasks"}` : <Dash why={t.tasks.why} />}
    n={t.silentFig ? `${fmtInt(t.silentFig.runs)} failed runs told nobody` : undefined} onClick={() => p.goTo({ tab: "today", subtab: "broken" })} />;
  const streamsF = <Fact key="s" k="Streams" scope="acct" v={t.streams.rows ? `${fmtInt(t.stream.filter((x) => x.lost).length)} lost` : <Dash why={t.streams.why} />}
    n={t.streams.rows ? `${fmtInt(t.stream.filter((x) => !x.lost).length)} more flagged, not yet stale` : undefined} />;
  const pipesF = <Fact key="p" k="Pipes with failed files" scope="acct" v={t.copy.rows ? `${fmtInt(t.pipeList.length)}${totalPipes != null && !t.copy.cut ? ` of ${fmtInt(totalPipes)} pipes` : " pipes"}` : <Dash why={t.copy.why} />}
    n={t.pipeList.length ? `${fmtInt(t.pipeList.reduce((a, x) => a + (x.failed || 0), 0))} files failed` : undefined} />;
  if (role === "finops") return [
    <Fact key="a" k="Spend, 30 days" scope="acct" v={money(t.spend.total)} n={t.change.pct != null ? `${t.change.pct >= 0 ? "up" : "down"} ${Math.round(Math.abs(t.change.pct))}% on the days before` : t.change.delta.why || undefined} />,
    <Fact key="b" k="Limits passed or close" scope="acct" v={t.mon.rows ? `${fmtInt(t.monitors.length)} of ${fmtInt(t.mon.rows.length)} monitors` : <Dash why={t.mon.why} />} onClick={() => p.goTo({ tab: "today", subtab: "contract" })}
      n={t.lim.pace.nearest ? `${t.lim.pace.nearest.name} in ${days(t.lim.pace.nearest.days)} days` : undefined} />,
    <Fact key="c" k="Nothing stops" scope="acct" v={t.lim.noStop.n != null ? `${fmtInt(t.lim.noStop.n)} of ${fmtInt(t.lim.noStop.of || 0)} warehouses` : "…"} n={t.lim.noStop.usd.value != null ? `${usd(t.lim.noStop.usd.value)} of spend, 30 days` : t.lim.noStop.usd.why || undefined} />,
  ];
  if (role === "cfo") {
    const c = t.ct, cur = (v: number) => (c.usd ? usd(v) : `${fmtInt(Math.round(v))} ${c.currency}`);
    return [
      <Fact key="a" k="Spent, 30 days" scope="acct" v={money(t.spend.total)} n={t.change.delta.value != null ? `${sgn(t.change.delta.value)} on the days before` : t.change.delta.why || undefined} />,
      <Fact key="b" k="Contract left" scope="org" v={c.balance.loading ? "…" : c.balance.value != null ? cur(c.balance.value) : <Dash why={c.balance.why} />} n={c.burn.value != null ? `${cur(c.burn.value)} a day at the recent burn` : undefined} />,
      <Fact key="c" k="Short at the end date" scope="org" v={c.short.loading ? "…" : c.short.value != null ? cur(c.short.value) : <Dash why={c.short.why} />} n={c.endDate ? `contract ends ${fmtDayShort(c.endDate)}` : undefined} />,
    ];
  }
  if (role === "governance") {
    const pp = t.people;
    return [
      <Fact key="a" k="People with a password only" scope="acct" v={pp ? `${fmtInt(pp.passwordOnly)}${pp.people != null ? ` of ${fmtInt(pp.people)}` : ""}` : <Dash why={t.noMfa.why} />} n="people only; services and SYSTEM not counted" />,
      <Fact key="b" k="Of them administrators" scope="acct" v={pp ? fmtInt(pp.admins) : <Dash why={t.noMfa.why} />} />,
      <Fact key="c" k="MFA bypass in force" scope="acct" v={t.auth.rows ? fmtInt(t.bypass.length) : <Dash why={t.auth.why} />} n={t.bypass[0] && t.bypass[0].when ? `the first ends ${fmtDayShort(t.bypass[0].when)}` : undefined} />,
    ];
  }
  if (role === "cto") return [tasksF, <Fact key="f" k="Failover copy" scope="acct" v={t.repl.rows ? (t.replBad[0] ? `${Number(t.replBad[0].lag_hours).toFixed(0)} h behind` : "none behind") : <Dash why={t.repl.why} />} n={t.replBad[0] ? String(t.replBad[0].group_name) : undefined} />,
    <Fact key="m" k="Spend, 30 days" scope="acct" v={money(t.spend.total)} n={t.change.pct != null ? `${t.change.pct >= 0 ? "up" : "down"} ${Math.round(Math.abs(t.change.pct))}%` : undefined} />];
  return [tasksF, streamsF, pipesF];
}

// ─────────── The picture of each role
function Funnel({ t }: { t: TodayT }) {
  const pp = t.people;
  if (!pp) return <Gone title="Sign-ins are not shown" why={t.noMfa.why} />;
  const steps: [string, number | null][] = [["All people", pp.people], ["No second factor", pp.noMfa], ["of them with a password", pp.withPassword], ["use only a password", pp.passwordOnly], ["and are administrators", pp.admins]].filter((s) => s[1] != null) as any;
  const max = Math.max(1, ...steps.map((s) => s[1] as number));
  return (
    <div className="k-fun" role="img" aria-label={steps.map((s) => `${s[0]} ${s[1]}`).join(", ")}>
      {steps.map(([l, v], i) => (
        <React.Fragment key={l}><span>{l}</span><span className="k-funbar"><i className={i === 3 ? "k-funhot" : undefined} style={{ width: `${(100 * (v as number)) / max}%` }} /></span><b className="k-num">{fmtInt(v as number)}</b></React.Fragment>
      ))}
    </div>
  );
}

function Picture({ role, t, p }: { role: string; t: TodayT; p: ScreenProps }) {
  if (role === "cfo") {
    const c = t.ct, run = c.runwayDays.value, end = c.daysToEnd.value;
    if (run == null || end == null) return <Gone title="The contract is not shown" why={c.runwayDays.why} />;
    return <section className="k-sec"><Take title={run < end ? `The balance runs dry ${c.gapDays ?? days(end - run)} days before the contract ends` : "The balance lasts to the end date"} of={`whole organization, in ${c.currency}`} /><Runway c={c} from={t.dates.dataThrough} /></section>;
  }
  if (role === "governance") {
    const pp = t.people;
    return <section className="k-sec"><Take title={pp ? `${fmtInt(pp.passwordOnly)}${pp.people != null ? ` of ${fmtInt(pp.people)}` : ""} people get in with a password alone` : "Sign-ins are not shown"} of="people only; services and SYSTEM not counted; sign-ins in the period" /><Funnel t={t} /></section>;
  }
  if (role === "finops") {
    const s = t.spend;
    if (!s.days) return <Gone title="Spend per day is not shown" why={s.total.why} />;
    const marks = marksOf(s.service, s.days.map((d) => d.day), s.partialDay);
    return <section className="k-sec"><Take title={marks.length ? `${fmtInt(new Set(marks.map((m) => m.day)).size)} ${new Set(marks.map((m) => m.day)).size === 1 ? "day" : "days"} stand out above their usual spend` : "No day stands out above its usual spend"} of="spend per day, this account; the filled part is the billing line that is far above its own typical day" /><DayMarks days={s.days} marks={marks} partialDay={s.partialDay} /></section>;
  }
  if (t.streams.loading) return <LoadingBars />;
  if (!t.items.length) {
    const ok = t.streams.rows || t.mon.rows;
    return ok ? <Take title="Nothing is lost, passed or dated in this export" of="streams, monitors, the contract and MFA bypasses were read" /> : <Gone title="Dates are not shown" why={t.streams.why || t.mon.why} />;
  }
  return <section className="k-sec"><Take title={datesTitle(t)} of="stream, monitor, contract and MFA bypass dates; days count from the end of the data cut-off day" /><DateLine items={t.items} goTo={p.goTo} /></section>;
}

export function TodayMain(p: ScreenProps) {
  const role = p.role || "data_engineer";
  const t = useToday(p);
  const fixList = useActions(p.findingsById, roleAreasFor(role), p.filters);
  const fixes = React.useMemo(() => toKitActions(fixList.actions, t.dates.days), [fixList.actions, t.dates.days]);
  const list = todayList(role, t, fixes, p.goTo, t.dates.days);
  const h = t.loading ? null : todayHeadline(t.input(role));
  const lost = t.stream.filter((x) => x.lost).length;
  const sub = `${ROLE_WORD[role] || role}: ${t.dates.days} days to ${fmtDayShort(t.dates.partialDay || t.dates.dataThrough)}${lost && role !== "cfo" ? `; ${fmtInt(lost)} ${lost === 1 ? "stream lost" : "streams lost"} data already` : ""}`;
  return (
    <div className="k-mainp">
      <Band h={h} text={t.loading ? "…" : undefined} sub={sub} facts={t.loading ? undefined : <>{factsOf(role, t, p)}</>} />
      <Picture role={role} t={t} p={p} />
      <section className="k-sec">
        <ActionList actions={list.actions} rule={list.rule} groups={list.groups} worth="At stake" dataTo={t.dates.asOf} go={<button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "fix-first" })}>All fixes, by kind</button>} />
      </section>
      <Lines lines={linesOf(role, t)} go={(k) => p.goTo({ tab: "today", subtab: k })} />
      <BasisFoot basis={`${t.dates.basis}; days left count from the end of ${fmtDayShort(t.dates.dataThrough)}`} partial={t.dates.partialDay ? fmtDayShort(t.dates.partialDay) : null} />
    </div>
  );
}
