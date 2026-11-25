import { describe, expect, it } from "vitest";
// tab_area first: it loads the registry cycle in the same order the app does
import "../tabs/tab_area";
import { AREA_REGISTRY, OLD_SUBTAB_REDIRECTS, OLD_TAB_REDIRECTS } from "../components/tab_registry";
import { SCREENS } from "../screens/registry";
import { AREAS, ROLES, TOPICS, areasForRole, homeForRole, isKnownTab, pageForLink, partKey, partsOf, placeOf, roleAreasFor } from "../components/frame_nav";
import { areaFacts, factOf, worstOf } from "../components/frame_menu";

const place = (tab: string, subtab: string | null = null, role = "data_engineer") => {
  const p = pageForLink(tab, subtab, role);
  return p && placeOf(p, role);
};

describe("the menu", () => {
  it("has 10 areas and shows each role its own", () => {
    expect(AREAS.map((a) => a.id)).toEqual(["today", "cost", "compute", "performance", "pipelines", "objects", "access", "governance", "audit", "organization", "trust"]);
    expect(areasForRole("data_engineer")).toHaveLength(11);
    expect(areasForRole("cfo").map((a) => a.id)).toEqual(["today", "cost", "organization", "trust"]);
    ROLES.forEach((r) => {
      expect(areasForRole(r)[0].id).toBe("today");
      expect(areasForRole(r).map((a) => a.id)).toContain(placeOf({ tab: homeForRole(r), subtab: null }, r).area.id);
    });
  });

  it("gives the CTO an overview of every area, and no list of objects", () => {
    const areas = areasForRole("cto");
    expect(areas.map((a) => a.id)).toEqual(AREAS.map((a) => a.id));
    areas.filter((a) => a.id !== "today" && a.id !== "trust").forEach((a) => a.topics.forEach((t) => {
      const keys = partsOf(t, "cto").map(partKey);
      expect([t.id, keys[0], keys.length <= 3, keys.includes("checks")]).toEqual([t.id, "main", true, false]);
    }));
    expect(areas.find((a) => a.id === "objects")!.topics.map((t) => t.id)).toContain("obj-storage");
    expect(partsOf(TOPICS.find((t) => t.id === "cost-waste")!, "cto").map(partKey)).toEqual(["main", "idle", "storage"]);
  });

  it("keeps the role's topics real, and totals the same whatever the menu lists", () => {
    ROLES.forEach((r) => areasForRole(r).forEach((a) => { expect(a.topics.length).toBeGreaterThan(0); a.topics.forEach((t) => expect(partsOf(t, r).length).toBeGreaterThan(0)); }));
    expect(roleAreasFor("cto")).toEqual(roleAreasFor("data_engineer"));
    expect(areasForRole("finops").find((a) => a.id === "performance")!.topics.map((t) => t.id)).toEqual(["compute-queries"]);
    expect(place("compute-warehouses", "all", "cto")!.part.subtab).toBe("all");
  });

  it("gives every sub-tab of the registry exactly one place", () => {
    const listed = TOPICS.flatMap((t) => t.parts).map(partKey);
    expect(new Set(listed).size).toBe(listed.length);
    const missing = Object.entries(AREA_REGISTRY).flatMap(([tab, a]) => (a.subtabs.length ? a.subtabs.map((s) => `${tab}.${s.key}`) : [tab])).filter((k) => !listed.includes(k));
    expect(missing).toEqual([]);
  });

  it("still opens a sub-tab no topic lists, beside its area's other pages", () => {
    AREA_REGISTRY.warehouses.subtabs.push({ key: "brandnew", label: "Brand new", ids: ["a_new_check"], refIds: [] });
    const p = placeOf({ tab: "warehouses", subtab: "brandnew" }, "finops");
    AREA_REGISTRY.warehouses.subtabs.pop();
    expect([p.area.id, partKey(p.part), p.hidden]).toEqual(["compute", "warehouses.brandnew", false]);
  });

  it("filters Actions and All findings to the menu's areas", () => {
    expect(roleAreasFor("cfo")).toEqual(["actions", "cost", "waste", "sharing", "coverage", "ai"]);
    expect(roleAreasFor("nobody")).toEqual(roleAreasFor("finops"));
  });
});

describe("saved links", () => {
  it("opens every old tab and sub-tab on its own page, for every role", () => {
    Object.entries(AREA_REGISTRY).forEach(([tab, a]) => ROLES.forEach((role) => {
      (a.subtabs.length ? a.subtabs.map((s) => s.key) : [null]).forEach((sub) => {
        const p = place(tab, sub, role)!;
        // A redesigned topic answers with the part that took its place (screens/registry.ts `replaces`).
        if (p.part.tab.startsWith("screen:")) { expect(SCREENS[p.topic.id]).toBeDefined(); return; }
        expect([p.part.tab, p.part.subtab]).toEqual([tab, sub]);
      });
    }));
  });

  it("opens an old tab without a sub-tab on the area's first one", () => {
    expect(place("cost")!.topic.id).toBe("cost-change");
    expect(place("access")!.topic.id).toBe("acc-roles");
  });

  it("keeps the older redirects", () => {
    Object.keys(OLD_TAB_REDIRECTS).forEach((t) => { const p = place(t)!; if (!SCREENS[p.topic.id]) expect(p.part.tab).toBe(OLD_TAB_REDIRECTS[t]); });
    expect(place("access", "admins")!.topic.id).toBe("audit-admins");
    expect(place("lineage", "usage")!.topic.id).toBe("obj-databases");
    expect(place("activity", "accesslog")!.topic.id).toBe("audit-who");
    expect(place("compute", "config")!.topic.id).toBe("compute-warehouses");
    expect(partKey(place("warehouses", "idle")!.part)).toBe("idle");
    expect(Object.keys(OLD_SUBTAB_REDIRECTS).length).toBeGreaterThan(0);
  });

  it("opens the pages that are not registry areas", () => {
    expect(["money", "tags", "profile", "guide", "findings", "states"].map((t) => place(t)!.topic.id))
      .toEqual(["today", "cost-who", "obj-find", "guide", "findings", "guide"]);
  });

  it("reads back the address the app writes", () => {
    TOPICS.forEach((t) => (SCREENS[t.id] ? partsOf(t, null) : t.parts).forEach((p) => {
      const at = place(t.id, partKey(p))!;
      expect([at.topic.id, partKey(at.part)]).toEqual([t.id, partKey(p)]);
    }));
  });

  it("drops an unknown tab and a sub-tab the area does not have", () => {
    expect(isKnownTab("nope")).toBe(false);
    expect(pageForLink("nope", null, "cto")).toBeNull();
    expect(pageForLink("cost", "nope", "cto")).toEqual({ tab: "cost", subtab: null });
  });

  it("opens a page outside the role's menu instead of sending the reader home", () => {
    expect(place("tasks", "cost", "cfo")!.area.id).toBe("pipelines");
  });
});

describe("a redesigned screen", () => {
  it("takes its topic's place, and every old link lands on the part that has it now", () => {
    const View = () => null, was = SCREENS["compute-slow"];
    SCREENS["compute-slow"] = { topic: "compute-slow", parts: [{ key: "main", label: "Overview", View }, { key: "rows", label: "All rows", View, roles: ["cto"] }], replaces: { "queries.efficiency": "rows" } };
    try {
      expect(partKey(place("queries", "efficiency", "cto")!.part)).toBe("rows");
      expect(partKey(place("compute-slow", null, "finops")!.part)).toBe("main");
      expect(partKey(place("compute-slow", "queries.efficiency", "cto")!.part)).toBe("rows");
      expect(partKey(place("compute-slow", "rows", "cto")!.part)).toBe("rows");
      expect(partsOf(TOPICS.find((t) => t.id === "compute-slow")!, "finops").map(partKey)).toEqual(["main"]);
    } finally { SCREENS["compute-slow"] = was; }
  });
});

describe("the mark and the fact of an area", () => {
  const f = (query_id: string, status_counts: any, affected?: any, outcome = "ok_rows") => ({ query_id, title: query_id, outcome, status_counts, affected }) as any;
  const id = AREA_REGISTRY.warehouses.subtabs.find((s) => s.key === "idle")!.ids;
  it("takes the worst check: critical first, then the larger share", () => {
    const warn = f(id[0], { WARN: 9 }, { flagged: 9, total: 10, noun: "warehouses" }), crit = f(id[1], { CRITICAL: 1 }, { flagged: 1, total: 10, noun: "warehouses" });
    expect(worstOf([warn, crit])).toBe(crit);
    expect(factOf(crit)).toMatch(/1 of 10 warehouses$/);
    expect(areaFacts("finops", [warn, crit], null).compute.mark).toBe("look");
    const open = f(AREA_REGISTRY.access.subtabs.find((s) => s.key === "users")!.ids[0], { CRITICAL: 1 });
    expect(areaFacts("governance", [open], null).access.mark).toBe("act");
    expect(areaFacts("finops", [warn], null).compute.mark).toBe("look");
  });
  it("never reads clean when nothing ran", () => {
    expect(areaFacts("finops", [f(id[0], null, null, "not_assessed")], null).compute).toEqual({ mark: null, fact: "– no check ran in this export" });
    expect(areaFacts("finops", [f(id[0], { OK: 3 })], null).compute.fact).toMatch(/^nothing flagged, 1 of \d+ checks ran$/);
  });
  it("counts the checks of the export, whatever their number", () => {
    const meta = { checks_ran: { ran: 400, total: 412, unit: "checks" } } as any;
    expect(areaFacts("cfo", [], meta).trust).toEqual({ mark: "look", fact: "12 of 412 checks did not run" });
  });
});
