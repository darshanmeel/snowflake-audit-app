// The explorers, Find's kinds and the spill verdict: the pure rules, on made-up rows.
import "../App";
import { describe, expect, it } from "vitest";
import { fixesOf } from "../components/profile";
import { reach } from "../screens/lin_look";
import { appsOf, withOthers } from "../screens/obj-find.screen";
import { grantWords } from "../screens/audit.screen";
import { idleWhy } from "../screens/compute-warehouses.screen";
import { mostOn } from "../screens/org.screen";
import { growthTitle, monthChange } from "../screens/obj-storage.screen";
import { partGb, SIZE_PARTS, sumGroups } from "../screens/table_size";
import { fmtBytes } from "../format";
import { cash, cellText, inTb, leadFirst, readable } from "../screens/topic_kit";
import { VERDICTS, warehousesOf } from "../screens/wh_data";

const link = (from: string, to: string) => ({ from, to, declared: true, copied: false, columns: 0, writers: 0, last: null });

describe("lineage, one object", () => {
  it("draws every object once at its shortest distance, also in a loop, and stops at the steps asked for", () => {
    const m = new Map([["A", [link("A", "B"), link("A", "C")]], ["B", [link("B", "C"), link("B", "D")]], ["D", [link("D", "A")]]]);
    expect(reach("A", m, (l) => l.to, 99).map((x) => [x.name, x.d])).toEqual([["B", 1], ["C", 1], ["D", 2]]);
    expect(reach("A", m, (l) => l.to, 1).map((x) => x.name)).toEqual(["B", "C"]);
  });
});

describe("find, every kind", () => {
  it("a Streamlit app listed and seen in use is one app; one never seen has no use recorded", () => {
    const k = appsOf([{ app_type: "STREAMLIT", app_fqn: "D.S.A" }, { app_type: "STREAMLIT", app_fqn: "D.S.B" }, { app_type: "NOTEBOOK", app_fqn: "D.S.N" }],
      [{ app_name: "d.s.a", usage_date: "2026-01-20" }, { app_name: "D.S.OLD", usage_date: "2025-11-01" }], "2026-01-31")!;
    expect([k.n, k.used, k.none]).toEqual([3, 1, 1]);
    expect(appsOf([], [], "2026-01-31")).toBeNull();
  });
  it("a kind only the inventory counts is added with no use; one already listed is not counted twice", () => {
    const l = withOthers([{ kind: "table", n: 5, used: 1, quiet: 0, none: 0, gb: 0 }], [{ object_type: "TABLE", object_count: 9 }, { object_type: "FILE FORMAT", object_count: 2 }, { object_type: "FILE FORMAT", object_count: 1 }, { object_type: "STREAM", object_count: 0 }]);
    expect(l.map((k) => [k.kind, k.n, !!k.noUse])).toEqual([["table", 5, false], ["file format", 3, true]]);
  });
});

describe("a warehouse that spills", () => {
  const wh = (pressure: string) => warehousesOf({ idle: null, under: null, over: null, config: null, spend: null, cover: [{ warehouse_id: "1", warehouse_name: "W" }], pressure: [{ warehouse_id: "1", status: "WARN", pressure, spilled_local_gb_sum: 12, spill_time_pct: 40 }] })[0];
  it("says spill, with the local disk it wrote to, also when it waits for capacity as well", () => {
    expect([wh("MEMORY").verdict, wh("MEMORY_AND_CAPACITY").verdict, wh("CAPACITY").verdict]).toEqual(["memory", "memory", "full"]);
    expect([wh("MEMORY").localGb, wh("MEMORY").spillPct, wh("MEMORY").spillGb]).toEqual([12, 40, null]);
    expect(Object.fromEntries(VERDICTS).memory).toBe("Spills to disk");
  });
});

it("a fix tagged config / spend keeps its tag", () => { expect(fixesOf(["1) do it (config / spend)", "2) look (free)"])).toEqual([{ tag: "Free", text: "Look" }, { tag: "Config", text: "Do it" }]); });

describe("storage", () => {
  const T = 1024 ** 4;
  it("one database is never 'of' a net growth that others shrank", () => {
    expect(growthTitle("D", 1.2 * T, 0.8 * T, -0.7 * T)).toBe("D grew by 1.2 TB, the most; others shrank by 717 GB, +819 GB in all");
    expect(growthTitle("D", 2 * T, 3 * T, 0)).toBe("D grew by 2.0 TB, the most of 3.0 TB");
  });
  it("what grew compares the last two full months and leaves a partial one out", () => {
    const r = (month_start: string, table_bytes: number, failsafe_bytes: number, is_partial_month = false) => ({ row_kind: "database", database_name: "D", month_start, table_bytes, failsafe_bytes, is_partial_month });
    expect(monthChange([r("2026-01-01", 10, 1), r("2026-02-01", 30, 5), r("2026-03-01", 99, 99, true)]).map((x) => [x.table, x.failsafe, x.other])).toEqual([[20, 4, 0]]);
    expect(monthChange([r("2026-02-01", 30, 5)])).toEqual([]);
  });
  it("a database's parts are the sum of its schemas; a part nobody recorded is missing, not zero", () => {
    const G = 1024 ** 3, m = sumGroups([{ database_name: "d", schema_name: "a", active_bytes: G }, { database_name: "D", schema_name: "B", active_bytes: 2 * G, failsafe_bytes: 0 }]);
    expect(SIZE_PARTS.map((x) => partGb(m.get("D"), x))).toEqual([3, null, 0, null]);
    expect(partGb(m.get("D.A"), SIZE_PARTS[0])).toBe(1);
  });
});

it("bytes, GB and the text of a check are the same size", () => {
  expect(fmtBytes(504 * 1024 ** 3)).toBe("504.0 GB");
  expect(fmtBytes(4061.3 * 1024 ** 3)).toBe("4.0 TB");
  expect(inTb("4061.3 GB still billed for 719 dropped copies")).toBe("4.0 TB still billed for 719 dropped copies");
  expect(inTb("504 GB kept for clones")).toBe("504 GB kept for clones");
});

it("the fix of the headline's check comes first, the others keep their order", () => {
  expect(leadFirst([{ query_id: "a" }, { query_id: "b" }, { query_id: "c" }] as any, ["c"]).map((f) => f.query_id)).toEqual(["c", "a", "b"]);
});
it("no raw time, list or minus zero reaches the reader", () => {
  expect(readable("2026-09-20T23:54:07.543541")).toMatch(/Sep 20.* 23:54/);
  expect(readable('["DB.S.T", "DB.S.U"]')).toBe("DB.S.T, DB.S.U");
  expect([cash(-0.001), cash(0)]).toEqual(["$0", "$0"]);
});

it("an idle warehouse's fix fits its own settings", () => {
  const w = (o: any) => idleWhy({ suspend: 60, known: true, stops: 5, pollEvery: null, pollHours: null, idlePct: 50, ...o })[1];
  expect(w({ suspend: null, stops: 90 })).toBe("Find what stops it, then set 1 min");
  expect(w({ suspend: null, stops: 0 })).toBe("Set auto-suspend to 1 min");
  expect(w({ suspend: 600 })).toBe("Let it stop after 1 min");
  expect(w({ pollEvery: 240, pollHours: 300 })).toBe("Run that query less often");
  expect(w({ idlePct: 100 })).toBe("Ask its owner, then switch it off");
  expect(w({})).toBe("Group the work into fewer runs");
  expect(w({ known: false, suspend: null })).toBe("Group the work into fewer runs");
});

it("an event names who got a right, and who gave it apart", () => {
  expect(grantWords({ change_type: "GRANTED", privilege: "USAGE", object_name: "ACCOUNTADMIN", granted_by_role: "SECURITYADMIN" })).toBe("was given USAGE on ACCOUNTADMIN by SECURITYADMIN");
  expect(grantWords({ change_type: "REVOKED", privilege: "USAGE", object_name: "R" })).toBe("lost USAGE on R");
});

it("a spike names a kind of use only when it makes half of it", () => {
  expect([mostOn({ top_usage_type: "storage", top_usage_type_excess: 0.01, excess_amount: 4799 }), mostOn({ top_usage_type: "compute", top_usage_type_excess: 60, excess_amount: 100 })]).toEqual([null, "compute"]);
});

it("a count of deleted rows is a number, not a yes or no", () => { expect(cellText({ rows_deleted: 0 }, { k: "rows_deleted" })).toBe("0"); expect(cellText({ is_deleted: false }, { k: "is_deleted" })).toBe("no"); });
