// web/src/screens/today_headline.ts -- the headline of Today for each role, a pure function of figures. Five variants
// (problem, all good, no earlier data, not run, no permission); the subject is chosen by the written order in headline.ts
// (data lost, deadline, broken, risk, money), the largest value inside it, a tie by name. A date is a subject only when it
// is passed or this close; a nearer one goes first, a farther one stays in the dates line.
import { fmtInt, fmtMoney } from "../format";
import { pickSubject, missing } from "./headline";
import type { Candidate, Headline, Part } from "./headline";

/** A date is the headline only when it is passed or this many days away. */
export const URGENT_DAYS = 2;

export interface TodayIn {
  role: string;
  /** The nearest stream that goes stale, and how many already lost data. */
  stream: { name: string; days: number } | null; lostStreams: number | null;
  /** The nearest limit or contract date. */
  date: { name: string; kind: "limit" | "contract" | "bypass"; days: number | null; passed: boolean; label: string } | null;
  tasks: number | null; pipes: number | null;
  spend: number | null; pct: number | null; stopWarehouses: number | null; limitsNear: number | null;
  people: number | null; admins: number | null;
  contract: { runsOut: string | null; endDate: string | null; short: number | null; currency: string } | null;
  failoverHours: number | null;
  why: string | null;
}

const b = (t: string): Part => ({ t, b: true });
const p = (t: string): Part => ({ t });
const usd = (v: number) => fmtMoney(v, 0);
const plural = (n: number, one: string, many: string) => `${fmtInt(n)} ${n === 1 ? one : many}`;
const dd = (v: number) => (Math.abs(v) < 10 ? v.toFixed(1) : fmtInt(Math.round(v)));
const brokenParts = (t: number | null, pi: number | null): Part[] => {
  const x: Part[] = [];
  if (t) x.push(b(plural(t, "task", "tasks")));
  if (pi) { if (x.length) x.push(p(" and ")); x.push(b(plural(pi, "pipe", "pipes"))); }
  return x.length ? [...x, p(" fail")] : [];
};
const spendParts = (i: TodayIn): Part[] => (i.spend == null ? [] : i.pct == null ? [p("This account spent "), b(usd(i.spend))]
  : [p("This account spent "), b(usd(i.spend)), p(i.pct >= 0 ? ", up " : ", down "), b(`${Math.round(Math.abs(i.pct))}%`)]);

/** The candidate subjects for the role, each already a clause. */
export function todayCandidates(i: TodayIn): Candidate[] {
  const c: Candidate[] = [];
  if (i.stream && i.stream.days <= URGENT_DAYS) c.push({ subject: "lost", value: URGENT_DAYS - i.stream.days + 1, name: i.stream.name, parts: [p("Stream "), b(i.stream.name), p(" loses data in "), b(`${dd(i.stream.days)} days`)] });
  else if (i.lostStreams) c.push({ subject: "lost", value: 0, name: "streams", parts: [b(plural(i.lostStreams, "stream", "streams")), p(" lost data already")] });
  if (i.date && (i.date.passed || (i.date.days != null && i.date.days <= URGENT_DAYS))) {
    c.push({ subject: "deadline", value: URGENT_DAYS - (i.date.days ?? 0) + 1, name: i.date.name, parts: [p(i.date.label)] });
  }
  const broken = brokenParts(i.tasks, i.pipes);
  if (broken.length) c.push({ subject: "broken", value: (i.tasks || 0) + (i.pipes || 0), name: "broken", parts: broken });
  if (i.people) c.push({ subject: "risk", value: i.people, name: "people", parts: [b(plural(i.people, "person signs", "people sign")), p(" in with only a password"), ...(i.admins ? [p("; "), b(fmtInt(i.admins)), p(i.admins === 1 ? " is an administrator" : " are administrators")] : [])] });
  return c;
}

export function todayHeadline(i: TodayIn): Headline {
  const known = [i.tasks, i.pipes, i.spend, i.people, i.stream, i.date, i.contract, i.stopWarehouses, i.failoverHours].some((x) => x != null);
  if (!known) return missing("Today", i.why);
  const money = i.spend != null;
  const role = i.role;
  if (role === "cfo") {
    const c = i.contract;
    if (c && c.runsOut) return { variant: "problem", subject: "deadline", parts: [p("The contract is empty about "), b(c.runsOut), ...(c.short != null && c.short > 0 ? [p(`; `), b(c.currency === "USD" ? usd(c.short) : `${fmtInt(Math.round(c.short))} ${c.currency}`), p(" of use is not covered")] : []), p(".")] };
    if (money) return { variant: "good", subject: "money", parts: [...spendParts(i), p(c ? "; the contract lasts to its end date." : ".")] };
    return missing("The contract and the bill", i.why);
  }
  if (role === "finops") {
    if (money && i.limitsNear) {
      return { variant: "problem", subject: "money", parts: [...spendParts(i), p(`; ${i.limitsNear === 1 ? "one spending limit is" : `${fmtInt(i.limitsNear)} spending limits are`} passed or close`), ...(i.stopWarehouses ? [p(" and would stop "), b(plural(i.stopWarehouses, "warehouse", "warehouses"))] : []), p(".")] };
    }
    if (money) return { variant: i.pct == null ? "none_before" : "good", subject: "money", parts: [...spendParts(i), p(i.pct == null ? ". This export has no earlier period to compare it with." : ".")] };
  }
  if (role === "cto" && (i.tasks || i.pipes || (i.failoverHours ?? 0) > 0)) {
    const x: Part[] = [...brokenParts(i.tasks, i.pipes)];
    if (i.failoverHours != null && i.failoverHours > 0) x.push(...(x.length ? [p(", the failover copy is ")] : [p("The failover copy is ")]), b(`${dd(i.failoverHours)} h`), p(" behind"));
    if (money && i.pct != null) x.push(p(", spend is "), p(i.pct >= 0 ? "up " : "down "), b(`${Math.round(Math.abs(i.pct))}%`));
    return { variant: "problem", subject: "broken", parts: [...x, p(".")] };
  }
  // The data engineer and governance: the written order picks the subject; a role leaves out what it cannot act on.
  const own = todayCandidates(i).filter((x) => role === "governance" ? x.subject === "risk" || x.subject === "deadline" : true);
  const s = pickSubject(own);
  if (s) {
    const tail = s.subject !== "broken" && role !== "governance" ? brokenParts(i.tasks, i.pipes) : [];
    return { variant: "problem", subject: s.subject, parts: [...s.parts, ...(tail.length ? [p("; "), ...tail] : []), p(".")] };
  }
  const ranBroken = i.tasks != null && i.pipes != null;
  if (money) return { variant: i.pct == null ? "none_before" : "good", subject: "money", parts: [...(ranBroken ? [p("Nothing is broken or lost. ")] : []), ...spendParts(i), p(".")] };
  if (ranBroken) return { variant: "good", subject: "money", parts: [p("Nothing is broken, lost or dated in this export.")] };
  return missing("Today", i.why);
}

// ─────────── Fix first
export interface FixIn { total: number | null; quick: number | null; quickMins: number; nearest: { days: number; passed: boolean } | null; lost: number; why: string | null }
/** "15 of 50 fixes take half an hour or less; one cannot wait 1.5 days." The nearest date is named only when it is within URGENT_DAYS or passed. */
export function fixFirstHeadline(i: FixIn): Headline {
  if (i.total == null) return missing("The list of fixes", i.why);
  if (!i.total) return { variant: "good", subject: "money", parts: [p("Nothing to fix: no check that ran flags something with a fix.")] };
  const parts: Part[] = [];
  const word = i.quickMins === 30 ? "half an hour or less" : `${fmtInt(i.quickMins)} minutes or less`;
  parts.push(b(fmtInt(i.quick ?? 0)), p(" of "), b(fmtInt(i.total)), p(` ${i.total === 1 ? "fix takes" : "fixes take"} ${word}`));
  const n = i.nearest;
  if (n && (n.passed || n.days <= URGENT_DAYS)) parts.push(p("; one "), p(n.passed ? "cannot wait: its date is passed" : "cannot wait "), ...(n.passed ? [] : [b(`${dd(n.days)} days`)]));
  return { variant: n && (n.passed || n.days <= URGENT_DAYS) ? "problem" : "good", subject: n && (n.passed || n.days <= URGENT_DAYS) ? "deadline" : "money", parts: [...parts, p(".")] };
}
