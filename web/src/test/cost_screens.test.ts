import { describe, expect, it } from "vitest";
import { beforeAfterHeadline, changeHeadline, contractHeadline, pickSubject, textOf, wasteHeadline, whoHeadline } from "../screens/headline";
import { marksOf, median } from "../screens/cost_days";
import { aggOf, changeOf, contractOf, datesOf, forecastOf, kindCounts, limitsOf, srcOf, wasteOf, whyNot } from "../screens/totals";
import { sizeChangeOf } from "../screens/cost-before-after.screen";
import { actionEntries } from "../screens/cost-waste.screen";
import { setCostCutoff } from "../components/overview_tile";
import type { FetchState } from "../types";

const ready = (rows: any[], extra: any = {}): FetchState => ({ phase: "ready", outcome: "ok_rows", error: null, data: { rows, rows_total: rows.length, discount_pct: 0, ...extra } });
const na = (label: string): FetchState => ({ phase: "ready", outcome: "not_assessed", error: null, data: { not_assessed: { label } } });

describe("headlines: five variants, a pure function of the figures", () => {
  const base = { spend: 1000, why: null, pct: 36, delta: 265, noEarlier: false, days: 30, top: { name: "Warehouses", delta: 120 } };
  it("problem, all good, no earlier data, not run, no permission", () => {
    expect(changeHeadline(base).variant).toBe("problem");
    expect(textOf(changeHeadline(base))).toContain("Warehouses is +$120 of the +$265 rise");
    expect(changeHeadline({ ...base, pct: 2, delta: 20 }).variant).toBe("good");
    expect(changeHeadline({ ...base, pct: null, delta: null }).variant).toBe("none_before");
    expect(changeHeadline({ ...base, spend: null, why: "the check failed in the export" }).variant).toBe("not_run");
    expect(changeHeadline({ ...base, spend: null, why: "the audit role can't read ACCOUNT_USAGE.X" }).variant).toBe("no_access");
  });
  it("a fall is down, never up, and no cause is named", () => {
    const t = textOf(changeHeadline({ ...base, pct: -20, delta: -200, top: null }));
    expect(t).toContain("down 20%");
    expect(t).not.toMatch(/because|caused by|job/);
  });
  it("the subject follows the written order: a deadline beats a risk beats money", () => {
    const c = [{ subject: "money" as const, value: 9e9, name: "a", parts: [] }, { subject: "risk" as const, value: 1, name: "b", parts: [] }, { subject: "deadline" as const, value: 1, name: "c", parts: [] }];
    expect(pickSubject(c)!.name).toBe("c");
    expect(pickSubject([c[0], { ...c[0], name: "0", value: 9e9 }])!.name).toBe("0");
  });
  it("contract: deadline first, then the limits, then all good", () => {
    const i = { currency: "USD", runwayDays: 47, daysToEnd: 65, gapDays: 19, short: 73732, depletion: "2026-11-06", endDate: "2026-11-25", noStop: 21, noStopOf: 57, noStopUsd: 32773, why: null, whyLimits: null };
    expect(textOf(contractHeadline(i))).toContain("19 days before it ends");
    expect(contractHeadline({ ...i, runwayDays: 90 }).subject).toBe("risk");
    expect(contractHeadline({ ...i, runwayDays: 90, noStop: 0 }).variant).toBe("good");
    expect(contractHeadline({ ...i, runwayDays: null, noStop: null, why: "not in this export" }).variant).toBe("not_run");
    expect(textOf(contractHeadline({ ...i, currency: "EUR", short: 100 }))).toContain("100 EUR short");
  });
  it("who pays and waste: kinds stay apart, gaps are said", () => {
    expect(whoHeadline({ untaggedPct: 61, untagged: 53229, total: 86764, why: null }).variant).toBe("problem");
    expect(whoHeadline({ untaggedPct: 5, untagged: 10, total: 100, why: null }).variant).toBe("good");
    expect(whoHeadline({ untaggedPct: null, untagged: null, total: null, why: "no cost-center split" }).variant).toBe("not_run");
    const w = textOf(wasteHeadline({ waste: 100, saving: 200, storage: 5, ran: 3, total: 4, flagged: 0, why: null }));
    expect(w).toBe("$100 paid for nothing; a change could save $200; storage frees $5 a month.");
    expect(wasteHeadline({ waste: null, saving: null, storage: null, ran: 0, total: 44, flagged: 0, why: null }).variant).toBe("not_run");
  });
  it("before and after: a rise is a problem, 'no faster' only when speed was compared", () => {
    const i = { name: "A", before: 34, after: 82, faster: false, changes: 7, why: null };
    expect(textOf(beforeAfterHeadline(i))).toContain("no faster");
    expect(textOf(beforeAfterHeadline({ ...i, faster: null }))).toContain("speed not compared");
    expect(beforeAfterHeadline({ ...i, changes: 0 }).variant).toBe("none_before");
    expect(beforeAfterHeadline({ ...i, after: 35 }).variant).toBe("good");
  });
});

describe("totals: one source, a missing figure carries its reason", () => {
  it("a check that did not run is a reason, never $0", () => {
    expect(whyNot(na("needs Enterprise edition"))).toContain("needs Enterprise edition");
    const s = srcOf("x", na("the role cannot see it"), true);
    expect(s.rows).toBeNull();
    expect(changeOf(s, 30).delta.value).toBeNull();
    expect(changeOf(s, 30).delta.why).toContain("cannot see");
    expect(srcOf("x", ready([]), false).why).toBe("not in this export");
  });
  it("change: the rise ties to the movers and an unpriced period has no change", () => {
    const rows = [
      { billing_origin_product: "A", est_current_usd_list: 150, est_previous_usd_list: 100, status: "WARN" },
      { billing_origin_product: "B", est_current_usd_list: 40, est_previous_usd_list: 60, status: "OK" },
      { billing_origin_product: "TOTAL", is_total_row: true, est_current_usd_list: 190, est_previous_usd_list: 160, status: "OK" },
    ];
    const c = changeOf(srcOf("cost_period_over_period", ready(rows), true), 30);
    expect(c.delta.value).toBe(30);
    expect(c.rise).toBe(50);
    expect(Math.round(c.pct!)).toBe(19);
    const none = changeOf(srcOf("cost_period_over_period", ready([{ billing_origin_product: "A", est_current_usd_list: null, est_previous_usd_list: null, status: "NOT_ASSESSED", price_basis: "unpriced" }]), true), 30);
    expect(none.delta.value).toBeNull();
    expect(none.noEarlier).toBe(true);
  });
  it("aggregate: an unpriced total is –, with the price reason", () => {
    const a = aggOf("c", { phase: "ready", outcome: "ok_rows", error: null, data: { groups: [], total_value: null, null_value_rows: 3 } }, true);
    expect(a.total).toBeNull();
    expect(a.why).toMatch(/No credit price/);
  });
  it("forecast and contract read their own columns; a contract in another currency stays in it", () => {
    const f = forecastOf(srcOf("f", ready([{ is_total_row: true, est_projected_usd_list: 99, est_last_month_usd_list: 70, est_month_to_date_usd_list: 60, days_in_month: 30, days_in_last_month: 31 }]), true));
    expect(f.projected.value).toBe(99);
    const c = contractOf(srcOf("c", ready([{ status: "WARN", currency: "EUR", runway_days: 40, days_to_contract_end: 60, projected_unused: -500, prepaid_balance: 1000, daily_burn: 25, projected_depletion_date: "2026-11-06T00:00:00", contract_end_date: "2026-11-25T00:00:00" }]), true));
    expect(c.usd).toBe(false);
    expect(c.short.value).toBe(500);
    expect(c.gapDays).toBe(19);
    expect(contractOf(srcOf("c", na("no contract"), true)).short.value).toBeNull();
  });
  it("limits: the check's own count wins, unseen warehouses are counted apart", () => {
    const cov = srcOf("cov", ready([
      { account_id: "A", warehouse_id: "1", warehouse_name: "W1", has_suspend: false, status: "WARN", est_window_usd_list: 100 },
      { account_id: "A", warehouse_id: "2", warehouse_name: "W2", has_suspend: true, status: "OK", est_window_usd_list: 50 },
      { account_id: "A", warehouse_id: "3", warehouse_name: "W3", has_suspend: false, status: "NOT_ASSESSED", est_window_usd_list: null },
    ]), true);
    const proj = srcOf("p", ready([{ monitor_name: "M", status: "WARN", days_to_quota: 3 }, { monitor_name: "N", status: "OK", days_to_quota: null }]), true);
    const l = limitsOf(cov, proj);
    expect(l.noStop.n).toBe(1);
    expect(l.noStop.hidden).toBe(1);
    expect(l.noStop.usd.value).toBe(100);
    expect(l.pace.nearest).toEqual({ name: "M", days: 3 });
    const own = limitsOf(cov, proj, { query_id: "cov", affected: { flagged: 27, total: 51, noun: "warehouses" }, money: { basis: "all", usd: 500, usd_flagged: 400 } });
    expect([own.noStop.n, own.noStop.of, own.noStop.usd.value]).toEqual([27, 51, 400]);
  });
  it("waste: three kinds, none added; no check run is –", () => {
    const w = wasteOf({}, 30);
    expect(w.waste.value).toBeNull();
    expect(w.ran).toBe(0);
    expect(w.waste.why).toBeTruthy();
  });
  it("dates: today is partial and named once", () => {
    setCostCutoff({ data_through: "2026-09-20", partial_day: "2026-09-21" });
    const d = datesOf({ as_of_date: "2026-09-21", cost_cutoff: { data_through: "2026-09-20", partial_day: "2026-09-21" }, price_basis: { label: "list rate" } }, 30);
    expect(d.partialDay).toBe("2026-09-21");
    expect(d.dataThrough).toBe("2026-09-20");
    expect(d.month).toBe("September");
  });
  it("user kinds: people, services and SYSTEM are counted apart, never guessed from a name", () => {
    const t = new Map([["A", "PERSON"], ["SERVICE_USER_ONE", "SERVICE"]]);
    expect(kindCounts(["A", "SERVICE_USER_ONE", "SYSTEM", "B"], t)).toBe("1 people, 1 services, 1 kind not recorded; SYSTEM apart");
    expect(kindCounts(["A"], null)).toBeNull();
  });
});

describe("day marks: a line far above its own typical day", () => {
  const days = Array.from({ length: 10 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`);
  const svc = new Map([["WAREHOUSE_METERING", new Map(days.map((d) => [d, d === "2026-09-05" ? 900 : 100]))], ["AI", new Map(days.map((d) => [d, d === "2026-09-06" ? 150 : 100]))]]);
  it("marks the 900 day and not the 150 day (under the floor), and not a partial day", () => {
    const m = marksOf(svc, days, null);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ day: "2026-09-05", service: "WAREHOUSE_METERING", value: 900, typical: 100 });
    expect(marksOf(svc, days, "2026-09-05")).toHaveLength(0);
    expect(median([3, 1, 2, 10])).toBe(2.5);
  });
});

describe("before and after: whole days, the change day in neither side", () => {
  const days = Array.from({ length: 10 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`);
  const usd = new Map(days.map((d) => [d, d < "2026-09-05" ? 10 : 30]));
  const qry = new Map(days.map((d) => [d, { q: 10, e: d < "2026-09-05" ? 100 : 100 }]));
  const r = { warehouse: "COMPUTE_ONE (7)", baseline_size: "Small", current_size: "Large", current_size_since: "2026-09-05T00:05:00", resized_by: "USER_ONE", est_saving_usd_list: 40 };
  it("averages each side, leaves out the change day and today, compares speed", () => {
    const c = sizeChangeOf(r, usd, qry, days, "2026-09-10")!;
    expect([c.name, c.id, c.before, c.after, c.nb, c.na]).toEqual(["COMPUTE_ONE", "7", 10, 30, 4, 4]);
    expect(c.faster).toBe(false);
    expect(sizeChangeOf({ ...r, baseline_size: null }, usd, qry, days, null)).toBeNull();
    const f = sizeChangeOf(r, usd, new Map(days.map((d) => [d, { q: 10, e: d < "2026-09-05" ? 100 : 50 }])), days, null)!;
    expect(f.faster).toBe(true);
  });
});

describe("waste actions: a quota per kind, never only one kind", () => {
  const e = (id: string, unit: any, usd: number) => ({ id, unit, usd, title: id } as any);
  it("takes 3 waste, 1 saving and 1 storage first", () => {
    const list = [e("w1", "waste", 9), e("w2", "waste", 8), e("w3", "waste", 7), e("w4", "waste", 6), e("s1", "saving", 1), e("m1", "month", 1), e("n", "waste", null as any)];
    expect(actionEntries(list).map((x) => x.id)).toEqual(["w1", "w2", "w3", "s1", "m1"]);
    expect(actionEntries([e("w1", "waste", 9)]).map((x) => x.id)).toEqual(["w1"]);
  });
});
