// Compute screens: the pure rules behind the pictures and the headlines, on made-up rows.
import { describe, expect, it } from "vitest";
import "../App";
import { spikes } from "../screens/compute-ai.screen";
import { marksOf } from "../screens/compute-serverless.screen";
import { waitsBy } from "../screens/compute-waiting.screen";
import { blockTitle, cellText, changeParts, hrs, kindOfCol, rankChecks, totalOf, usd } from "../screens/topic_kit";
import type { Src } from "../screens/totals";
import { warehousesOf } from "../screens/wh_data";

const src = (rows: any[] | null, more: Partial<Src> = {}): Src => ({ id: "x", loading: false, rows, data: {}, disc: 0, why: null, shown: rows ? rows.length : 0, total: rows ? rows.length : 0, cut: false, empty: false, truncatedAt: null, ...more });

describe("one verdict per warehouse", () => {
  const none = { pressure: null, over: null, under: null, cover: null, config: null, spend: null };
  const idle = (id: string, pct: number, status = "WARN") => ({ warehouse_id: id, status, idle_share_pct: pct, est_wasted_usd_list: 10 });
  it("mostly idle comes before memory, less idle after it", () => {
    const l = warehousesOf({ ...none, idle: [idle("1", 80), idle("2", 20)], pressure: [{ warehouse_id: "1", status: "WARN", pressure: "MEMORY" }, { warehouse_id: "2", status: "WARN", pressure: "MEMORY" }] });
    expect(l.map((w) => [w.id, w.verdict])).toEqual([["1", "idle"], ["2", "memory"]]);
  });
  it("a warehouse the role cannot see is unknown, never fine", () => {
    expect(warehousesOf({ ...none, idle: null, cover: [{ warehouse_id: "9", warehouse_name: "W", not_assessed_reason: "not_in_show_warehouses" }] })[0].verdict).toBe("unknown");
  });
  it("a spend that is not recorded is null, and an idle row that was not judged flags nothing", () => {
    const [w] = warehousesOf({ ...none, idle: [{ ...idle("1", 95, "NOT_ASSESSED") }] });
    expect(w.usd).toBeNull(); expect(w.verdict).toBe("ok");
  });
});

describe("cells and totals", () => {
  it("reads the discounted money, and a cut list gives no total", () => {
    expect(usd({ a_usd: 10, a_usd_disc: 8 }, "a_usd")).toBe(8);
    expect(totalOf(src([{ v: 1 }, { v: 2 }]), (r) => r.v)).toBe(3);
    expect(totalOf(src([{ v: 1 }], { cut: true }), (r) => r.v)).toBeNull();
    expect(totalOf(src([{ v: null }]), (r) => r.v)).toBeNull();
  });
  it("a missing value is a dash, a zero is a zero, a code is words", () => {
    expect(cellText({ est_usd_list: null }, { k: "est_usd_list" })).toBe("–");
    expect(cellText({ queued_hours: 0 }, { k: "queued_hours" })).toBe("0");
    expect(cellText({ verdict: "plain_sql" }, { k: "verdict" })).toBe("plain sql");
    expect(kindOfCol("days_seen")).not.toBe("day");
    expect(hrs(0.5)).toBe("30 min");
  });
  it("a check that did not run is said so, never 'nothing found'", () => {
    expect(blockTitle({ id: "x", cols: [] }, src(null, { why: "needs Enterprise" }))).toMatch(/not shown/);
    expect(blockTitle({ id: "x", cols: [] }, src([]))).toMatch(/nothing found/);
  });
  it("no earlier period gives no change", () => {
    expect(changeParts(10, null)).toEqual([]);
    expect(changeParts(10, 0)).toEqual([]);
    expect(changeParts(150, 100).map((x) => x.t).join("")).toBe("; up 50% on the period before");
    expect(changeParts(95, 0.38).map((x) => x.t).join("")).toBe("; up from $0.38 the period before");
    expect(changeParts(50, 100).find((x) => x.b)!.tone).toBe("down");
  });
});

describe("pictures", () => {
  it("a day stands out at twice the typical day and $100 above it; today is not judged", () => {
    const days = [10, 10, 10, 10, 300, 900].map((value, i) => ({ day: `2026-01-0${i + 1}`, value }));
    expect(spikes(days, "2026-01-06").list.map((d) => d.day)).toEqual(["2026-01-05"]);
    expect(spikes(days.map((d) => ({ ...d, value: d.value / 100 })), null).list).toEqual([]);
  });
  it("a dropped table or one with no read count has no mark", () => {
    expect(marksOf([{ table_fqn: "A.B.C", read_queries: 1, est_clustering_usd_list: 5 }, { table_fqn: "A.B.D", read_queries: null, est_clustering_usd_list: 5 }], [{ table_fqn: "A.B.E", is_dropped: true, read_queries: 0, est_search_optimization_usd_list: 9 }], null).map((m) => m.name)).toEqual(["C"]);
  });
  it("compile is not part of the wait order", () => {
    const g = (k: string, lock: number, comp: number) => ({ key: [k], value: lock, also: { compilation_s: comp } });
    expect(waitsBy([g("A", 3600, 0), g("B", 60, 360000)]).map((x) => x.name)).toEqual(["A", "B"]);
  });
});

it("fixes: waste, then saving, then risk; the larger first", () => {
  const f = (query_id: string, kind: string | null, usd_: number): any => ({ query_id, money: kind ? { kind, usd: usd_, basis: "flagged" } : null, status_counts: { WARN: 1 } });
  expect(rankChecks([f("r", null, 0), f("s", "saving", 900), f("w1", "waste", 5), f("w2", "waste", 50)]).map((x) => x.query_id)).toEqual(["w2", "w1", "s", "r"]);
});
