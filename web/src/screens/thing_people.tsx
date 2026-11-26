// web/src/screens/thing_people.tsx -- the story of one user and of one role: how they sign in, what they hold, what they used and what changed.
import { fmtDayShort, fmtInt } from "../format";
import { CxBars } from "../components/cx";
import { openProfile } from "../components/profile";
import { Fact, Gone, money } from "./cost_kit";
import { B, cash, n1, say, shortName, sumOf, usd } from "./topic_kit";
import { TIME_COLS, TimeSplit } from "./time_went";
import type { Col } from "./topic_kit";
import { isOn, kindOfUser, num } from "./today_data";
import { WhatItOpens, WhoHolds } from "./thing_reach";
import type { Thing, ThingCtx } from "./thing_page";
import type { Row } from "../types";

const WHY: Col = { k: "reasons", label: "To know", width: "minmax(200px, 2fr)" };
const U: Col = { k: "user_name", label: "User", link: "user" };
const T: Col = { k: "table_fqn", label: "Table", link: "table", width: "minmax(180px, 2fr)" };
const r0 = (c: ThingCtx, id: string): Row | null => (c.src[id] && c.src[id].rows && c.src[id].rows![0]) || null;
const sum = (c: ThingCtx, id: string, k: string) => sumOf(c.src[id].rows, (r) => num(r[k]));

export const user: Thing = {
  word: "User",
  match: (id) => [`user_name:${id}`, `principal:${id}`, `executed_by:${id}`],
  reads: ["sf_secx_user_auth_state", "sf_sec_users_without_mfa", "sf_sec_new_login_sources", "sf_use_user_activity", "sf_use_table_readers", "sf_gov_sensitive_data_access", "sf_sec_admin_role_holders", "sf_gov_file_downloads"],
  headline: (c) => {
    const a = r0(c, "sf_secx_user_auth_state"), m = r0(c, "sf_sec_users_without_mfa"), n = c.src.sf_sec_new_login_sources.rows || [], act = r0(c, "sf_use_user_activity"), kind = kindOfUser((a || act || m || {}).user_type, c.id), word = kind === "person" ? "Person " : kind === "service" ? "Service " : "User ";
    const adm = (c.src.sf_sec_admin_role_holders.rows || []).length > 0;
    if (a && isOn(a.mfa_bypass_active)) return say(word, B(c.id), " may skip MFA", a.mfa_bypass_until ? [{ t: " until " }, B(fmtDayShort(String(a.mfa_bypass_until).slice(0, 10)))] : [], ...(n.length ? [", and signs in from ", B(n1(n.length, "new address", "new addresses"))] : []), ".");
    if (m && (num(m.password_only_logins) ?? 0) > 0) return say(word, B(c.id), adm ? " has admin rights and signs in with " : " signs in with ", B("only a password"), `, ${n1(num(m.password_only_logins)!, "time")}.`);
    if (adm) return say(word, B(c.id), " holds ", B("admin rights"), ".");
    if (act) return num(act.queries) ? say(word, B(c.id), " ran ", B(n1(num(act.queries)!, "query", "queries")), ` on ${n1(num(act.active_days) ?? 0, "day")}.`) : say(word, B(c.id), " ran no query in this period.");
    return say(word, B(c.id), `: ${n1(c.named.length, "check")} name it.`);
  },
  facts: (c) => {
    const a = r0(c, "sf_secx_user_auth_state"), act = r0(c, "sf_use_user_activity"), reads = c.src.sf_gov_sensitive_data_access, open = (reads.rows || []).filter((r) => !!r.unmasked_columns);
    return <>
      <Fact k="How they sign in" v={a ? (isOn(a.has_mfa) ? "with a second step" : "no second step") : money(null, c.src.sf_secx_user_auth_state.why || "not recorded")} n={a && a.last_success_login ? `last ${fmtDayShort(String(a.last_success_login).slice(0, 10))}${a.admin_roles ? `; admin: ${a.admin_roles}` : ""}` : undefined} />
      <Fact k="What they ran" v={act ? n1(num(act.queries) ?? 0, "query", "queries") : money(null, c.src.sf_use_user_activity.why || "none recorded")} n={act ? `${n1(num(act.role_count) ?? 0, "role")}${usd(act, "est_attributed_usd_list") != null ? `; ${cash(usd(act, "est_attributed_usd_list")!)} of query spend` : ""}` : undefined} />
      <Fact k="Sensitive tables read in clear" v={reads.rows ? fmtInt(new Set(open.map((r) => r.table_fqn)).size) : money(null, reads.why)} n={(c.src.sf_gov_file_downloads.rows || []).length ? `${n1(c.src.sf_gov_file_downloads.rows!.length, "unload or download", "unloads and downloads")}` : undefined} />
    </>;
  },
  picture: (c) => {
    const s = c.src.sf_use_table_readers, m = new Map<string, { r: number; w: number }>();
    (s.rows || []).forEach((r) => { const k = String(r.table_fqn), g = m.get(k) || { r: 0, w: 0 }; g.r += num(r.read_queries) ?? 0; g.w += num(r.write_queries) ?? 0; m.set(k, g); });
    const l = [...m].sort((a, b) => b[1].r + b[1].w - a[1].r - a[1].w);
    if (!s.rows) return { title: "What they read and write", body: <Gone title="Not shown" why={s.why} /> };
    if (!l.length) return { title: "No read or write on the busiest tables is recorded", body: null };
    return { title: `${shortName(l[0][0])} is what they use most: ${n1(l[0][1].r + l[0][1].w, "query", "queries")}`, body: <CxBars ariaLabel="Tables used" layout="grid" labelWidth={260} n={8} noun="tables" items={l.map(([k, g]) => ({ key: k, label: shortName(k), title: k, value: g.r + g.w, valueText: fmtInt(g.r + g.w), share: `${fmtInt(g.r)} reads, ${fmtInt(g.w)} writes`, onClick: () => openProfile(c.p.goTo, "table", k) }))} foot="Of the busiest tables only." /> };
  },
  back: { tab: "acc-users", label: "Users & sign-ins" },
  tabs: [
    { key: "signals", label: "Signals", blocks: [
      { id: "sf_secx_user_auth_state", cols: [{ k: "has_mfa", label: "Has MFA" }, { k: "mfa_bypass_active", label: "Skips it now" }, { k: "mfa_bypass_until", label: "Until", kind: "day" }, { k: "is_locked", label: "Locked" }, { k: "expired_but_enabled", label: "Expired, still on" }, WHY] },
      { id: "sf_sec_users_without_mfa", cols: [{ k: "admin_roles", label: "Admin roles" }, { k: "password_only_logins", label: "Password-only sign-ins" }, { k: "distinct_ips", label: "Addresses" }, WHY] },
      { id: "sf_secx_key_and_password_age", cols: [{ k: "password_age_days", label: "Password age, days" }, { k: "password_logins", label: "Password sign-ins" }, { k: "key_logins", label: "Key sign-ins" }, WHY] },
      { id: "sf_secx_pat_hygiene", noun: ["token", "tokens"], cols: [{ k: "credential_name", label: "Token" }, { k: "lifetime_days", label: "Lives, days" }, { k: "last_used_on", label: "Last used", kind: "day" }, { k: "role_restricted", label: "Limited to a role" }, WHY] },
      { id: "sf_secx_key_pair_age", noun: ["key", "keys"], cols: [{ k: "key_status", label: "State" }, { k: "key_age_days", label: "Age, days" }, { k: "days_since_last_use", label: "Days not used" }, WHY] },
      { id: "sf_sec_stale_users", cols: [{ k: "days_since_login", label: "Days since sign-in" }, { k: "never_logged_in", label: "Never signed in" }, WHY] },
    ] },
    { key: "act", label: "Activity", top: (c) => <TimeSplit rows={c.src.sf_use_user_activity.rows || []} what="across all their queries" />, blocks: [
      { id: "sf_use_top_query_shapes", noun: ["pattern", "patterns"], sort: "total_elapsed_s", keep: (r) => r.row_level === "user", cols: [{ k: "shape_hash", label: "Query pattern", link: "query", width: "minmax(200px, 2fr)" }, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "runs", label: "Runs" }, { k: "total_elapsed_s", label: "Run time" }, ...TIME_COLS] },
      { id: "sf_use_table_readers", noun: ["table", "tables"], sort: "read_queries", n: 25, cols: [T, { k: "role_name", label: "With role", link: "role" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "active_days", label: "Days" }, { k: "last_at", label: "Last" }] },
      { id: "sf_gov_sensitive_data_access", noun: ["table", "tables"], sort: "queries", cols: [T, { k: "queries", label: "Reads" }, { k: "unmasked_columns", label: "Not masked" }, { k: "last_read", label: "Last" }] },
      { id: "sf_gov_file_downloads", noun: ["unload or download", "unloads and downloads"], sort: "outbound_gb", n: 20, cols: [{ k: "usage_date", label: "Day" }, { k: "kind", label: "How" }, { k: "outbound_gb", label: "Out" }, { k: "sensitive_tables", label: "Sensitive tables" }, { k: "stage_name", label: "Into" }] },
      { id: "sf_query_shape_names", noun: ["pattern", "patterns"], sort: "est_usd_list", cols: [{ k: "query_parameterized_hash", label: "Query pattern", link: "query", width: "minmax(220px, 2fr)" }, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "runs", label: "Runs" }, { k: "est_usd_list", label: "Spend" }] },
    ] },
    { key: "reach", label: "Allowed and used", top: (c) => <WhatItOpens kind="user" c={c} />, blocks: [
      { id: "sf_acc_roles_held_unused", noun: ["role", "roles"], cols: [{ k: "role_name", label: "Role", link: "role" }, { k: "is_admin_role", label: "Admin role" }, { k: "held_since", label: "Held since" }, { k: "role_queries", label: "Queries with it" }, { k: "last_used", label: "Last used" }, WHY] },
      { id: "sf_secx_direct_user_grants", cols: [{ k: "direct_roles", label: "Roles" }, { k: "direct_role_list", label: "Which", width: "minmax(200px, 2fr)" }, { k: "personal_privileges", label: "Own rights" }, { k: "personal_owned", label: "Owns" }, WHY] },
      { id: "sf_sec_admin_role_holders", noun: ["admin role", "admin roles"], cols: [{ k: "admin_role", label: "Admin role", link: "role" }, { k: "grant_path", label: "Through" }, { k: "default_role_is_admin", label: "Works as admin by default" }, WHY] },
      { id: "sf_govx_admin_role_daily_use", noun: ["role", "roles"], sort: "queries", cols: [{ k: "role_name", label: "Role", link: "role" }, { k: "work_kind", label: "Work" }, { k: "queries", label: "Queries" }, { k: "active_days", label: "Days" }, WHY] },
      { id: "sf_secx_secondary_roles_usage", cols: [{ k: "reachable_roles", label: "Roles in all" }, { k: "secondary_role_queries", label: "Queries with other roles on" }, { k: "sample_secondary_roles", label: "Which" }, WHY] },
      { id: "sf_acc_disabled_users_roles", cols: [{ k: "direct_roles", label: "Roles still held" }, { k: "role_list", label: "Which" }, WHY] },
    ] },
    { key: "addr", label: "Sign-ins", blocks: [
      { id: "sf_sec_new_login_sources", noun: ["address", "addresses"], sort: "logins", cols: [{ k: "client_ip", label: "New address" }, { k: "logins", label: "Sign-ins" }, { k: "first_seen", label: "First" }, { k: "new_client_types", label: "New tool" }, WHY] },
      { id: "sf_sec_failed_logins", noun: ["address", "addresses"], sort: "failed_logins", cols: [{ k: "client_ip", label: "Address" }, { k: "failed_logins", label: "Failed" }, { k: "successful_logins", label: "Worked" }, { k: "top_cause", label: "Why" }, { k: "last_failure", label: "Last" }] },
      { id: "sf_sec_network_policy_coverage", cols: [{ k: "effective_policy", label: "Address rule" }, { k: "allows_any_ip", label: "Any address" }, WHY] },
      { id: "sf_sec_privatelink_bypass", cols: [{ k: "ok_private", label: "On the private line" }, { k: "ok_public", label: "From the internet" }, WHY] },
      { id: "access_login_concentration", noun: ["address", "addresses"], sort: "event_count", cols: [{ k: "source_ip_address", label: "Address" }, { k: "event_count", label: "Events" }, { k: "non_success_count", label: "Failed" }, { k: "last_event_time", label: "Last" }] },
    ] },
    { key: "chg", label: "Changes", blocks: [
      { id: "sf_sec_security_config_changes", noun: ["change", "changes"], cols: [{ k: "change_kind", label: "Changed" }, { k: "statements", label: "Times" }, { k: "last_change", label: "Last", kind: "day" }, WHY] },
      { id: "sf_sec_privileged_grant_changes", noun: ["change", "changes"], sort: "change_time", cols: [{ k: "change_time", label: "When", kind: "text" }, { k: "change_type", label: "Change" }, { k: "privilege", label: "Right" }, { k: "object_name", label: "On" }, { k: "granted_by_role", label: "By role", link: "role" }, WHY] },
      { id: "sf_audit_object_ddl_timeline", noun: ["row", "rows"], sort: "usage_date", n: 25, cols: [{ k: "usage_date", label: "Day" }, { k: "role_name", label: "With role", link: "role" }, { k: "operation", label: "Did" }, { k: "object_domain", label: "To" }, { k: "objects", label: "Objects" }, { k: "sample_objects", label: "For example" }] },
    ] },
  ],
};

export const role: Thing = {
  word: "Role",
  match: (id) => [`role_name:${id}`, `grantee:${id}`, `owner_role:${id}`, `admin_role:${id}`],
  reads: ["sf_gov_role_hygiene", "sf_acc_grant_links", "sf_gov_unused_object_grants", "sf_use_table_readers", "access_broad_grants"],
  headline: (c) => {
    const h = r0(c, "sf_gov_role_hygiene"), used = new Set((c.src.sf_use_table_readers.rows || []).map((r) => r.user_name)).size, br = r0(c, "access_broad_grants"), users = h ? num(h.effective_users) : br ? num(br.users_holding_broad) : null;
    if (users != null) return say("Role ", B(c.id), ": ", B(n1(users, "user")), users === 1 ? " holds it" : " hold it", ...(c.src.sf_use_table_readers.rows ? [", ", B(fmtInt(used)), " used it on the busiest tables"] : []), ".");
    return say("Role ", B(c.id), used ? [{ t: ": used by " }, B(n1(used, "user"))] : `: ${n1(c.named.length, "check")} name it`, ".");
  },
  facts: (c) => {
    const h = r0(c, "sf_gov_role_hygiene"), links = c.src.sf_acc_grant_links.rows || [], objs = links.filter((r) => r.link_kind === "role_object").length, u = sum(c, "sf_gov_unused_object_grants", "unused_objects"), a = sum(c, "sf_gov_unused_object_grants", "objects");
    return <>
      <Fact k="Who holds it" v={h ? n1(num(h.effective_users) ?? 0, "user") : money(null, "not in the list of custom roles")} n={h ? `${fmtInt(num(h.direct_users) ?? 0)} directly, ${fmtInt(num(h.parent_roles) ?? 0)} roles hold it` : undefined} />
      <Fact k="What it opens" v={c.src.sf_acc_grant_links.rows ? n1(objs, "grant") : money(null, c.src.sf_acc_grant_links.why)} n={h ? `owner ${h.owner_role || "not recorded"}` : undefined} />
      <Fact k="Objects it may use, not used" v={u != null ? `${fmtInt(u)} of ${fmtInt(a ?? 0)}` : money(null, c.src.sf_gov_unused_object_grants.why || "not judged")} />
    </>;
  },
  picture: (c) => {
    const s = c.src.sf_use_table_readers, m = new Map<string, number>();
    (s.rows || []).forEach((r) => m.set(String(r.user_name), (m.get(String(r.user_name)) || 0) + (num(r.read_queries) ?? 0) + (num(r.write_queries) ?? 0)));
    const l = [...m].sort((a, b) => b[1] - a[1]);
    if (!s.rows) return { title: "Who used it", body: <Gone title="Not shown" why={s.why} /> };
    if (!l.length) return { title: "No use of it on the busiest tables is recorded", body: null };
    return { title: `${l[0][0]} used it most: ${n1(l[0][1], "query", "queries")}`, body: <CxBars ariaLabel="Users of the role" layout="grid" n={8} noun="users" items={l.map(([k, v]) => ({ key: k, label: k, value: v, valueText: fmtInt(v), onClick: () => openProfile(c.p.goTo, "user", k) }))} /> };
  },
  back: { tab: "acc-roles", label: "Roles & grants" },
  tabs: [
    { key: "hold", label: "Who holds it", top: (c) => <WhoHolds c={c} />, blocks: [{ id: "sf_sec_admin_role_holders", noun: ["holder", "holders"], cols: [U, { k: "grant_path", label: "Through" }, { k: "has_mfa", label: "Has MFA" }, { k: "last_success_login", label: "Last sign-in" }] }, { id: "sf_gov_role_hygiene", cols: [{ k: "effective_users", label: "Users" }, { k: "child_roles", label: "Holds roles" }, { k: "parent_roles", label: "Held by" }, { k: "under_sysadmin", label: "Under SYSADMIN" }, WHY] }] },
    { key: "rights", label: "What it opens", top: (c) => <WhatItOpens kind="role" c={c} />, blocks: [{ id: "access_broad_grants", noun: ["grant", "grants"], cols: [{ k: "securable", label: "Object", link: "object", width: "minmax(180px, 2fr)" }, { k: "privilege_type", label: "Right" }, { k: "users_holding_broad", label: "Users" }, { k: "active_users", label: "Used it" }] }, { id: "sf_gov_ownership_concentration", noun: ["kind", "kinds"], cols: [{ k: "object_type", label: "Owns" }, { k: "objects", label: "Objects" }, { k: "sample_objects", label: "For example" }, WHY] }, { id: "sf_secx_grant_option", noun: ["right", "rights"], cols: [{ k: "privilege", label: "May pass on" }, { k: "object_type", label: "On" }, { k: "grants", label: "Grants" }, WHY] }, { id: "sf_acc_readonly_roles_write", cols: [{ k: "write_objects", label: "May change" }, { k: "example_path", label: "How" }, WHY] }] },
    { key: "used", label: "What it used", blocks: [{ id: "sf_use_table_readers", noun: ["table and user", "tables and users"], sort: "read_queries", n: 30, cols: [T, U, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "last_at", label: "Last" }] }, { id: "sf_gov_unused_object_grants", noun: ["database", "databases"], cols: [{ k: "database_name", label: "Database", link: "database" }, { k: "objects", label: "May use" }, { k: "unused_objects", label: "Never used" }, { k: "sample_unused", label: "For example" }] }, { id: "sf_govx_admin_role_daily_use", noun: ["user", "users"], sort: "queries", cols: [U, { k: "work_kind", label: "Work" }, { k: "queries", label: "Queries" }, { k: "last_query", label: "Last", kind: "day" }] }] },
    { key: "sens", label: "Sensitive & files out", blocks: [{ id: "sf_gov_sensitive_data_access", noun: ["user and table", "users and tables"], sort: "queries", cols: [U, T, { k: "queries", label: "Reads" }, { k: "unmasked_columns", label: "Not masked" }] }, { id: "sf_gov_file_downloads", noun: ["unload or download", "unloads and downloads"], sort: "outbound_gb", n: 20, cols: [{ k: "usage_date", label: "Day" }, U, { k: "outbound_gb", label: "Out" }, { k: "sensitive_tables", label: "Sensitive tables" }] }] },
    { key: "chg", label: "Changes", blocks: [{ id: "sf_sec_privileged_grant_changes", noun: ["change", "changes"], sort: "change_time", cols: [{ k: "change_time", label: "When", kind: "text" }, { k: "change_type", label: "Change" }, { k: "privilege", label: "Right" }, { k: "object_name", label: "On" }, { k: "granted_by_role", label: "By role", link: "role" }] }, { id: "sf_audit_object_ddl_timeline", noun: ["row", "rows"], sort: "usage_date", n: 25, cols: [{ k: "usage_date", label: "Day" }, U, { k: "role_name", label: "With role", link: "role" }, { k: "operation", label: "Did" }, { k: "objects", label: "Objects" }, { k: "sample_objects", label: "For example" }] }] },
  ],
};
