// web/src/screens/today_actions.tsx -- the at most five actions of a Today main tab. Each exists only when its rule fires on a
// column; its amount, count and names are columns. The order is the role's written rule, printed above the list.
import { fmtDayShort, fmtInt, fmtMoney } from "../format";
import { Btn, ObjectLink, UserName } from "../components/kit";
import type { Action } from "../components/kit";
import { DrawerBus } from "../components/drawer";
import { serviceWords } from "../tabs/tab_cost";
import { num } from "./today_data";
import type { DateItem } from "./today_data";
import type { TodayT } from "./today_hooks";
import type { FixItem } from "./fix_kit";
import type { ScreenProps } from "./registry";

const open = (id: string, col?: string, val?: string) => () => DrawerBus.open({ id, col, val } as any);
const left = (d: number | null) => (d == null ? "–" : `${Math.abs(d) < 10 ? d.toFixed(1) : fmtInt(Math.round(d))} d left`);
const openBtn = (it: DateItem) => (it.check ? <Btn onClick={open(it.check, it.col, it.val)}>Open the row</Btn> : undefined);

export function dateAction(it: DateItem, t: TodayT, goTo: ScreenProps["goTo"]): Action {
  const group = "Dates";
  if (it.kind === "lost" && it.lost) {
    return { key: it.key, group: "Lost", do: <>Recreate stream <ObjectLink kind="stream" id={it.id} name={it.name} goTo={goTo} /> and reload the gap</>, kind: "risk", amount: it.when ? `lost, ${fmtDayShort(it.when)}` : "lost", basis: "changes not read in time", why: it.detail,
      effort: "1 to 2 h", steps: ["Recreate the stream on its source table.", "Reload what changed since the last read from the source: the lost changes are not in the stream any more."], acts: openBtn(it) };
  }
  if (it.kind === "lost") {
    return { key: it.key, group, do: <>Save the unread changes of stream <ObjectLink kind="stream" id={it.id} name={it.name} goTo={goTo} /></>, kind: "deadline", amount: left(it.days), basis: it.when ? `${fmtDayShort(it.when)}, then lost` : undefined, why: it.detail,
      effort: "1 h", steps: ["Read the stream into a table now: a statement that consumes the stream moves its position and the changes are kept.", "Then read it on a schedule shorter than the retention of its source table."], acts: openBtn(it) };
  }
  if (it.kind === "limit") {
    return { key: it.key, group, do: `Raise the limit of monitor ${it.name} or leave it`, kind: "deadline", amount: it.passed ? "passed" : left(it.days), basis: it.when ? `resets ${fmtDayShort(it.when)}` : undefined, why: it.detail,
      effort: "10 min", steps: ["Decide whether the quota is right for the rest of this cycle.", "Raise it, or move the work off the warehouses it stops, before the quota is used."], acts: openBtn(it) };
  }
  if (it.kind === "contract") {
    const c = t.ct;
    return { key: it.key, group, do: "Decide the contract: top up, renew or cut", kind: "deadline", amount: left(it.days), basis: `${it.when ? fmtDayShort(it.when) : "date not recorded"}${c.short.value != null ? `, ${c.usd ? fmtMoney(c.short.value, 0) : `${fmtInt(Math.round(c.short.value))} ${c.currency}`} short` : ""}`,
      why: `balance lasts ${it.days != null ? it.days.toFixed(0) : "–"} days at the recent burn; ${it.detail}`, effort: "1 meeting", steps: ["Read the balance, the burn and the end date on Contract & limits.", "Decide with the owner of the contract: top up, renew or cut the burn."],
      acts: <Btn onClick={() => goTo({ tab: "cost-contract" })}>Open Contract &amp; limits</Btn> };
  }
  const type = it.row ? it.row.user_type : null;
  return { key: it.key, group, do: <>End the MFA bypass of <UserName name={it.name} type={type as string} /></>, kind: "deadline", amount: it.when ? `to ${fmtDayShort(it.when)}` : "date not recorded", basis: it.passed ? "passed" : undefined, why: it.detail,
    effort: "15 min", steps: ["Ask the owner why the bypass was set.", "Unset it, or let it end and confirm the user has a second factor."], acts: openBtn(it) };
}

export function brokenActions(t: TodayT, goTo: ScreenProps["goTo"]): Action[] {
  const out: Action[] = [];
  t.taskList.slice(0, 3).forEach((x) => out.push({
    key: x.key, group: "Broken", do: <>Repair task <ObjectLink kind="task" id={x.id} name={x.name} goTo={goTo} /></>, kind: "risk", amount: x.failed != null ? `${fmtInt(x.failed)} failed runs` : "failing", basis: x.runs != null ? `of ${fmtInt(x.runs)} runs, who reads it not mapped` : "who reads it not mapped",
    why: x.detail, effort: "1 to 2 h", steps: ["Open the last error of the task and fix its cause.", "Resume the task. A task that fails back to back keeps billing for nothing."], acts: <Btn onClick={open(x.check, x.col, x.val)}>Open the row</Btn>,
  }));
  t.pipeList.slice(0, 2).forEach((x) => out.push({
    key: x.key, group: "Broken", do: <>Fix the input of pipe {x.name}</>, kind: "risk", amount: `${fmtInt(x.failed || 0)} files`, basis: "failed to load, until reloaded", why: x.detail, effort: "1 to 2 h",
    steps: ["Read the error of the failed files in the copy history.", "Fix the file or the table, then reload the files that failed."], acts: <Btn onClick={open(x.check, x.col, x.val)}>Open the row</Btn>,
  }));
  const s = t.silentFig;
  if (s && s.roots > 0 && s.worst) out.push({
    key: "silent", group: "Broken", do: `Add an alert to ${fmtInt(s.roots)} root ${s.roots === 1 ? "task" : "tasks"}, first ${String(s.worst.task_full_name).split(".").pop()}`, kind: "risk", amount: `${fmtInt(s.runs)} runs`, basis: "failed and told nobody",
    why: `${fmtInt(num(s.worst.failed_runs_in_graph) ?? 0)} of them under ${String(s.worst.task_full_name).split(".").pop()}`, effort: "30 min each", steps: ["Create an error integration for notifications.", "Set it on each root task, so a failed run reaches a person."],
    acts: <Btn onClick={open("sf_task_silent_failures", "task_full_name", String(s.worst.task_full_name))}>Open the row</Btn>,
  });
  return out;
}

export function peopleAction(t: TodayT): Action | null {
  const p = t.people;
  if (!p || p.passwordOnly <= 0) return null;
  const first = p.names[0];
  const row = (t.noMfa.rows || []).find((r) => String(r.user_name) === first);
  return {
    key: "mfa", group: "Risk", do: <>Turn on MFA for {first ? <UserName name={first} type={row ? row.user_type : null} /> : "people"}{p.passwordOnly > 1 ? ` and ${fmtInt(p.passwordOnly - 1)} more` : ""}</>, kind: "risk", amount: `${fmtInt(p.passwordOnly)} people`,
    basis: "signed in with a password only, services and SYSTEM not counted", why: `${fmtInt(p.admins)} of them ${p.admins === 1 ? "has" : "have"} an administrator role`, effort: "15 min each",
    steps: ["Require MFA with an authentication policy.", "Enrol each person, administrators first."], acts: <Btn onClick={open("sf_sec_users_without_mfa")}>Open the check</Btn>,
  };
}

export function failoverAction(t: TodayT): Action | null {
  const r = t.replBad[0];
  if (!r) return null;
  const lag = num(r.lag_hours)!;
  return {
    key: `repl|${r.group_name}`, group: "Recovery", do: <>Repair the failover copy {String(r.group_name)}</>, kind: "risk", amount: `${lag.toFixed(0)} h`, basis: "behind the primary",
    why: [r.last_good_snapshot ? `last good copy ${String(r.last_good_snapshot).slice(0, 16).replace("T", " ")}` : "no good copy recorded", num(r.refreshes) != null ? `${num(r.failed_refreshes) ?? 0} of ${num(r.refreshes)} refreshes failed` : null].filter(Boolean).join("; "),
    effort: "1 to 2 h", steps: ["Open the refresh history of the group and read the error.", "Fix it and run a refresh by hand; confirm the copy is current."], acts: <Btn onClick={open("sf_repl_group_health", "group_name", String(r.group_name))}>Open the row</Btn>,
  };
}

/** The rise of a billing line, and the catalog's priced fixes, largest first. */
export function moneyActions(t: TodayT, fixes: FixItem[], windowDays: number): Action[] {
  const out: Action[] = [];
  const top = t.change.risers[0];
  if (top && top.delta > 0 && t.change.rise > 0) out.push({
    key: `rise|${top.svc}`, group: "Money", do: `Find what raised ${serviceWords(top.svc)}`, kind: "ask", amount: `+${fmtMoney(top.delta, 0)}`, basis: `against the ${windowDays} days before`,
    why: `${fmtMoney(top.prev, 0)} to ${fmtMoney(top.cur, 0)}: ${Math.round((100 * top.delta) / t.change.rise)}% of the rise`, effort: "1 meeting",
    steps: ["Open the rows of this service and read which part moved.", "Ask who owns the work behind it. The export records no owner for a billing line."], acts: <Btn onClick={open("cost_period_over_period", "billing_origin_product", top.svc)}>Open the rows</Btn>,
  });
  fixes.filter((f) => f.usd != null && f.usd > 0 && (f.bucket === "waste" || f.bucket === "saving")).sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0)).slice(0, 2).forEach((f) => out.push({ ...f, group: "Money" }));
  return out;
}

export interface TodayList { actions: Action[]; rule: string; groups: Record<string, string> }
const GROUPS = (days: number): Record<string, string> => ({ Dates: "days left, counted from the data cut-off", Lost: "changes already gone", Broken: "runs and files, each row names its unit", Risk: "people, not money", Recovery: "hours behind", Money: `dollars, ${days} days, this account; the kinds are not added` });

export function todayList(role: string, t: TodayT, fixes: FixItem[], goTo: ScreenProps["goTo"], windowDays: number): TodayList {
  const dated = t.items.filter((x) => !(x.kind === "lost" && x.lost));
  const lost = t.items.filter((x) => x.kind === "lost" && x.lost);
  const dateRows = (keep: (x: DateItem) => boolean) => dated.filter(keep).map((x) => dateAction(x, t, goTo));
  const money = moneyActions(t, fixes, windowDays), broken = brokenActions(t, goTo), pa = peopleAction(t), fo = failoverAction(t);
  const lostRows = lost.map((x) => dateAction(x, t, goTo));
  let actions: Action[], rule: string;
  if (role === "cfo") { actions = [...dateRows((x) => x.kind === "contract"), ...money]; rule = "the date, then money, largest first."; }
  else if (role === "finops") { actions = [...dateRows((x) => x.kind === "limit" || x.kind === "contract"), ...money]; rule = "dates, nearest first; then money, largest first."; }
  else if (role === "governance") { actions = [...dateRows((x) => x.kind === "bypass"), ...(pa ? [pa] : []), ...broken.filter((x) => x.key === "silent" || x.group === "Broken")]; rule = "the one with a date, then people it opens to, then what is broken."; }
  else if (role === "cto") { actions = [...dateRows(() => true), ...(fo ? [fo] : []), ...(pa ? [pa] : []), ...money]; rule = "dates, nearest first; then recovery, access, money."; }
  else { actions = [...dateRows(() => true), ...lostRows, ...broken, ...(pa ? [pa] : []), ...money]; rule = "dates, nearest first; then lost data, what is broken, risk and money."; }
  return { actions: actions.slice(0, 5), rule, groups: GROUPS(windowDays) };
}
