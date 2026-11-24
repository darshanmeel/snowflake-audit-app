import { describe, expect, it } from "vitest";
import { fmtSchedule, fmtTimeShort, plainText, setDataYear } from "../format";
import { nounFor } from "../components/finding_page";

describe("text of a check as people read it", () => {
  it("has no ISO time, JSON, raw number or doubled name", () => {
    setDataYear("2026-09-20");
    expect(plainText("last 2026-09-12T23:59:00 in DB")).toBe("last Sep 12 23:59 in DB");
    expect(plainText("2644.0 USD across 2 app(s)")).toBe("$2,644 across 2 apps");
    expect(plainText("7539.0 files, up 854.0%")).toBe("7,539 files, up 854%");
    expect(plainText('{"tool": "t", "dashboard": "d"}')).toBe("tool: t · dashboard: d");
    expect(plainText('["A.B.C"]')).toBe("A.B.C");
    expect(plainText("INSERT on A_DB.S.A_DB.S.T4")).toBe("INSERT on A_DB.S.T4");
  });
  it("counts one as one, and leaves other figures alone", () => {
    expect(plainText("1 runs errored, 21 runs, 0.1 runs, 1 of 1 tables")).toBe("1 run errored, 21 runs, 0.1 runs, 1 of 1 table");
    expect(plainText("1.30.0 and 10.20.0.1")).toBe("1.30.0 and 10.20.0.1");
    expect([nounFor(1, "views"), nounFor(2, "views"), nounFor(1, "policies"), nounFor(1, "warehouses"), nounFor(1, "queries")]).toEqual(["view", "views", "policy", "warehouse", "query"]);
  });
  it("says a schedule in words and keeps a harder cron", () => {
    expect(["30 MINUTE", "1440 minute", "USING CRON 0 7 * * * UTC", "USING CRON 0 6 * * 1 UTC", "USING CRON 5 * * * * UTC", "USING CRON 0 6 1 * * UTC", "USING CRON 0 6 * * 1-5 UTC"].map(fmtSchedule))
      .toEqual(["every 30 min", "every 24 h", "daily at 07:00 UTC", "Mondays at 06:00 UTC", "every hour at :05", "day 1 of the month at 06:00 UTC", "cron 0 6 * * 1-5 UTC"]);
    expect(fmtTimeShort("2026-09-18 00:00:00")).toBe("Sep 18");
  });
});
