// web/src/screens/contract_item.ts -- the contract as a dated item, for every screen that lists dates: a used-up balance is passed
// today; a balance that runs out before the end date is dated by its runway. Nothing else is a date.
import { fmtDayShort } from "../format";
import type { ContractT } from "./totals";
import type { DateItem } from "./today_data";

export function contractItemOf(ct: ContractT): DateItem | null {
  const base = { key: "contract", kind: "contract" as const, name: "contract", id: null, lost: false, check: "sf_cost_contract_balance_burn", row: ct.row };
  if (ct.state === "exhausted") {
    return { ...base, days: 0, passed: true, when: ct.endDate, detail: `the prepaid balance is used up; usage bills on demand${ct.endDate ? ` until the contract ends ${fmtDayShort(ct.endDate)}` : ""}` };
  }
  if (ct.state === "runs_out" && ct.runwayDays.value != null) {
    return { ...base, days: ct.runwayDays.value, passed: ct.runwayDays.value <= 0, when: ct.depletion,
      detail: `${ct.depletion ? `empty about ${fmtDayShort(ct.depletion)}` : "empty before its end date"}, ${ct.endDate ? `ends ${fmtDayShort(ct.endDate)}` : "end date not recorded"}` };
  }
  return null;
}
