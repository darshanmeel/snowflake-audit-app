import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
// tab_area first: it loads the registry cycle in the same order the app does
import "../tabs/tab_area";
import { changePairOf, daysOfWindow, pictureFor, waitColsOf } from "../components/check_picture";
import { planColumns } from "../components/columns";
import { CxBars, CxTable } from "../components/cx";
import { actionsOf, checkOrder, checksOfTopic, firstSentence, headlineParts, whyStatus, worstText } from "../components/finding_page";
import { placeOfCheck } from "../tabs/tab_checks";
import { ActionList, State, kindOfMoney, userKind } from "../components/kit";

const f = (query_id: string, status_counts: any, more: any = {}) => ({ query_id, title: query_id, outcome: "ok_rows", status_counts, row_count: 3, ...more }) as any;
const opts = { range: "1 - 30 Sep" };
const text = (x: any, o: any = opts) => { const h = headlineParts(x, "Idle time", o); return h.strong + h.rest; };
const cols = (...names: string[]) => names.map((name) => ({ name, kind: /usd/.test(name) ? "money" : null }));
const plan = (c: any[], rows: any[]) => planColumns(c, rows, 0, null, "x", null);

describe("the headline of a check", () => {
  it("has a variant for every outcome and never reads clean when nothing ran", () => {
    expect(text(f("a", null, { outcome: "not_assessed" }))).toBe("Idle time: did not run in this export");
    expect(text(f("a", null, { outcome: "error" }))).toBe("Idle time: could not be read");
    expect(text(f("a", null, { outcome: "ok_empty_window" }))).toBe("Idle time: no rows in 1 - 30 Sep");
    expect(text(f("a", null, { outcome: "ok_empty_filters" }))).toBe("Idle time: the filters hide every row");
    expect(text(f("a", { OK: 3 }, { affected: { flagged: 0, total: 3, noun: "warehouses" } }))).toBe("Idle time: none of 3 warehouses flagged");
    expect(text(f("a", null))).toBe("Idle time: 3 rows, not judged");
    expect(text(f("a", { WARN: 1 }, { affected: { flagged: 1, total: 3, noun: "warehouses" } }), { ...opts, worst: "W1" })).toBe("1 of 3 warehouses: Idle time; worst W1");
    expect(text(f("a", { WARN: 1 }, { affected: { flagged: 1, total: 1, noun: "warehouses", listed_only: true } }))).toBe("1 warehouses: Idle time");
  });
});

describe("why a row reads its status", () => {
  it("says only what the row's columns say", () => {
    expect(whyStatus({ status: "WARN", reasons: "no_owner; old" }, {}, "Share: 80%")).toContain("no owner");
    expect(whyStatus({ status: "WARN", status_raw: "CRITICAL" }, {}, null)).toMatch(/^judged critical, shown as warning/);
    expect(whyStatus({ status: "OK", status_raw: "CRITICAL", below_floor: true }, { floor: { min: 50, unit: "USD" } }, null)).toBe("Under $50: not flagged");
    expect(whyStatus({ status: "CRITICAL" }, {}, "Share: 80%")).toBe("Share: 80%");
    expect(whyStatus({ status: "CRITICAL" }, {}, null)).toBeNull();
  });
});

describe("the picture of a check", () => {
  it("comes from the columns for a check nobody drew", () => {
    const c = cols("warehouse_name", "est_previous_usd_list", "est_current_usd_list", "status");
    expect(changePairOf(c)).toEqual({ before: "est_previous_usd_list", now: "est_current_usd_list" });
    expect(pictureFor("a_check_from_next_year", c, plan(c, [{ warehouse_name: "W", est_previous_usd_list: 1, est_current_usd_list: 2, status: "OK" }]))).toBe("change");
    const d = cols("usage_date", "credits_used");
    expect(pictureFor("another_new_check", d, plan(d, [{ usage_date: "2026-09-01", credits_used: 4 }]))).toBe("days");
    expect(pictureFor("only_text", cols("note"), plan(cols("note"), [{ note: "x" }]))).toBeNull();
  });
  it("does not draw a wish the columns cannot carry", () => {
    expect(pictureFor("cost_by_hour_of_day", cols("note"), plan(cols("note"), [{ note: "x" }]))).toBeNull();
  });
  it("needs one unit for waits", () => {
    expect(waitColsOf(cols("warehouse_id", "waiting_at_capacity_ms_sum", "waiting_for_compute_s_sum"))).toBeNull();
    expect(waitColsOf(cols("warehouse_id", "waiting_at_capacity_ms_sum", "waiting_for_compute_ms_sum"))!.div).toBe(3_600_000);
  });
  it("keeps a day without a row apart from zero", () => {
    expect(daysOfWindow(new Map([["2026-09-01", 0], ["2026-09-03", 2]]), null, 30)).toEqual([{ day: "2026-09-01", value: 0 }, { day: "2026-09-02", value: null }, { day: "2026-09-03", value: 2 }]);
  });
});

describe("actions", () => {
  const data: any = { query_id: "a", rows: [], header: { actions: ["1) Do this first (free)", "2) Then that (spend)"] } };
  const flagged = f("a", { WARN: 1 }, { affected: { flagged: 2, total: 9, noun: "tables" }, money: { kind: "waste", usd: 120, column: "x" } });
  it("exist only when the check flags something, and print its money once", () => {
    expect(actionsOf(f("a", { OK: 1 }), data, null)).toEqual([]);
    expect(actionsOf(f("a", null, { outcome: "not_assessed" }), data, null)).toEqual([]);
    const list = actionsOf(flagged, data, "T1");
    expect(list.map((x) => x.amount)).toEqual(["$120", "same rows"]);
    expect(list[0].kind).toBe("cut");
    expect(list[0].why).toBe("2 of 9 tables flagged; for example T1");
  });
  it("never add a mixed-currency amount", () => {
    expect(actionsOf({ ...flagged, money: { kind: "waste", usd: 120, mixed_currency: true } }, data, null)[0].amount).toBe("2 tables");
  });
  it("cut a fix at a sentence, never at an abbreviation", () => {
    expect(firstSentence("ALTER WAREHOUSE ... SET AUTO_SUSPEND to 60")).toBe("ALTER WAREHOUSE ... SET AUTO_SUSPEND to 60");
    expect(firstSentence("Check the hours before changing anything, e.g. 2am peaks. Then stop.")).toBe("Check the hours before changing anything, e.g. 2am peaks");
  });
  it("say nothing fired, with the date of the data", () => {
    render(<ActionList actions={[]} rule="x" dataTo="2026-09-20" />);
    expect(screen.getByText("Nothing to do here")).toBeInTheDocument();
    expect(screen.getByText("No rule fired on the data to 2026-09-20.")).toBeInTheDocument();
  });
});

describe("order and place", () => {
  it("puts the worst first and a check without a page at All findings", () => {
    const list = [f("c", { OK: 1 }), f("b", { WARN: 1 }), f("a", { CRITICAL: 1 })];
    expect(checkOrder(list).map((x) => x.query_id)).toEqual(["a", "b", "c"]);
    expect(placeOfCheck(f("not_in_the_registry", null), "cto").topic.id).toBe("findings");
    expect(checksOfTopic([], "c", list).map((x) => x.query_id)).toEqual(["c"]);
  });
  it("names the worst object, not a bare number", () => {
    expect(worstText(f("a", { WARN: 1 }, { affected: { column: "table_fqn", columns: ["table_fqn"], worst: { name: "DB.S.T", id: null, usd: 5 } }, money: {} }))).toContain("DB.S.T");
    expect(worstText(f("a", { WARN: 1 }, { affected: { column: "hour", columns: ["weekday", "hour"], worst: { name: "2", id: "3" } } }))).toBeNull();
  });
});

describe("kit", () => {
  it("maps money to three words and leaves context alone", () => {
    expect(["saving_month", "waste", "spend", "context"].map(kindOfMoney)).toEqual(["save", "cut", "ask", null]);
  });
  it("does not guess who a user is", () => {
    expect([userKind("PERSON"), userKind("LEGACY_SERVICE"), userKind(null, "SVC_X"), userKind(null, "SYSTEM")]).toEqual(["person", "service", "kind not recorded", "Snowflake"]);
  });
  it("draws one table and one list of bars for every caller's shape", () => {
    render(<><CxTable aria="t" n={1} cols={[{ label: "A" }, { label: "B", num: true }]} rows={[{ key: "1", cells: ["x", "1"], status: "CRITICAL" }, { key: "2", cells: ["y", "2"] }]} />
      <CxBars ariaLabel="b" n={1} items={[{ key: "1", name: "one", value: 5, valueText: "5" }, { key: "2", name: "two", value: 1, valueText: "1" }]} />
      <CxTable aria="e" cols={[{ label: "A" }]} rows={[]} empty="Nothing here" /><State title="T">why</State></>);
    expect(screen.getByRole("table", { name: "t" })).toHaveTextContent("Critical: x");
    expect(screen.getAllByText("Show 1 more")).toHaveLength(2);
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
  });
});
