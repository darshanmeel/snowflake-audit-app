// The explorers, Find's kinds and the spill verdict: the pure rules, on made-up rows.
import "../App";
import { describe, expect, it } from "vitest";
import { fixesOf } from "../components/profile";
import { reach } from "../screens/lin_look";
import { appsOf, withOthers } from "../screens/obj-find.screen";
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
