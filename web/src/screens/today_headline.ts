// web/src/screens/today_headline.ts -- the headline of Today for each role, a pure function of figures. Five variants
// (problem, all good, no earlier data, not run, no permission); the subject is chosen by the written order in headline.ts
// (data lost, deadline, broken, risk, money), the largest value inside it, a tie by name. A date is a subject only when it
// is passed or this close; a nearer one goes first, a farther one stays in the dates line.
import { fmtInt, fmtMoney } from "../format";
import { pickSubject, missing, isAccessReason } from "./headline";
import type { Candidate, Headline, Part } from "./headline";

/** A date is the headline only when it is passed or this many days away. */
export const URGENT_DAYS = 2;

export interface FailoverIn { name: string; kind: "no_copy" | "failed" | "behind"; hours: number | null }
export interface TodayIn {
  role: string;
  /** The nearest stream that goes stale, and how many already lost data. */
  stream: { name: string; days: number } | null; lostStreams: number | null;
  /** The nearest limit or contract date. A bypass end is a date to watch, never the headline. */
  date: { name: string; kind: "limit" | "contract" | "bypass"; days: number | null; passed: boolean; label: string } | null;
  /** What fails now (the check's CRITICAL rows) and what fails in part; pipes and loads into tables are counted apart. */
  tasks: number | null; pipes: number | null; loads: number | null; tasksPart: number; pipesPart: number; loadsPart: number;
  spend: number | null; pct: number | null; noEarlier: boolean; changeWhy: string | null; stopWarehouses: number | null; limitsNear: number | null;
  people: number | null; admins: number | null;
  /** Possible waste in the period, the waste page's own figure. */
  waste?: number | null;
  contract: { state: "loading" | "not_run" | "none" | "exhausted" | "runs_out" | "lasts" | "no_end" | "ended"; runsOut: string | null; endDate: string | null; short: number | null; currency: string; why: string | null } | null;
  /** The worst failover copy; "none" when the check was read and none needs a repair; null when it was not read. */
  failover: FailoverIn | "none" | null;
  /** True when the monitors, the contract and the sign-ins were all read: only then is "dated" said. */
  datedRead: boolean;
  /** What was not read, by name: an all-good sentence says so rather than claim it. */
  unread: string[];
  why: string | null;
}

const b = (t: string): Part => ({ t, b: true });
const p = (t: string): Part => ({ t });
const usd = (v: number) => fmtMoney(v, 0);
const plural = (n: number, one: string, many: string) => `${fmtInt(n)} ${n === 1 ? one : many}`;
const dd = (v: number) => (Math.abs(v) < 10 ? v.toFixed(1) : fmtInt(Math.round(v)));
const join = (x: Part[][]): Part[] => x.flatMap((g, i) => [...(i === 0 ? [] : [p(i === x.length - 1 ? " and " : ", ")]), ...g]);

type Kinds = [number, string, string][];
/** "4 tasks and 4 pipes fail; 4 more fail in part". Only CRITICAL rows fail; the others fail in part. A bulk COPY is a load, not a pipe. */
export function brokenParts(i: Pick<TodayIn, "tasks" | "pipes" | "loads" | "tasksPart" | "pipesPart" | "loadsPart">): Part[] {
  const crit: Kinds = ([[i.tasks || 0, "task", "tasks"], [i.pipes || 0, "pipe", "pipes"], [i.loads || 0, "load into a table", "loads into tables"]] as Kinds).filter((k) => k[0] > 0);
  const inPart: Kinds = ([[i.tasksPart, "task", "tasks"], [i.pipesPart, "pipe", "pipes"], [i.loadsPart, "load into a table", "loads into tables"]] as Kinds).filter((k) => k[0] > 0);
  if (!crit.length && !inPart.length) return [];
  const words = (l: Kinds) => join(l.map((k) => [b(plural(k[0], k[1], k[2]))]));
  const one = (l: Kinds) => l.length === 1 && l[0][0] === 1;
  if (!crit.length) return [...words(inPart), p(one(inPart) ? " fails in part" : " fail in part")];
  const x = [...words(crit), p(one(crit) ? " fails" : " fail")];
  const more = inPart.reduce((a, k) => a + k[0], 0);
  return more ? [...x, p("; "), b(fmtInt(more)), p(" more fail in part")] : x;
}
const brokenN = (i: TodayIn) => (i.tasks || 0) + (i.pipes || 0) + (i.loads || 0) + i.tasksPart + i.pipesPart + i.loadsPart;

const spendParts = (i: TodayIn): Part[] => (i.spend == null ? [] : i.pct == null ? [p("This account spent "), b(usd(i.spend))]
  : [p("This account spent "), b(usd(i.spend)), p(i.pct >= 0 ? ", up " : ", down "), b(`${Math.round(Math.abs(i.pct))}%`)]);
/** The end of a spend sentence and its variant: a missing change says why it is missing, "no earlier period" only when that is so. */
const spendTail = (i: TodayIn): string => (i.pct != null ? "." : i.noEarlier ? ". This export has no earlier period to compare it with." : `. The change is not shown: ${i.changeWhy || "the check did not run"}.`);
const spendVariant = (i: TodayIn): Headline["variant"] => (i.pct != null ? "good" : i.noEarlier ? "none_before" : isAccessReason(i.changeWhy) ? "no_access" : "not_run");
const failParts = (f: FailoverIn, first: boolean): Part[] => {
  const x = f.kind === "no_copy" ? [p("the failover copy has no completed refresh")] : f.kind === "failed" ? [p("the latest refresh of the failover copy failed")]
    : [p("the failover copy is "), b(f.hours != null ? `${dd(f.hours)} h` : "late"), p(" behind")];
  return first ? [p(x[0].t.charAt(0).toUpperCase() + x[0].t.slice(1)), ...x.slice(1)] : x;
};

/** The candidate subjects for the role, each already a clause. */
export function todayCandidates(i: TodayIn): Candidate[] {
  const c: Candidate[] = [];
  if (i.stream && i.stream.days <= URGENT_DAYS) c.push({ subject: "lost", value: URGENT_DAYS - i.stream.days + 1, name: i.stream.name, parts: [p("Stream "), b(i.stream.name), p(" loses data in "), b(`${dd(i.stream.days)} days`)] });
  else if (i.lostStreams) c.push({ subject: "lost", value: 0, name: "streams", parts: [b(plural(i.lostStreams, "stream", "streams")), p(" lost data already")] });
  if (i.date && i.date.kind !== "bypass" && (i.date.passed || (i.date.days != null && i.date.days <= URGENT_DAYS))) {
    c.push({ subject: "deadline", value: URGENT_DAYS - (i.date.days ?? 0) + 1, name: i.date.name, parts: [p(i.date.label)] });
  }
  const broken = brokenParts(i);
  if (broken.length) c.push({ subject: "broken", value: brokenN(i), name: "broken", parts: broken });
  if (i.people) c.push({ subject: "risk", value: i.people, name: "people", parts: [b(plural(i.people, "person signs", "people sign")), p(" in with only a password"), ...(i.admins ? [p("; "), b(fmtInt(i.admins)), p(i.admins === 1 ? " is an administrator" : " are administrators")] : [])] });
  return c;
}

/** "Nothing is broken, lost or dated" says only what was read; what was not read is named. */
function nothingSaid(i: TodayIn): Part[] {
  const said = [i.tasks != null && i.pipes != null ? "broken" : null, i.lostStreams != null ? "lost" : null, i.datedRead ? "dated" : null].filter(Boolean) as string[];
  if (!said.length) return [];
  const list = said.length === 1 ? said[0] : `${said.slice(0, -1).join(", ")} or ${said[said.length - 1]}`;
  return [p(`Nothing is ${list}${i.unread.length ? `; ${i.unread.join(", ")} not read` : ""}.`)];
}

function cfoHeadline(i: TodayIn): Headline {
  const c = i.contract, money = i.spend != null;
  const cur = (v: number) => (c && c.currency === "USD" ? usd(v) : `${fmtInt(Math.round(v))} ${c ? c.currency : ""}`);
  if (c && c.state === "exhausted") {
    return { variant: "problem", subject: "deadline", parts: [b("The prepaid balance is used up"), p("; usage bills on demand"), ...(money ? [p("; this account spent "), b(usd(i.spend!))] : []), p(".")] };
  }
  if (c && c.state === "runs_out" && c.runsOut) {
    return { variant: "problem", subject: "deadline", parts: [p("The contract is empty about "), b(c.runsOut), ...(c.short != null && c.short > 0 ? [p("; "), b(cur(c.short)), p(" of use is not covered")] : []), p(".")] };
  }
  if (!money) return missing("The contract and the bill", i.why);
  const note = c && c.state === "lasts" ? "the contract lasts to its end date" : c && c.state === "no_end" ? "the contract has no end date in this export" : c && c.state === "ended" ? "the contract has ended"
    : c && (c.state === "not_run" || c.state === "none") ? `the contract is not shown: ${c.why || "no contract could be judged"}` : null;
  if (!note) return { variant: spendVariant(i), subject: "money", parts: [...spendParts(i), p(spendTail(i))] };
  return { variant: i.pct != null && c && c.state === "lasts" ? "good" : spendVariant(i), subject: "money", parts: [...spendParts(i), p(i.pct != null ? `; ${note}.` : `${spendTail(i)} ${note[0].toUpperCase()}${note.slice(1)}.`)] };
}

export function todayHeadline(i: TodayIn): Headline {
  const known = [i.tasks, i.pipes, i.spend, i.people, i.stream, i.date, i.contract && i.contract.state !== "not_run" ? 1 : null, i.stopWarehouses, i.failover].some((x) => x != null);
  if (!known) return missing("Today", i.why);
  const money = i.spend != null;
  const role = i.role;
  if (role === "cfo") return cfoHeadline(i);
  if (role === "finops") {
    if (money && i.limitsNear) {
      return { variant: "problem", subject: "money", parts: [...spendParts(i), p(`; ${i.limitsNear === 1 ? "one spending limit is" : `${fmtInt(i.limitsNear)} spending limits are`} passed or on pace to pass`), ...(i.stopWarehouses ? [p(" and would stop "), b(plural(i.stopWarehouses, "warehouse", "warehouses"))] : []), p(".")] };
    }
    if (money) return { variant: spendVariant(i), subject: "money", parts: [...spendParts(i), p(spendTail(i))] };
  }
  if (role === "governance") {
    const r = todayCandidates(i).find((x) => x.subject === "risk");
    if (r) return { variant: "problem", subject: "risk", parts: [...r.parts, p(".")] };
    if (i.people === 0) return { variant: "good", subject: "risk", parts: [p("Nobody signs in with only a password.")] };
    return missing("Sign-ins", i.why);
  }
  // The home page leads with money; what is broken has its card and its sub-tab.
  if (money) {
    const tail = i.waste ? [p(i.pct != null ? "; " : spendTail(i).replace(/\.$/, "; ")), b(usd(i.waste)), p(" paid for nothing.")] : [p(spendTail(i))];
    return { variant: i.waste ? "problem" : spendVariant(i), subject: "money", parts: [...spendParts(i), ...tail] };
  }
  const failBad = i.failover && i.failover !== "none" ? i.failover : null;
  if (role === "cto" && (brokenParts(i).length || failBad)) {
    const x: Part[] = [...brokenParts(i)];
    if (failBad) x.push(...(x.length ? [p(", ")] : []), ...failParts(failBad, !x.length));
    if (money && i.pct != null) x.push(p(", spend is "), p(i.pct >= 0 ? "up " : "down "), b(`${Math.round(Math.abs(i.pct))}%`));
    return { variant: "problem", subject: "broken", parts: [...x, p(".")] };
  }
  // No spend in this export: the written order picks the subject.
  const s = pickSubject(todayCandidates(i));
  if (s) {
    const tail = s.subject !== "broken" ? brokenParts(i) : [];
    return { variant: "problem", subject: s.subject, parts: [...s.parts, ...(tail.length ? [p("; "), ...tail] : []), p(".")] };
  }
  const nothing = nothingSaid(i);
  if (money) return { variant: spendVariant(i), subject: "money", parts: [...(nothing.length ? [...nothing, p(" ")] : []), ...spendParts(i), p(spendTail(i))] };
  if (nothing.length) return { variant: "good", subject: "money", parts: nothing };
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
