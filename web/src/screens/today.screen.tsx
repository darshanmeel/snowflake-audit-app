// web/src/screens/today.screen.tsx -- Today > Now. Five roles, each its own main tab and sub-tabs (kit.md "Roles"). The main
// tab reads the role; a sub-tab lists only for the roles that use it, and a link opens any of them.
import { ChecksPart } from "./cost_kit";
import { TodayMain } from "./today_main";
import { Areas, Broken, Changes, Contract, Failover, Money, Risk, Sensitive, Time, Who } from "./today_tabs";
import type { Screen } from "./registry";

const CHECKS = ["sf_stream_stale", "sf_cost_resource_monitor_projection", "sf_cost_resource_monitor_coverage", "sf_cost_contract_balance_burn", "sf_secx_user_auth_state", "sf_sec_users_without_mfa",
  "sf_task_failures", "sf_load_copy_errors", "sf_task_silent_failures", "sf_repl_group_health", "query_warehouse_pressure", "sf_query_blocked_lock_waits", "sf_gov_sensitive_data_access", "sf_sec_privileged_grant_changes",
  "cost_dollarized_by_service_day", "cost_period_over_period"];
const DE = "data_engineer", FO = "finops", GV = "governance", CT = "cto", CF = "cfo";

export const screen: Screen = {
  topic: "today",
  parts: [
    { key: "main", label: "Overview", View: TodayMain },
        { key: "money", label: "Money", View: Money, roles: [DE, FO, CT, CF] },
    { key: "time", label: "Time", View: Time, roles: [DE] },
    { key: "broken", label: "Broken", View: Broken, roles: [DE, GV, CT] },
    { key: "risk", label: "Risk", View: Risk, roles: [DE, GV] },
    { key: "sens", label: "Sensitive data", View: Sensitive, roles: [GV] },
    { key: "chg", label: "Changes", View: Changes, roles: [GV] },
    { key: "contract", label: "Contract", View: Contract, roles: [FO, CT, CF] },
    { key: "who", label: "Who pays", View: Who, roles: [FO, CF] },
    { key: "failover", label: "Failover", View: Failover, roles: [CT] },
    { key: "areas", label: "All areas", View: Areas, roles: [CT] },
    { key: "checks", label: "Checks", View: (p) => <ChecksPart ids={CHECKS} p={p} />, roles: [DE, FO, GV] },
  ],
  replaces: { overview: "main", money: "main" },
};
