// Phases 5 to 7: the pure rules behind the Pipelines, Objects, Audit, Organization and Trust screens, on made-up rows, and the screens registry.
import "../App";
import { describe, expect, it } from "vitest";
import { pageForLink, partsOf, TOPICS } from "../components/frame_nav";
import { MERGE, MOST_PARTS } from "../screens/merge_parts";
import { stillOpen } from "../screens/audit.screen";
import { fallsOf } from "../screens/obj-activity.screen";
import { canGo } from "../screens/obj-cleanup.screen";
import { kindsOf } from "../screens/obj-find.screen";
import { inCurrency } from "../screens/org.screen";
import { streamDates } from "../screens/pipe-dynamic.screen";
import { rowsText } from "../screens/pipe-loading.screen";
import { SCREENS } from "../screens/registry";
import { THINGS } from "../screens/things";
import { judged, ranOk } from "../screens/trust.screen";

describe("phase 5, pipelines", () => {
  it("a lost stream comes first, then the nearest date; one without a date is counted, not drawn", () => {
    const r = streamDates([{ stream_fqn: "D.S.A", days_to_stale: 9, status: "WARN" }, { stream_fqn: "D.S.B", is_stale: true, days_to_stale: -2 }, { stream_fqn: "D.S.C", days_to_stale: 1.5 }, { stream_fqn: "D.S.D", days_to_stale: null }]);
    expect(r.dated.map((x) => [x.name, x.tone, x.lost])).toEqual([["B", "crit", true], ["C", "crit", false], ["A", "warn", false]]);
    expect(r.fine).toBe(1);
  });
  it("rows read as people say them", () => { expect([rowsText(171_559_377), rowsText(82), rowsText(2.5e9)]).toEqual(["171.6 million", "82", "2.5 billion"]); });
});

describe("phase 6, objects", () => {
  const days = Array.from({ length: 20 }, (_, i) => `2026-01-${String(i + 1).padStart(2, "0")}`);
  it("a fall compares the first with the last week and names the day it changed; a quiet table is not judged", () => {
    const busy = new Map(days.map((d, i) => [d, i < 10 ? 20 : 5])), quiet = new Map([[days[0], 1]]);
    const [f, ...rest] = fallsOf(new Map([["A", busy], ["B", quiet]]), days);
    expect(rest).toEqual([]); expect(f.fqn).toBe("A"); expect(Math.round(f.pct)).toBe(-75); expect(f.step).toBe(days[10]);
    expect(fallsOf(new Map([["A", busy]]), days.slice(0, 10))).toEqual([]);
  });
  it("objects are counted by kind; a level above the objects is left out; no band is 'no use recorded'", () => {
    const [k, v] = kindsOf([{ key: ["TABLE", "under_30"], value: 5 }, { key: ["TABLE", null], value: 2 }, { key: ["VIEW", "over_360"], value: 1 }, { key: [null, "under_30"], value: 99 }], [{ key: ["TABLE"], value: 7 }]);
    expect([k.kind, k.n, k.used, k.none, k.gb]).toEqual(["table", 7, 5, 2, 7]); expect([v.n, v.quiet]).toEqual([1, 1]);
  });
  it("a table that is still loaded is never just deleted", () => {
    expect(canGo({ loaded: true, owner: "R" }).word).toMatch(/^Stop the load/);
    expect(canGo({ loaded: false, owner: null }).word).toBe("Find the owner");
    expect(canGo({ loaded: false, owner: "R" }).word).toBe("Ask, then delete");
  });
});

describe("phase 7, access to trust", () => {
  const g = (o: any) => ({ change_type: "GRANTED", grantee: "A", privilege: "MANAGE GRANTS", object_name: null, change_time: "2026-01-02", ...o });
  it("a right taken back after it was given is closed; one taken back before is not", () => {
    expect(stillOpen([g({}), g({ change_type: "REVOKED", change_time: "2026-01-03" })])).toEqual([]);
    expect(stillOpen([g({}), g({ change_type: "REVOKED", change_time: "2026-01-01" })]).length).toBe(1);
    expect(stillOpen([g({}), g({ change_type: "REVOKED", change_time: "2026-01-03", grantee: "B" })]).length).toBe(1);
  });
  it("an amount is in the bill's currency, and a missing one is a dash", () => {
    expect([inCurrency(1200, "USD"), inCurrency(1200, "CHF"), inCurrency(null, "USD")]).toEqual(["$1,200", "CHF 1,200", "–"]);
  });
  it("a check that did not run is not finished, and its rows are not counted as judged", () => {
    const f: any[] = [{ outcome: "ok_rows", row_count: 10, status_counts: { NOT_ASSESSED: 3 } }, { outcome: "not_assessed", row_count: 0 }, { outcome: "ok_empty_window", row_count: 0 }];
    expect(f.map(ranOk)).toEqual([true, false, true]);
    expect(judged(f)).toEqual({ rows: 10, not: 3, checks: 1 });
  });
});

describe("every redesigned topic", () => {
  it("has a screen with an overview and a checks part, and unique keys", () => {
    const without = TOPICS.filter((t) => !SCREENS[t.id]).map((t) => t.id);
    expect(without.sort()).toEqual(["findings", "guide"]);
    Object.values(SCREENS).forEach((s) => { const keys = s.parts.map((p) => p.key); expect(new Set(keys).size).toBe(keys.length); expect(keys[0]).toBe("main"); });
  });
  it("has at most eight sub-tabs, and an old sub-tab opens the one that has it now", () => {
    // What a role sees: Today has parts for each role.
    TOPICS.forEach((t) => ["data_engineer", "finops", "governance", "cto", "cfo"].forEach((r) => { const n = partsOf(t, r).length; expect([t.id, r, n <= MOST_PARTS ? "ok" : n]).toEqual([t.id, r, "ok"]); }));
    Object.entries(MERGE).forEach(([topic, plan]) => plan.forEach(([, keys]) => keys.forEach((k) => expect([topic, k, pageForLink(topic, k, "data_engineer")?.subtab]).toEqual([topic, k, keys[0]]))));
  });
  it("lists its parts for every role", () => { TOPICS.forEach((t) => ["data_engineer", "finops", "governance", "cto", "cfo"].forEach((r) => expect(partsOf(t, r).length).toBeGreaterThan(0))); });
  it("a story has a way back to a real topic and tabs with unique keys", () => {
    Object.values(THINGS).forEach((t) => { expect(TOPICS.some((x) => x.id === t.back.tab)).toBe(true); const k = t.tabs.map((x) => x.key); expect(new Set(k).size).toBe(k.length); });
  });
});
