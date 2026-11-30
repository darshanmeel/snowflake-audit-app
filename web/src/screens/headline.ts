// web/src/screens/headline.ts -- the headline of each cost screen as a template with five variants (problem, all good,
// no earlier data, not run, no permission). A pure function of figures: no fetching, no JSX, the subject chosen by a
// written order. The caller prints `parts`, a part with `b` in bold.
import { fmtDayShort, fmtInt, fmtMoney } from "../format";

export type Variant = "problem" | "good" | "none_before" | "not_run" | "no_access";
export interface Part { t: string; b?: boolean; tone?: "up" | "down" }
export interface Headline { variant: Variant; subject: string; parts: Part[] }

/** What a headline can be about, most urgent first. */
export const SUBJECT_ORDER = ["lost", "deadline", "broken", "risk", "money"] as const;
export type Subject = typeof SUBJECT_ORDER[number];
export interface Candidate { subject: Subject; value: number; name: string; parts: Part[] }
/** The first subject in the written order; inside it the larger value; a tie goes by name. */
export function pickSubject(c: Candidate[]): Candidate | null {
  return [...c].sort((a, b) => SUBJECT_ORDER.indexOf(a.subject) - SUBJECT_ORDER.indexOf(b.subject) || b.value - a.value || a.name.localeCompare(b.name))[0] || null;
}

/** A reason that is about the role or the edition, not about the data: the headline says "no permission". */
export const isAccessReason = (why: string | null | undefined) => !!why && /role|grant|permission|readable|can't read|cannot see|edition|enterprise|needs/i.test(why);

const b = (t: string): Part => ({ t, b: true });
const p = (t: string): Part => ({ t });
const usd = (v: number) => fmtMoney(v, 0);
const sign = (v: number) => `${v >= 0 ? "+" : "−"}${usd(Math.abs(v))}`;
const pct = (v: number) => `${Math.round(Math.abs(v))}%`;
/** A figure that is not there: the headline says so with the reason; a missing role right reads differently from a check that did not run. */
export function missing(what: string, why: string | null): Headline {
  return { variant: isAccessReason(why) ? "no_access" : "not_run", subject: "money", parts: [p(`${what} is not shown: ${why || "the check did not run"}.`)] };
}

// ─────────── Spend and change
export interface ChangeIn {
  spend: number | null; why: string | null; pct: number | null; delta: number | null; days: number; top: { name: string; delta: number } | null;
  /** The export has no earlier period (only then is that said); `changeWhy` is why the change is missing otherwise. */
  noEarlier: boolean; changeWhy: string | null;
  /** All the rises added, the part a service is counted against. */
  rise: number | null;
}
/** A rise of this much is a problem; the app flags a day at the same level (hooks.SPIKE_PCT). */
export const RISE_PCT = 15;
export function changeHeadline(i: ChangeIn): Headline {
  if (i.spend == null) return missing("Spend", i.why);
  if (i.pct == null || i.delta == null) {
    if (i.noEarlier) return { variant: "none_before", subject: "money", parts: [b(usd(i.spend)), p(` spent in ${fmtInt(i.days)} days. This export has no earlier period to compare it with.`)] };
    return { variant: isAccessReason(i.changeWhy) ? "no_access" : "not_run", subject: "money", parts: [b(usd(i.spend)), p(` spent in ${fmtInt(i.days)} days. The change is not shown: ${i.changeWhy || "the check did not run"}.`)] };
  }
  const up = i.delta >= 0;
  const lead: Part[] = [b(usd(i.spend)), p(" spent, "), p(up ? "up " : "down "), b(pct(i.pct)), p(` on the ${fmtInt(i.days)} days before`)];
  if (i.pct >= RISE_PCT) {
    return { variant: "problem", subject: "money", parts: [...lead, ...(i.top && i.top.delta > 0 ? [p("; "), b(i.top.name), p(` is ${sign(i.top.delta)} of the ${sign(i.rise ?? i.top.delta)} in rises`)] : []), p(".")] };
  }
  return { variant: "good", subject: "money", parts: [...lead, p(Math.abs(i.pct) < 5 ? ": about the same." : ".")] };
}

// ─────────── Who pays
export interface WhoIn { untaggedPct: number | null; untagged: number | null; total: number | null; why: string | null }
/** Spend with no cost center: under this share the split is called good. */
export const UNTAGGED_PCT = 20;
export function whoHeadline(i: WhoIn): Headline {
  if (i.untaggedPct == null || i.total == null) return missing("The split by cost center", i.why);
  if (i.untaggedPct >= UNTAGGED_PCT) {
    return { variant: "problem", subject: "money", parts: [b(pct(i.untaggedPct)), p(" of the spend"), ...(i.untagged != null ? [p(", "), b(usd(i.untagged)), p(",")] : []), p(" has no cost center, so no team pays it.")] };
  }
  return { variant: "good", subject: "money", parts: [p("Most spend reaches a cost center: "), b(pct(100 - i.untaggedPct)), p(" of "), b(usd(i.total)), p(".")] };
}

// ─────────── Contract and limits
export interface ContractIn {
  /** What the contract check says: the words follow it, never a missing number. */
  state: "loading" | "not_run" | "none" | "exhausted" | "runs_out" | "lasts" | "no_end" | "ended";
  currency: string; runwayDays: number | null; daysToEnd: number | null; gapDays: number | null; short: number | null; depletion: string | null; endDate: string | null;
  noStop: number | null; noStopOf: number | null; noStopUsd: number | null; days: number; why: string | null; whyLimits: string | null;
}
export function contractHeadline(i: ContractIn): Headline {
  const money = (v: number) => (i.currency === "USD" ? usd(v) : `${fmtInt(Math.round(v))} ${i.currency}`);
  if ((i.state === "not_run" || i.state === "loading") && i.noStop == null) return missing("The contract and the limits", i.why || i.whyLimits);
  const c: Candidate[] = [];
  if (i.state === "exhausted") {
    c.push({ subject: "deadline", value: 1e9, name: "contract", parts: [b("The prepaid balance is used up"), p(i.endDate ? `; usage bills on demand until the contract ends on ${fmtDayShort(i.endDate)}.` : "; usage bills on demand.")] });
  } else if (i.state === "runs_out" && i.runwayDays != null && i.daysToEnd != null && i.depletion) {
    c.push({ subject: "deadline", value: i.daysToEnd - i.runwayDays, name: "contract", parts: [p("The contract runs out "), b(`about ${fmtDayShort(i.depletion)}`),
      ...(i.short != null ? [p(", "), b(money(i.short)), p(" short")] : []), p(i.endDate ? `, ${fmtInt(i.gapDays ?? Math.round(i.daysToEnd - i.runwayDays))} days before it ends on ${fmtDayShort(i.endDate)}.` : ".")] });
  }
  if (i.noStop != null && i.noStop > 0) {
    c.push({ subject: "risk", value: i.noStopUsd ?? 0, name: "limits", parts: [b(`${fmtInt(i.noStop)} of ${fmtInt(i.noStopOf ?? i.noStop)} warehouses`), p(" have no limit that stops them"), ...(i.noStopUsd != null ? [p(": "), b(usd(i.noStopUsd)), p(` of spend, ${fmtInt(i.days)} days`)] : []), p(".")] });
  }
  const s = pickSubject(c);
  if (s) return { variant: "problem", subject: s.subject, parts: s.parts };
  const limits = i.noStop === 0 ? " Every warehouse has a limit that stops it." : "";
  if (i.state === "not_run" || i.state === "loading") return { variant: isAccessReason(i.why) ? "no_access" : "not_run", subject: "money", parts: [p(`The contract is not shown: ${i.why || "the check did not run"}.${limits}`)] };
  if (i.state === "none") return { variant: "none_before", subject: "money", parts: [p(`No contract could be judged in this export.${limits}`)] };
  if (i.state === "no_end") return { variant: "none_before", subject: "money", parts: [p(`The contract has no end date in this export, so the balance cannot be set against it.${limits}`)] };
  if (i.state === "ended") return { variant: "none_before", subject: "money", parts: [p(`The contract ended${i.endDate ? ` on ${fmtDayShort(i.endDate)}` : ""}.${limits}`)] };
  return { variant: "good", subject: "money", parts: [p("The contract lasts to its end date"), p(i.noStop === 0 ? ", and every warehouse has a limit that stops it." : ".")] };
}

// ─────────── Waste and saving: three kinds, never added
/** `flagged` counts the checks that ran, flag something and have no amount: an unpriced check is flagged, never clean. */
export interface WasteIn { waste: number | null; saving: number | null; storage: number | null; ran: number; total: number; flagged: number; why: string | null;
  /** Next to a priced amount, only the checks that should have priced something are named. Defaults to `flagged`. */
  unpriced?: number }
export function wasteHeadline(i: WasteIn): Headline {
  if (!i.ran) return missing("Waste", i.why || `none of the ${fmtInt(i.total)} waste checks ran`);
  const named = (n: number) => (n ? [b(`${fmtInt(n)} ${n === 1 ? "check flags" : "checks flag"}`), p(" waste that the export cannot price")] : []);
  const unpriced = named(i.flagged);
  const parts: Part[] = [];
  const add = (v: number | null, pre: string, post: string) => { if (v != null && v > 0) { if (parts.length) parts.push(p("; ")); parts.push(p(pre), b(usd(v)), p(post)); } };
  add(i.waste, "", " paid for nothing");
  add(i.saving, parts.length ? "a change could save " : "A change could save ", "");
  add(i.storage, parts.length ? "storage frees " : "Storage frees ", " a month");
  if (!parts.length) {
    if (unpriced.length) return { variant: "problem", subject: "money", parts: [...unpriced, p(".")] };
    return { variant: "good", subject: "money", parts: [p("No waste found: "), b(`${fmtInt(i.ran)} of ${fmtInt(i.total)}`), p(" waste checks ran and none flags anything.")] };
  }
  return { variant: "problem", subject: "money", parts: [...parts, ...(named(i.unpriced ?? i.flagged).length ? [p("; "), ...named(i.unpriced ?? i.flagged)] : []), p(".")] };
}

// ─────────── Before and after
/** `dir` is the size change itself (the credits a size draws), not the cost that followed it. */
export interface BeforeAfterIn { name: string | null; before: number | null; after: number | null; faster: boolean | null; changes: number | null; dir: "up" | "down" | null; why: string | null }
/** Under this a move is rounding, not a change. */
export const MOVE_MIN_USD = 5;
export function beforeAfterHeadline(i: BeforeAfterIn): Headline {
  if (i.changes == null) return missing("The list of changes", i.why);
  if (!i.changes) return { variant: "none_before", subject: "money", parts: [p("No size change is recorded in this period, so there is nothing to set before against after.")] };
  if (i.why && (!i.name || i.before == null || i.after == null)) return missing("The cost before and after a size change", i.why);
  if (!i.name || i.before == null || i.after == null) return { variant: "none_before", subject: "money", parts: [p("Size changes are recorded, but none has whole days on both sides to set before against after.")] };
  const d = i.after - i.before;
  const per = (v: number) => fmtMoney(v, v < 10 ? 2 : 0);
  if (Math.abs(d) < MOVE_MIN_USD) return { variant: "good", subject: "money", parts: [p("Warehouse "), b(i.name), p(` changed size: ${per(i.before)} to ${per(i.after)} a day, no real move.`)] };
  return { variant: d > 0 ? "problem" : "good", subject: "money", parts: [p("Warehouse "), b(i.name), p(i.dir === "up" ? ": made bigger, " : i.dir === "down" ? ": made smaller, " : ": size changed, "), b(per(i.before)), p(" to "), b(per(i.after)), p(" a day"),
    p(i.faster == null ? ", speed not compared." : d > 0 && !i.faster ? ", no faster." : i.faster ? ", and faster." : ".")] };
}

export const textOf = (h: Headline) => h.parts.map((x) => x.t).join("");
