import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { contractHeadline, textOf, wasteHeadline, beforeAfterHeadline } from "../screens/headline";
import { todayHeadline, brokenParts } from "../screens/today_headline";
import type { TodayIn } from "../screens/today_headline";
import { contractOf, srcOf, aggOf } from "../screens/totals";
import { brokenCounts, failoverOf, lastReadText, peopleOf, pipeItems, scheduleHours, streamItems, taskItems } from "../screens/today_data";
import { pickFive } from "../screens/today_actions";
import { sizeChangeOf } from "../screens/cost-before-after.screen";
import { pickPerKind } from "../screens/cost-waste.screen";
import type { FetchState } from "../types";

const ready = (rows: any[], extra: any = {}): FetchState => ({ phase: "ready", outcome: "ok_rows", error: null, data: { rows, rows_total: rows.length, discount_pct: 0, ...extra } });
const none: TodayIn = { role: "data_engineer", stream: null, lostStreams: null, date: null, tasks: null, pipes: null, loads: null, tasksPart: 0, pipesPart: 0, loadsPart: 0, spend: null, pct: null, noEarlier: false, changeWhy: null, stopWarehouses: null, limitsNear: null, people: null, admins: null, contract: null, failover: null, datedRead: false, unread: [], why: null };
const contractRow = (o: any = {}) => ({ status: "WARN", currency: "USD", runway_days: 40, days_to_contract_end: 60, projected_unused: -500, prepaid_balance: 1000, daily_burn: 25, projected_depletion_date: "2026-11-06T00:00:00", contract_end_date: "2026-11-25T00:00:00", is_exhausted: false, ...o });

describe("contract: an exhausted balance is a problem, not 'no contract'", () => {
  it("states: exhausted, runs out, lasts, no end date, none, not run", () => {
    const ex = contractOf(srcOf("c", ready([contractRow({ status: "CRITICAL", is_exhausted: true, prepaid_balance: 0, runway_days: null, projected_depletion_date: null })]), true));
    expect(ex.state).toBe("exhausted");
    expect(contractOf(srcOf("c", ready([contractRow()]), true)).state).toBe("runs_out");
    expect(contractOf(srcOf("c", ready([contractRow({ runway_days: 90 })]), true)).state).toBe("lasts");
    expect(contractOf(srcOf("c", ready([contractRow({ days_to_contract_end: null, contract_end_date: null })]), true)).state).toBe("no_end");
    expect(contractOf(srcOf("c", ready([]), true)).state).toBe("none");
    expect(contractOf(srcOf("c", { phase: "ready", outcome: "not_assessed", error: null, data: { not_assessed: { label: "the role cannot see it" } } }, true)).state).toBe("not_run");
    expect(contractOf(srcOf("c", ready([]), false)).state).toBe("not_run");
  });
  const base = { state: "exhausted" as const, currency: "USD", runwayDays: null, daysToEnd: 30, gapDays: null, short: null, depletion: null, endDate: "2026-11-25", noStop: 0, noStopOf: 10, noStopUsd: null, days: 30, why: "the prepaid balance is used up", whyLimits: null };
  it("the headline says the balance is used up, says 'no contract' only when none is judged, and 'lasts' only when it lasts", () => {
    const h = contractHeadline(base);
    expect(h.subject).toBe("deadline");
    expect(textOf(h)).toContain("prepaid balance is used up");
    expect(textOf(contractHeadline({ ...base, state: "none" }))).toContain("No contract could be judged");
    expect(contractHeadline({ ...base, state: "not_run", why: "not in this export", noStop: null }).variant).toBe("not_run");
    expect(textOf(contractHeadline({ ...base, state: "no_end" }))).not.toContain("lasts to its end date");
    expect(textOf(contractHeadline({ ...base, state: "lasts", runwayDays: 90 }))).toContain("lasts to its end date");
  });
  it("the CFO headline shows the used-up balance", () => {
    const h = todayHeadline({ ...none, role: "cfo", spend: 5000, pct: 4, contract: { state: "exhausted", runsOut: null, endDate: "25 Nov", short: null, currency: "USD", why: null } });
    expect(h.subject).toBe("deadline");
    expect(h.variant).toBe("problem");
  });
});

describe("a check that ran and found nothing is not a check that did not run", () => {
  it("ok_empty_window is a clean empty list", () => {
    const s = srcOf("x", { phase: "ready", outcome: "ok_empty_window", error: null, data: { rows: [], rows_total: 0 } }, true);
    expect(s.rows).toEqual([]);
    expect(s.empty).toBe(true);
    expect(s.why).toBeNull();
    expect(srcOf("x", { phase: "ready", outcome: "not_assessed", error: null, data: { not_assessed: { label: "needs Enterprise edition" } } }, true).rows).toBeNull();
  });
  it("a row cap of the export marks the list cut, even when the stored count equals the rows", () => {
    expect(srcOf("x", ready([{}, {}], { truncated: true, truncated_max_rows: 2 }), true)).toMatchObject({ cut: true, truncatedAt: 2 });
    expect(srcOf("x", ready([{}, {}]), true).cut).toBe(false);
    expect(aggOf("a", { phase: "ready", outcome: "ok_rows", error: null, data: { groups: [], total_value: 5, truncated: true, truncated_max_rows: 9 } }, true).truncatedAt).toBe(9);
  });
});

describe("today headline: only what was read is claimed", () => {
  it("'lost' and 'dated' are said only when streams, monitors, contract and sign-ins were read", () => {
    const only = textOf(todayHeadline({ ...none, tasks: 0, pipes: 0, loads: 0 }));
    expect(only).toBe("Nothing is broken.");
    const all = textOf(todayHeadline({ ...none, tasks: 0, pipes: 0, loads: 0, lostStreams: 0, datedRead: true }));
    expect(all).toBe("Nothing is broken, lost or dated.");
    expect(textOf(todayHeadline({ ...none, tasks: 0, pipes: 0, loads: 0, lostStreams: 0, unread: ["monitors"] }))).toContain("monitors not read");
  });
  it("governance: the bypass end is never the headline; the people are", () => {
    const h = todayHeadline({ ...none, role: "governance", people: 29, admins: 4, date: { name: "U", kind: "bypass", days: 1, passed: false, label: "The MFA bypass of U ends Sep 22" } });
    expect(textOf(h)).toBe("29 people sign in with only a password; 4 are administrators.");
    expect(todayHeadline({ ...none, role: "governance", people: 0 }).variant).toBe("good");
    expect(todayHeadline({ ...none, role: "governance", people: null, why: "not in this export" }).variant).toBe("not_run");
  });
  it("CRITICAL counts fail, the rest fail in part; a COPY is a load, not a pipe", () => {
    const x = (o: any) => ({ tasks: 0, pipes: 0, loads: 0, tasksPart: 0, pipesPart: 0, loadsPart: 0, ...o });
    expect(brokenParts(x({ tasks: 4, pipes: 4, tasksPart: 4 })).map((q) => q.t).join("")).toBe("4 tasks and 4 pipes fail; 4 more fail in part");
    expect(brokenParts(x({ loads: 1 })).map((q) => q.t).join("")).toBe("1 load into a table fails");
    expect(brokenParts(x({ tasksPart: 2 })).map((q) => q.t).join("")).toBe("2 tasks fail in part");
    const rows = [
      { pipe_full_name: "D.S.P", status: "CRITICAL", failed_files: 3, partial_files: 1, files: 10, load_kind: "snowpipe" },
      { pipe_full_name: null, table_full_name: "D.S.T", status: "WARN", failed_files: 2, partial_files: 0, files: 90, load_kind: "bulk_copy" },
    ];
    const c = brokenCounts(taskItems([{ task_full_name: "D.S.K", status: "CRITICAL" }, { task_full_name: "D.S.L", status: "WARN" }]), pipeItems(rows));
    expect(c).toMatchObject({ tasks: 1, tasksPart: 1, pipes: 1, loads: 0, loadsPart: 1, pipesPart: 0 });
  });
});

describe("waste: an unpriced flagged check is never clean", () => {
  const w = { waste: null, saving: null, storage: null, ran: 5, total: 8, flagged: 0, why: null };
  it("flagged with no amount is a problem; nothing flagged is good", () => {
    expect(wasteHeadline({ ...w, flagged: 2 }).variant).toBe("problem");
    expect(textOf(wasteHeadline({ ...w, flagged: 2 }))).toContain("2 checks flag waste that the export cannot price");
    expect(wasteHeadline({ ...w, waste: 0, saving: null, flagged: 1 }).variant).toBe("problem");
    expect(wasteHeadline(w).variant).toBe("good");
    expect(textOf(wasteHeadline({ ...w, waste: 100, flagged: 1 }))).toContain("cannot price");
  });
});

describe("streams, silent tasks and the failover copy read their own columns", () => {
  it("a stream says when it was last read, never the check's threshold as days", () => {
    expect(lastReadText({ last_read_at: "2026-09-10T08:00:00", read_queries: 4, idle_days: 14 })).toBe("last read Sep 10, 4 reads in 14 days");
    expect(lastReadText({ last_read_at: null, reasons: "not read in 14 days", idle_days: 14 })).toBe("never read in the last 14 days");
    expect(lastReadText({ last_read_at: null, reasons: "goes stale in 2 days", idle_days: 14 })).toBe("reads not recorded");
    expect(streamItems([{ stream_name: "S", stream_fqn: "D.S.S", status: "WARN", is_stale: false, days_to_stale: 3, idle_days: 14, reasons: "goes stale in 3 days" }])[0].detail).toBe("reads not recorded");
  });
  const g = (o: any) => ({ kind: "GROUP", status: "OK", group_name: "G", is_primary: false, is_secondary: true, replication_schedule: "240 MINUTE", lag_hours: 1, refreshes: 10, completed_refreshes: 10, failed_refreshes: 0, last_phase: "COMPLETED", reasons: "", ...o });
  it("schedules: minutes, hours and days; a cron is not compared", () => {
    expect(scheduleHours("10080 MINUTE")).toBe(168);
    expect(scheduleHours("4 HOUR")).toBe(4);
    expect(scheduleHours("USING CRON 0 * * * * UTC")).toBeNull();
  });
  it("behind its own schedule, no completed copy and a failed refresh are bad; a copy inside its schedule or a cost-only flag is not", () => {
    const f = failoverOf([
      g({ group_name: "MAIN", status: "WARN", lag_hours: 162, replication_schedule: "10080 MINUTE", reasons: "secondary is 162 h behind" }),
      g({ group_name: "EU", status: "CRITICAL", lag_hours: 52, replication_schedule: "240 MINUTE", reasons: "secondary is 52 h behind", failed_refreshes: 12, refreshes: 180 }),
      g({ group_name: "REF", status: "WARN", lag_hours: 6, reasons: "300 USD of replication credits" }),
      g({ group_name: "NEW", status: "CRITICAL", lag_hours: null, completed_refreshes: 0, refreshes: 3, reasons: "no completed refresh in the window" }),
      g({ group_name: "BAD", status: "CRITICAL", last_phase: "FAILED", lag_hours: 2, reasons: "latest refresh FAILED" }),
    ])!;
    expect(f.bad.map((x) => [x.name, x.kind])).toEqual([["NEW", "no_copy"], ["BAD", "failed"], ["EU", "behind"]]);
  });
  it("every group not assessed is no verdict; a missing list is null", () => {
    expect(failoverOf([g({ status: "NOT_ASSESSED", lag_hours: null })])).toBeNull();
    expect(failoverOf(null)).toBeNull();
    expect(failoverOf([g({})])!.bad).toEqual([]);
  });
  it("the people funnel takes the first step from the auth state, not from the password list", () => {
    const p = peopleOf([{ user_name: "A", user_type: "PERSON", has_mfa: false }, { user_name: "B", user_type: "PERSON", has_mfa: false }, { user_name: "C", user_type: "PERSON", has_mfa: true }], [{ user_name: "A", user_type: "PERSON", has_mfa: false, has_password: true, password_only_logins: 2 }])!;
    expect([p.people, p.noMfa, p.withPassword]).toEqual([3, 2, 1]);
  });
});

describe("before and after: the direction is the size, the money is the money", () => {
  const days = Array.from({ length: 10 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`);
  const r = (o: any) => ({ warehouse: "W (7)", baseline_size: "Large", current_size: "Medium", current_size_since: "2026-09-05T00:05:00", size_credit_ratio: 0.5, ...o });
  it("a smaller size whose cost rose is still smaller", () => {
    const usd = new Map(days.map((d) => [d, d < "2026-09-05" ? 10 : 30]));
    const c = sizeChangeOf(r({}), usd, new Map(), days, null)!;
    expect(c.dir).toBe("down");
    expect(c.after! > c.before!).toBe(true);
    expect(textOf(beforeAfterHeadline({ name: "W", before: 10, after: 30, faster: null, changes: 1, dir: c.dir, why: null }))).toContain("made smaller");
    expect(sizeChangeOf(r({ size_credit_ratio: 2 }), usd, new Map(), days, null)!.dir).toBe("up");
    expect(sizeChangeOf(r({ size_credit_ratio: null }), usd, new Map(), days, null)!.dir).toBeNull();
  });
  it("a warehouse missing from the daily check has no before or after, not $0", () => {
    const c = sizeChangeOf(r({}), null, new Map(), days, null)!;
    expect([c.before, c.after, c.missing]).toEqual([null, null, "not in the daily check"]);
    expect(beforeAfterHeadline({ name: null, before: null, after: null, faster: null, changes: 1, dir: null, why: "No credit price in this export" }).variant).toBe("not_run");
    expect(beforeAfterHeadline({ name: null, before: null, after: null, faster: null, changes: 0, dir: null, why: null }).variant).toBe("none_before");
  });
});

describe("lists: a place for each kind", () => {
  it("dates alone never fill the five", () => {
    const g = [["d1", "d2", "d3"], ["lost"], ["broken1", "broken2"], [], ["money"]];
    expect(pickFive(g)).toEqual(["d1", "d2", "lost", "broken1", "money"]);
    expect(pickFive([["a"], ["b"]])).toEqual(["a", "b"]);
  });
  it("waste: a quota per kind", () => {
    const e = (id: string, unit: any, usd: number | null) => ({ id, unit, usd, title: id });
    const l = [e("w1", "waste", 9), e("w2", "waste", 8), e("w3", "waste", 7), e("w4", "waste", 6), e("s1", "saving", 1), e("m1", "month", 1)];
    expect(pickPerKind(l, (x) => x.unit, (x) => x.usd, (x) => x.id).map((x) => x.id)).toEqual(["w1", "w2", "w3", "s1", "m1"]);
  });
});

describe("a period is never typed", () => {
  it("no cost or today screen prints a fixed '30 days'", () => {
    const dir = join(process.cwd(), "src", "screens");
    readdirSync(dir).filter((f) => /^(cost|today|fix)/.test(f) && /\.(ts|tsx)$/.test(f)).forEach((f) => {
      const src = readFileSync(join(dir, f), "utf8").split("\n").filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*") && !l.trim().startsWith("/**"));
      expect(src.filter((l) => /\b30 days\b/.test(l)), f).toEqual([]);
    });
  });
});
