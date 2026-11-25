import { describe, expect, it } from "vitest";
import { textOf } from "../screens/headline";
import { todayHeadline } from "../screens/today_headline";
import type { TodayIn } from "../screens/today_headline";
import { bypassItems, monitorsOf, peopleOf, pipeItems, rankDates, sensitiveOf, silentOf, streamItems, taskItems, waitsOf } from "../screens/today_data";
import { toKitActions } from "../screens/fix_kit";

const none: TodayIn = { role: "data_engineer", stream: null, lostStreams: null, date: null, tasks: null, pipes: null, loads: null, tasksPart: 0, pipesPart: 0, loadsPart: 0, spend: null, pct: null, noEarlier: false, changeWhy: null, stopWarehouses: null, limitsNear: null, people: null, admins: null, contract: null, failover: null, datedRead: false, unread: [], why: null };

describe("today headline: five variants, the subject by the written order", () => {
  it("lost data beats a deadline beats broken; the broken count follows", () => {
    const h = todayHeadline({ ...none, stream: { name: "S1", days: 1.5 }, date: { name: "M", kind: "limit", days: 1, passed: false, label: "Limit M is reached in 1.0 day" }, tasks: 4, pipes: 2 });
    expect(h.variant).toBe("problem");
    expect(h.subject).toBe("lost");
    expect(textOf(h)).toBe("Stream S1 loses data in 1.5 days; 4 tasks and 2 pipes fail.");
  });
  it("a date farther than two days is not the headline", () => {
    const h = todayHeadline({ ...none, date: { name: "M", kind: "limit", days: 8, passed: false, label: "x" }, tasks: 1, pipes: 0 });
    expect(h.subject).toBe("broken");
    expect(textOf(h)).toBe("1 task fails.");
  });
  it("a passed date is a deadline", () => {
    expect(todayHeadline({ ...none, date: { name: "M", kind: "limit", days: 0, passed: true, label: "Limit M is passed" }, tasks: 0, pipes: 0 }).subject).toBe("deadline");
  });
  it("all good only when the broken checks ran", () => {
    expect(todayHeadline({ ...none, tasks: 0, pipes: 0, loads: 0 }).variant).toBe("good");
    expect(todayHeadline({ ...none, spend: 100, pct: 3 }).parts.map((x) => x.t).join("")).not.toContain("Nothing is broken");
  });
  it("no earlier data, not run and no permission", () => {
    expect(todayHeadline({ ...none, tasks: 0, pipes: 0, loads: 0, spend: 500, noEarlier: true }).variant).toBe("none_before");
    expect(todayHeadline({ ...none, tasks: 0, pipes: 0, loads: 0, spend: 500, changeWhy: "the check failed in the export" }).variant).toBe("not_run");
    expect(todayHeadline({ ...none, why: "the check failed in the export" }).variant).toBe("not_run");
    expect(todayHeadline({ ...none, why: "the role can't read ACCOUNT_USAGE.X" }).variant).toBe("no_access");
  });
  it("each role gets its own sentence from the same figures", () => {
    const i: TodayIn = { ...none, tasks: 4, pipes: 4, loads: 0, tasksPart: 4, spend: 90000, pct: 36, stopWarehouses: 6, limitsNear: 2, people: 29, admins: 4, failover: { name: "RG_X", kind: "behind", hours: 52 }, datedRead: true, contract: { state: "runs_out", runsOut: "6 Nov", endDate: "25 Nov", short: 73732, currency: "USD", why: null } };
    expect(textOf(todayHeadline({ ...i, role: "finops" }))).toBe("This account spent $90,000, up 36%; 2 spending limits are passed or on pace to pass and would stop 6 warehouses.");
    expect(textOf(todayHeadline({ ...i, role: "governance" }))).toBe("29 people sign in with only a password; 4 are administrators.");
    expect(textOf(todayHeadline({ ...i, role: "cto", waste: 17000 }))).toBe("This account spent $90,000, up 36%; $17,000 paid for nothing.");
    expect(textOf(todayHeadline({ ...i, role: "data_engineer" }))).toBe("This account spent $90,000, up 36%.");
    expect(textOf(todayHeadline({ ...i, role: "cto", spend: null, pct: null }))).toBe("4 tasks and 4 pipes fail; 4 more fail in part, the failover copy is 52 h behind.");
    expect(textOf(todayHeadline({ ...i, role: "cfo" }))).toBe("The contract is empty about 6 Nov; $73,732 of use is not covered.");
  });
  it("the CFO without a contract date still gets a headline from the bill", () => {
    expect(todayHeadline({ ...none, role: "cfo", spend: 100, pct: 1 }).variant).toBe("good");
  });
});

describe("today data: a column or nothing", () => {
  it("streams: lost has no days, the nearest comes first, OK rows are left out", () => {
    const items = rankDates(streamItems([
      { stream_name: "A", stream_fqn: "D.S.A", status: "WARN", is_stale: false, days_to_stale: 4 }, { stream_name: "B", stream_fqn: "D.S.B", status: "CRITICAL", is_stale: true, days_to_stale: -9 },
      { stream_name: "C", stream_fqn: "D.S.C", status: "CRITICAL", is_stale: false, days_to_stale: 1.5 }, { stream_name: "D", stream_fqn: "D.S.D", status: "OK", is_stale: false, days_to_stale: 7 },
    ]));
    expect(items.map((x) => x.name)).toEqual(["B", "C", "A"]);
    expect(items[0].days).toBeNull();
  });
  it("monitors: used 100% or more is passed whatever the status; a monitor with no date and no overrun is not dated", () => {
    const m = monitorsOf([{ monitor_name: "R1", status: "OK", used_pct: 103, days_to_quota: -0.6, has_suspend: true }, { monitor_name: "R2", status: "WARN", used_pct: 60, days_to_quota: null, has_suspend: true }, { monitor_name: "R3", status: "WARN", used_pct: 90, days_to_quota: 1, has_suspend: true }], null)!;
    expect(m.items.map((x) => [x.name, x.passed])).toEqual([["R1", true], ["R3", false]]);
    expect(m.of).toBe(3);
  });
  it("bypass: days counted from the end of the data day", () => {
    const b = bypassItems([{ user_name: "U", mfa_bypass_active: true, mfa_bypass_until: "2026-09-24T00:00:00" }, { user_name: "V", mfa_bypass_active: false, mfa_bypass_until: "2026-09-24T00:00:00" }], "2026-09-20");
    expect(b).toHaveLength(1);
    expect(b[0].days).toBe(3);
  });
  it("tasks and pipes: names are the short names, ids the full ones; pipes sum their files", () => {
    const t = taskItems([{ task_full_name: "D.S.T1", task_name: "T1", status: "CRITICAL", failed_runs: 9, runs: 35, consecutive_failures: 9, last_success_time: null }]);
    expect(t[0].name).toBe("T1");
    expect(t[0].id).toBe("D.S.T1");
    expect(t[0].detail).toContain("no good run in the window");
    const p = pipeItems([{ pipe_full_name: "D.S.P", status: "WARN", failed_files: 3, files: 10 }, { pipe_full_name: "D.S.P", status: "WARN", failed_files: 2, files: 5 }]);
    expect(p).toHaveLength(1);
    expect(p[0].failed).toBe(5);
    expect(p[0].kind).toBe("pipe");
  });
  it("silent failures and waits sum their columns; no rows is null, not zero", () => {
    expect(silentOf(null)).toBeNull();
    expect(silentOf([{ status: "CRITICAL", finding: "silent_failures", failed_runs_in_graph: 5 }, { status: "OK", finding: "ok", failed_runs_in_graph: 9 }, { status: "WARN", finding: "admin_owner", has_error_integration: true, failed_runs_in_graph: 7 }])).toMatchObject({ roots: 1, runs: 5 });
    expect(waitsOf(null)).toBeNull();
    expect(waitsOf([{ blocked_s_sum: 3600, waiting_at_capacity_s_sum: 7200, waiting_for_compute_s_sum: 0, compile_s_sum: 1800 }])).toMatchObject({ lock: 1, full: 2, start: 0, compile: 0.5 });
  });
  it("people: services and SYSTEM are never counted as people", () => {
    const rows = [
      { user_name: "P1", user_type: "PERSON", has_mfa: false, has_password: true, password_only_logins: 4, admin_roles: "ACCOUNTADMIN" },
      { user_name: "P2", user_type: "PERSON", has_mfa: false, has_password: true, password_only_logins: 0, admin_roles: "" },
      { user_name: "S1", user_type: "SERVICE", has_mfa: false, has_password: true, password_only_logins: 9, admin_roles: "" },
      { user_name: "SYSTEM", user_type: "", has_mfa: false, has_password: false, password_only_logins: 1, admin_roles: "" },
    ];
    const r = peopleOf([{ user_name: "P1", user_type: "PERSON", has_mfa: false }, { user_name: "P2", user_type: "PERSON", has_mfa: false }, { user_name: "P3", user_type: "PERSON", has_mfa: true }, { user_name: "S1", user_type: "SERVICE", has_mfa: false }], rows)!;
    expect(r).toMatchObject({ people: 3, noMfa: 2, passwordOnly: 1, admins: 1 });
    expect(peopleOf([{ user_name: "P1", user_type: "PERSON" }], rows)!.noMfa).toBeNull();
    expect(peopleOf(null, null)).toBeNull();
  });
  it("sensitive reads: people, services and SYSTEM apart; an unknown kind is counted as unknown", () => {
    const t = new Map([["P1", "PERSON"], ["S1", "SERVICE"]]);
    const s = sensitiveOf([
      { user_name: "P1", queries: 10, unmasked_columns: "A", table_fqn: "D.S.T" }, { user_name: "S1", queries: 5, unmasked_columns: "A", table_fqn: "D.S.T" },
      { user_name: "SYSTEM", queries: 3, unmasked_columns: "A", table_fqn: "D.S.U" }, { user_name: "X", queries: 2, unmasked_columns: "A", table_fqn: "D.S.U" }, { user_name: "P1", queries: 99, unmasked_columns: "", table_fqn: "D.S.V" },
    ], t)!;
    expect(s).toMatchObject({ reads: 20, people: 10, services: 5, system: 3, unknown: 2, tables: 2 });
    expect(sensitiveOf([], null)).toBeNull();
  });
});

describe("fix list: one unit per row, kinds apart", () => {
  it("a template with no price is a decision or a risk, never $0", () => {
    const a: any = { key: "k", kind: "policy", team: "FinOps", label: "Tag 3 objects", n: 3, usd: null, unit: null, effort: "1 day", how: "CREATE TAG x;", main: { query_id: "c" }, base: null, critical: false, checkCount: 1, contextUsd: null, wasteEntry: null };
    const [row] = toKitActions([a], 30);
    expect(row.kind).toBe("ask");
    expect(String(row.amount)).not.toContain("$");
  });
});

import { fixFirstHeadline } from "../screens/today_headline";
describe("fix first headline", () => {
  const base = { total: 50, quick: 15, quickMins: 30, nearest: { days: 1.5, passed: false }, lost: 0, why: null };
  it("names a date only when it is close or passed", () => {
    expect(textOf(fixFirstHeadline(base))).toBe("15 of 50 fixes take half an hour or less; one cannot wait 1.5 days.");
    expect(textOf(fixFirstHeadline({ ...base, nearest: { days: 9, passed: false } }))).toBe("15 of 50 fixes take half an hour or less.");
    expect(fixFirstHeadline({ ...base, nearest: { days: 0, passed: true } }).variant).toBe("problem");
  });
  it("no fix is good, a missing list is not run or no permission", () => {
    expect(fixFirstHeadline({ ...base, total: 0 }).variant).toBe("good");
    expect(fixFirstHeadline({ ...base, total: null, why: "the check failed in the export" }).variant).toBe("not_run");
    expect(fixFirstHeadline({ ...base, total: null, why: "the role can't read X" }).variant).toBe("no_access");
  });
});
