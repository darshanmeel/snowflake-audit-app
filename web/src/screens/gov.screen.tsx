// web/src/screens/gov.screen.tsx -- Governance: Sensitive data & policies, Reads & data leaving, Tags, Quality.
import { fmtInt } from "../format";
import { DrawerBus } from "../components/drawer";
import { missing } from "./headline";
import { B, cash, checksPart, gb, idsOf, n1, pct, say, shortName, sumOf, tab, usd } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { bars, countFact, flagged, mainPart } from "./main_part";
import { isOn, kindOfUser, num } from "./today_data";
import type { Screen } from "./registry";
import type { Row } from "../types";

const T: Col = { k: "table_fqn", label: "Table", link: "table", width: "minmax(180px, 2fr)" };
const U: Col = { k: "user_name", label: "Who", link: "user" };
const WHY: Col = { k: "reasons", label: "To know", width: "minmax(180px, 2fr)" };
const openTo = (id: string, col: string, val: unknown, label?: string) => () => DrawerBus.open({ id, col, val: String(val), label: label || String(val) } as any);
const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) || 0) + v);
const ranked = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
const who = (r: Row) => kindOfUser(r.user_type, r.user_name);

// ─────────── Sensitive data & policies
const OPEN = "sf_gov_sensitive_columns_unprotected", READ = "sf_gov_sensitive_data_access";
const S_TABLES: Block[] = [{ id: "sf_acc_sensitive_reach", noun: ["table", "tables"], sort: "readers", n: 40, cols: [T, { k: "sensitive_columns", label: "Sensitive columns" }, { k: "masked_columns", label: "Masked" }, { k: "has_row_policy", label: "Row rule" }, { k: "readers", label: "Can read it" }, { k: "people_readers", label: "People" }, { k: "people_writers", label: "Can change it" }, { k: "column_list", label: "Columns", width: "minmax(180px, 2fr)" }, WHY], title: (rows) => { const f = rows.filter((r) => (num(r.masked_columns) ?? 0) >= (num(r.sensitive_columns) ?? 0)); return `${fmtInt(f.length)} of ${n1(rows.length, "sensitive table")} are fully masked`; } }];
const S_OPEN: Block[] = [
  { id: OPEN, noun: ["column", "columns"], n: 40, keep: (r) => !isOn(r.is_masked), cols: [T, { k: "column_name", label: "Column" }, { k: "semantic_category", label: "What it holds" }, { k: "privacy_category", label: "Class" }, { k: "custom_tags", label: "Tags" }, { k: "row_access_policies", label: "Row rule" }], title: (rows, s) => `${fmtInt(rows.length)} of ${n1(s.rows!.length, "sensitive column")} are not masked` },
  { id: "sf_gov_classification_coverage", noun: ["column", "columns"], keep: (r) => !isOn(r.is_masked) || !isOn(r.is_tagged), cols: [T, { k: "column_name", label: "Column" }, { k: "rec_semantic_category", label: "Snowflake thinks" }, { k: "confidence", label: "How sure" }, { k: "is_tagged", label: "Tagged" }, { k: "is_masked", label: "Masked" }, { k: "last_classified_on", label: "Looked at" }, WHY] },
  { id: "sf_gov_sensitive_suggestions", noun: ["column", "columns"], cols: [{ k: "table_name", label: "Table", value: (r) => `${r.database_name}.${r.schema_name}.${r.table_name}`, render: (r) => `${r.database_name}.${r.schema_name}.${r.table_name}`, width: "minmax(180px, 2fr)" }, { k: "column_name", label: "Column" }, { k: "suggested_category", label: "May hold" }, { k: "privacy_category", label: "Class" }, { k: "confidence", label: "How sure" }] },
  { id: "sf_gov_classification_denominator", noun: ["database", "databases"], sort: "total_columns", cols: [{ k: "database_name", label: "Database", link: "database" }, { k: "tables_and_views", label: "Tables and views" }, { k: "total_columns", label: "Columns" }, { k: "tagged_columns", label: "Tagged" }, { k: "tagged_pct", label: "Share" }, { k: "masked_columns", label: "Masked" }, WHY] },
  { id: "sf_secx_sensitive_lineage_untagged", noun: ["copy", "copies"], keyCol: "target_table", cols: [{ k: "source_table", label: "From", link: "table" }, { k: "source_column", label: "Column" }, { k: "target_table", label: "Copied into", link: "table" }, { k: "target_column", label: "Column" }, { k: "source_masked", label: "Masked there" }, { k: "target_masked", label: "Masked here" }, { k: "queries", label: "Queries" }, WHY] },
];
const S_POL: Block[] = [
  { id: "sf_secx_policy_body_exemptions", noun: ["rule", "rules"], keyCol: "policy_fqn", cols: [{ k: "policy_fqn", label: "Mask or row rule", width: "minmax(180px, 2fr)" }, { k: "policy_kind", label: "Kind" }, { k: "attachments", label: "Used on" }, { k: "exempt_roles", label: "Lets through roles" }, { k: "exempt_users", label: "Users" }, { k: "exempts_admin", label: "Admins" }, { k: "exempts_public", label: "Everyone" }, WHY], title: (rows) => { const e = rows.filter((r) => isOn(r.exempts_public)); return e.length ? `${n1(e.length, "rule")} hide nothing: every user passes` : "No rule lets everyone through"; } },
  { id: "sf_gov_policy_hits", noun: ["row", "rows"], sort: "queries", keyCol: "policy_fqn", cols: [{ k: "policy_fqn", label: "Rule" }, { k: "policy_kind", label: "Kind" }, U, { k: "object_fqn", label: "On", link: "table" }, { k: "queries", label: "Queries" }, { k: "last_at", label: "Last" }] },
  { id: "sf_gov_privacy_policies_unattached", noun: ["rule", "rules"], keyCol: "policy_name", cols: [{ k: "policy_name", label: "Rule" }, { k: "policy_kind", label: "Kind" }, { k: "age_days", label: "Age, days" }, { k: "attachments", label: "Used on" }, WHY] },
  { id: "sf_secx_unused_policies", noun: ["rule", "rules"], keyCol: "policy_fqn", cols: [{ k: "policy_fqn", label: "Rule" }, { k: "policy_kind", label: "Kind" }, { k: "attachments", label: "Used on" }, { k: "queries_evaluated", label: "Queries met it" }, { k: "last_evaluated", label: "Last" }, WHY] },
  { id: "sf_gov_policy_separation_of_duties", noun: ["table", "tables"], cols: [T, { k: "policy_fqn", label: "Rule" }, { k: "policy_owner", label: "Rule owner", link: "role" }, { k: "table_owner", label: "Table owner", link: "role" }, { k: "same_owner", label: "The same" }, WHY] },
  { id: "access_column_masks_inventory", noun: ["mask", "masks"], keyCol: "mask_name", cols: [{ k: "mask_name", label: "Mask" }, { k: "table_catalog", label: "Database" }, { k: "table_name", label: "Table" }, { k: "column_name", label: "Column" }, { k: "attachment", label: "How" }, { k: "tag_name", label: "Tag" }] },
  { id: "access_row_filters_inventory", noun: ["row rule", "row rules"], keyCol: "filter_name", cols: [{ k: "filter_name", label: "Row rule" }, { k: "table_catalog", label: "Database" }, { k: "table_name", label: "Table" }, { k: "target_columns", label: "Columns" }] },
];
const S_IDS = idsOf(S_TABLES, S_OPEN, S_POL).concat(READ);
const sensitive: Screen = {
  topic: "gov-sensitive",
  parts: [mainPart("gov-sensitive", [OPEN, READ, "sf_secx_policy_body_exemptions", "sf_gov_shares_sensitive_columns"], S_IDS, (rd) => {
    const o = rd(OPEN), rr = rd(READ), pb = rd("sf_secx_policy_body_exemptions"), sh = rd("sf_gov_shares_sensitive_columns");
    const open = (o.rows || []).filter((r) => !isOn(r.is_masked)), real = (rr.rows || []).filter((r) => !!r.unmasked_columns), ppl = real.filter((r) => who(r) !== "system"), reads = sumOf(ppl, (r) => num(r.queries)), sys = sumOf(real.filter((r) => who(r) === "system"), (r) => num(r.queries));
    const byT = new Map<string, number>(), byU = new Map<string, Map<string, number>>();
    ppl.forEach((r) => { const t = String(r.table_fqn); add(byT, t, num(r.queries) ?? 0); if (!byU.has(t)) byU.set(t, new Map()); add(byU.get(t)!, String(r.user_name), num(r.queries) ?? 0); });
    const l = ranked(byT), pub = (pb.rows || []).filter((r) => isOn(r.exempts_public)), out = flagged(sh.rows).filter((r) => (num(r.unmasked_sensitive_columns) ?? 0) > 0), cols = new Map<string, string[]>(); open.forEach((r) => { const t = String(r.table_fqn); cols.set(t, [...(cols.get(t) || []), String(r.column_name)]); });
    return {
      h: !o.rows ? missing("Sensitive columns", o.why) : !o.rows.length ? say("No column is marked as sensitive in this export.") : say(B(`${fmtInt(open.length)} of ${fmtInt(o.rows.length)}`), ` sensitive columns are unmasked`, ...(reads ? [", their tables read ", B(`${fmtInt(reads)} times`)] : []), "."),
      facts: [{ k: "Users who read real values", v: countFact(rr, new Set(ppl.map((r) => r.user_name)).size), n: sys ? `SYSTEM ${fmtInt(sys)} more reads, apart` : undefined, tab: "gov-reads", part: "reads" }, { k: "Masks that hide nothing", v: countFact(pb, pub.length), n: pub[0] ? shortName(pub[0].policy_fqn) : undefined, part: "policies" }, { k: "Leave the account unmasked", v: countFact(sh, sumOf(out, (r) => num(r.unmasked_sensitive_columns)) ?? 0, sumOf(out, (r) => num(r.unmasked_sensitive_columns)) === 1 ? "column" : "columns"), n: out[0] ? `share ${out[0].share_name}` : undefined, tab: "org-shares" }],
      title: l[0] ? `Table ${shortName(l[0][0])} is read most: ${fmtInt(l[0][1])} of ${fmtInt(reads ?? 0)} reads of real values` : "No read of a real value is recorded", of: "Reads by people and services; SYSTEM apart", go: ["tables", "All tables"],
      picture: bars(l.slice(0, 8).map(([t, n]) => ({ key: t, label: shortName(t), title: t, value: n, valueText: n1(n, "read"), share: `${(cols.get(t) || []).slice(0, 3).join(", ")}${(cols.get(t) || []).length > 3 ? `, +${(cols.get(t) || []).length - 3}` : ""}; most by ${ranked(byU.get(t)!)[0][0]}`, onClick: openTo(READ, "table_fqn", t, shortName(t)) })), "Reads of real values", rr, 220),
    };
  }), tab("tables", "All tables", S_TABLES), tab("open", "What is unmasked", S_OPEN), tab("policies", "Policies", S_POL), checksPart("gov-sensitive", S_IDS)],
  replaces: { "pii.summary": "main", "pii.sensitive": "open", "pii.policies": "policies" },
};

// ─────────── Reads & data leaving
const FILES = "sf_gov_file_downloads", EGR = "sf_gov_data_egress";
const R_FILES: Block[] = [{ id: "sf_gov_stage_network_access", noun: ["user and stage", "users and stages"], sort: "gb_out", about: "Internal stages reached over the network (Business Critical, AWS): addresses are counted, never kept.", cols: [U, { k: "stage", label: "Stage", link: "object" }, { k: "events", label: "Accesses" }, { k: "failed_events", label: "Failed" }, { k: "gb_out", label: "Out" }, { k: "gb_in", label: "In" }, { k: "client_ips", label: "Addresses" }, { k: "last_error_code", label: "Last error" }, { k: "reasons", label: "Why" }] }, { id: FILES, noun: ["unload or download", "unloads and downloads"], sort: "outbound_gb", n: 30, cols: [{ k: "usage_date", label: "Day" }, U, { k: "user_type", label: "Kind" }, { k: "kind", label: "How" }, { k: "client", label: "Tool" }, { k: "outbound_gb", label: "Out" }, { k: "rows_unloaded", label: "Rows" }, { k: "sensitive_table_count", label: "Sensitive tables" }, { k: "sensitive_tables", label: "Which", width: "minmax(160px, 1.6fr)" }, { k: "stage_name", label: "Into" }], title: (rows) => { const s = rows.filter((r) => (num(r.sensitive_table_count) ?? 0) > 0), m = new Map<string, number>(); s.forEach((r) => add(m, String(r.user_name), num(r.outbound_gb) ?? 0)); const t = ranked(m)[0]; return t && t[1] > 0 ? `${t[0]} took the most from sensitive tables into files: ${gb(t[1])}` : "No sensitive table was taken into files"; } }];
const R_GONE: Block[] = [
  { id: EGR, noun: ["row", "rows"], sort: "gb_window", n: 30, keep: (r) => r.row_kind === "TRANSFER" || isOn(r.new_destination), title: (rows) => { const x = sumOf(rows, (r) => num(r.gb_window)); return x ? `${gb(x)} went to other regions or clouds; Snowflake records no user for a transfer` : null; }, cols: [{ k: "transfer_type", label: "Way" }, { k: "target_cloud", label: "To cloud" }, { k: "target_region", label: "Region" }, { k: "gb_window", label: "Out" }, { k: "gb_baseline", label: "Before" }, { k: "new_destination", label: "New place" }, { k: "last_seen", label: "Last" }, WHY] },
  { id: "sf_sec_data_movement_violations", noun: ["user", "users"], sort: "blocked_queries", cols: [U, { k: "movement_type", label: "Tried" }, { k: "blocked_queries", label: "Blocked" }, { k: "alert_only_queries", label: "Seen, not blocked" }, { k: "tables_touched", label: "Tables" }, { k: "policy_name", label: "Rule" }, { k: "last_seen", label: "Last" }, WHY] },
];
const R_READ: Block[] = [{ id: READ, noun: ["user and table", "users and tables"], sort: "queries", n: 40, cols: [U, { k: "role_name", label: "With role", link: "role" }, T, { k: "queries", label: "Reads" }, { k: "sensitive_columns_read", label: "Sensitive columns" }, { k: "unmasked_columns", label: "Not masked" }, { k: "privacy_categories", label: "Class" }, { k: "first_read", label: "First" }, { k: "last_read", label: "Last" }, WHY], title: (rows) => { const r = rows.filter((x) => !!x.unmasked_columns); return `${n1(new Set(r.filter((x) => who(x) !== "system").map((x) => x.user_name)).size, "user")} read real values of sensitive columns`; } }];
const R_AI: Block[] = [{ id: "sf_gov_ai_agent_data_access", noun: ["agent and table", "agents and tables"], sort: "queries", keyCol: "agent_name", cols: [{ k: "agent_name", label: "AI agent" }, { k: "agent_type", label: "Kind" }, T, { k: "queries", label: "Reads" }, { k: "users", label: "Users who ask" }, { k: "sensitive_columns", label: "Sensitive columns" }, { k: "unmasked_columns", label: "Not masked" }, { k: "last_read", label: "Last" }, WHY], title: (rows) => { const r = rows.filter((x) => !!x.unmasked_columns); return r.length ? `AI agents read unmasked columns of ${n1(new Set(r.map((x) => x.table_fqn)).size, "table")}` : "No AI agent reads an unmasked sensitive column"; } }];
const R_IDS = idsOf(R_FILES, R_GONE, R_READ, R_AI).concat("sf_acc_sensitive_reach", "sf_gov_stage_network_access");
const reads: Screen = {
  topic: "gov-reads",
  parts: [mainPart("gov-reads", [FILES, EGR, READ, "sf_gov_ai_agent_data_access"], R_IDS, (rd) => {
    const f = rd(FILES), e = rd(EGR), r = rd(READ), ai = rd("sf_gov_ai_agent_data_access"), s = (f.rows || []).filter((x) => (num(x.sensitive_table_count) ?? 0) > 0), m = new Map<string, number>(), kind = new Map<string, string>();
    s.forEach((x) => { add(m, String(x.user_name), num(x.outbound_gb) ?? 0); kind.set(String(x.user_name), who(x)); });
    const l = ranked(m).filter(([, v]) => v > 0), fresh = (e.rows || []).filter((x) => isOn(x.new_destination)), all = sumOf(f.rows, (x) => num(x.outbound_gb)), real = (r.rows || []).filter((x) => !!x.unmasked_columns && who(x) !== "system"), air = (ai.rows || []).filter((x) => !!x.unmasked_columns);
    return {
      h: !f.rows ? missing("Files taken out", f.why) : l.length ? say(kind.get(l[0][0]) === "person" ? "Person " : kind.get(l[0][0]) === "service" ? "Service " : "", B(l[0][0]), " copied ", B(gb(l[0][1])), " of sensitive tables into files.") : say("No sensitive table was copied into files."),
      facts: [{ k: "All data copied into files", v: f.rows ? gb(all ?? 0) : countFact(f, null), n: f.rows ? `${fmtInt(new Set(f.rows.map((x) => x.user_name)).size)} users` : undefined, part: "files" }, { k: "Users who read real values", v: countFact(r, new Set(real.map((x) => x.user_name)).size), n: "of unmasked sensitive columns", part: "reads" }, { k: "Sent to a new place", v: countFact(e, fresh.length), n: ai.rows ? `${n1(air.length, "AI agent read", "AI agent reads")} of open columns, apart` : undefined, part: "gone" }],
      title: l.length ? `${n1(l.length, "user")} took sensitive tables into files` : "Files taken out", go: ["files", "Every unload and download"],
      picture: bars(l.slice(0, 8).map(([k, v]) => ({ key: k, label: k, value: v, valueText: gb(v), share: `${kind.get(k) === "unknown" ? "kind not recorded" : kind.get(k)}; ${n1(new Set(s.filter((x) => x.user_name === k).map((x) => x.usage_date)).size, "day")}`, onClick: openTo(FILES, "user_name", k) })), "Sensitive data copied into files", f),
    };
  }), tab("files", "Files taken out", R_FILES), tab("gone", "Sent to other regions", R_GONE), tab("reads", "Who read real values", R_READ), tab("agents", "AI agents", R_AI), checksPart("gov-reads", R_IDS)],
  replaces: { "pii.reads": "main" },
};

// ─────────── Tags
const TAG = "sf_gov_tag_hygiene", TOBJ = "sf_gov_tag_objects";
const G_TEAM: Block[] = [{ id: TAG, noun: ["tag", "tags"], keyCol: "tag_name", keep: (r) => (num(r.value_variants) ?? 0) > 0 || (num(r.lookalike_tags) ?? 0) > 0, cols: [{ k: "tag_name", label: "Tag" }, { k: "tag_database", label: "In database" }, { k: "lookalike_tags", label: "Look-alike tags" }, { k: "value_variants", label: "Values spelled several ways" }, { k: "distinct_values", label: "Values" }, { k: "tag_references", label: "Used on" }, WHY], title: (rows) => `${n1(rows.length, "tag")} have a look-alike or values spelled in several ways` }];
const G_KIND: Block[] = [{ id: "access_tags_inventory", noun: ["row", "rows"], sort: "tagged_object_count", n: 40, keyCol: "tag_name", cols: [{ k: "object_scope", label: "Kind of object" }, { k: "tag_name", label: "Tag" }, { k: "tag_value", label: "Value" }, { k: "tagged_object_count", label: "Objects" }] }];
const G_TAGS: Block[] = [{ id: TAG, noun: ["tag", "tags"], sort: "tag_references", n: 40, keyCol: "tag_name", cols: [{ k: "tag_name", label: "Tag" }, { k: "tag_schema", label: "Schema" }, { k: "tag_owner", label: "Owner", link: "role" }, { k: "tag_references", label: "Used on" }, { k: "distinct_values", label: "Values" }, { k: "has_allowed_values", label: "Values are limited" }, WHY], title: (rows) => { const f = rows.filter((r) => !isOn(r.has_allowed_values)); return `${fmtInt(f.length)} of ${n1(rows.length, "tag")} take any value`; } }];
const G_ROWS: Block[] = [{ id: TOBJ, noun: ["object", "objects"], n: 40, keyCol: "tag_fqn", cols: [{ k: "tag_fqn", label: "Tag" }, { k: "tag_value", label: "Value" }, { k: "level", label: "On" }, { k: "database_name", label: "Database", link: "database" }, { k: "schema_name", label: "Schema" }, { k: "table_name", label: "Table" }, { k: "columns", label: "Columns" }, { k: "apply_method", label: "How" }] }];
const G_IDS = idsOf(G_TEAM, G_KIND, G_TAGS, G_ROWS).concat("sf_chg_tag_coverage");
const tags: Screen = {
  topic: "gov-tags",
  parts: [mainPart("gov-tags", [TAG], G_IDS, (rd) => {
    const s = rd(TAG), rows = s.rows || [], look = rows.filter((r) => (num(r.lookalike_tags) ?? 0) > 0), vary = rows.filter((r) => (num(r.value_variants) ?? 0) > 0), free = rows.filter((r) => !isOn(r.has_allowed_values)), none = rows.filter((r) => !(num(r.tag_references) ?? 0)), top = [...rows].sort((a, b) => (num(b.tag_references) ?? 0) - (num(a.tag_references) ?? 0));
    return {
      h: !s.rows ? missing("Tags", s.why) : !rows.length ? say("No tag is defined in this account.") : look.length ? say(B(`${fmtInt(look.length)} of ${fmtInt(rows.length)}`), " tags have a look-alike that means the same", ...(vary.length ? ["; ", B(fmtInt(vary.length)), " spell one value in several ways"] : []), ".") : say(B(n1(rows.length, "tag")), ", none with a look-alike."),
      facts: [{ k: "Tags that take any value", v: countFact(s, free.length), n: s.rows ? `of ${fmtInt(rows.length)}` : undefined, part: "tags" }, { k: "Values spelled several ways", v: countFact(s, vary.length, "tags"), part: "team" }, { k: "Tags used on nothing", v: countFact(s, none.length), part: "tags" }],
      title: top[0] ? `Tag ${top[0].tag_name} is used most: on ${fmtInt(num(top[0].tag_references) ?? 0)} objects` : "Tags by use", of: "A tag with look-alikes is striped", go: ["tags", "All tags"],
      picture: bars(top.filter((r) => (num(r.tag_references) ?? 0) > 0).slice(0, 8).map((r, i) => ({ key: `${r.tag_name}${i}`, label: `${r.tag_name}${rows.filter((x) => x.tag_name === r.tag_name).length > 1 ? ` (${r.tag_database})` : ""}`, value: num(r.tag_references) ?? 0, valueText: fmtInt(num(r.tag_references) ?? 0), share: num(r.lookalike_tags) ? `looks like ${n1(num(r.lookalike_tags)!, "other tag")}` : `${fmtInt(num(r.distinct_values) ?? 0)} values`, tone: num(r.lookalike_tags) ? "hatch" as const : "c1" as const, onClick: openTo(TAG, "tag_name", r.tag_name) })), "Tags by use", s),
    };
  }), tab("team", "Team spellings", G_TEAM), tab("kinds", "By object kind", G_KIND), tab("tags", "All tags", G_TAGS), tab("rows", "All rows", G_ROWS), checksPart("gov-tags", G_IDS)],
  replaces: { "pii.tags": "main" },
};

// ─────────── Quality
const DMF = "sf_gov_dmf_expectation_failures", COV = "sf_gov_dmf_coverage", STAT = "sf_gov_dmf_static_table_schedules";
const Q_RULES: Block[] = [{ id: DMF, noun: ["rule", "rules"], sort: "failing_days", n: 40, cols: [T, { k: "metric_name", label: "Checks" }, { k: "expectation_name", label: "Rule" }, { k: "latest_state", label: "Now" }, { k: "failing_days", label: "Failing days" }, { k: "violations", label: "Failed" }, { k: "evaluations", label: "Ran" }, { k: "eval_errors", label: "Errors" }, { k: "last_run", label: "Last run" }, { k: "last_pass", label: "Last good" }, WHY], title: (rows) => { const f = rows.filter((r) => r.latest_state === "failing"); return `${fmtInt(f.length)} of ${n1(rows.length, "rule")} fail now`; } }];
const Q_WATCH: Block[] = [{ id: COV, noun: ["database", "databases"], sort: "base_tables", n: 40, cols: [{ k: "database_name", label: "Database", link: "database" }, { k: "base_tables", label: "Tables" }, { k: "covered_tables", label: "Have a rule" }, { k: "coverage_pct", label: "Share" }, { k: "active_tables", label: "Rule ran" }, { k: "sensitive_tables", label: "Sensitive tables" }, { k: "sensitive_uncovered", label: "Of them without a rule" }, WHY], title: (rows) => { const a = sumOf(rows, (r) => num(r.base_tables)), c = sumOf(rows, (r) => num(r.covered_tables)); return a ? `${pct((100 * (c ?? 0)) / a)} of ${fmtInt(a)} tables have a quality rule` : null; } }];
const Q_COST: Block[] = [{ id: STAT, noun: ["table", "tables"], sort: "est_wasted_usd_list", cols: [T, { k: "dmfs", label: "Rules" }, { k: "shortest_interval_min", label: "Checked every", kind: "min" }, { k: "rows_changed", label: "Rows changed" }, { k: "unchanged", label: "Nothing changed" }, { k: "dmf_usd", label: "Spend" }, { k: "est_wasted_usd_list", label: "Checked for nothing" }, WHY], title: (rows) => { const m = sumOf(flagged(rows), (r) => usd(r, "est_wasted_usd_list")); return m ? `${cash(m)} of checks on tables where nothing changed` : null; } }];
const Q_IDS = idsOf(Q_RULES, Q_WATCH, Q_COST);
const quality: Screen = {
  topic: "gov-quality",
  parts: [mainPart("gov-quality", [DMF, COV, STAT, "sf_use_table_activity"], Q_IDS, (rd) => {
    const s = rd(DMF), c = rd(COV), st = rd(STAT), act = new Map((rd("sf_use_table_activity").rows || []).map((r) => [String(r.table_fqn), num(r.readers)]));
    const bad = [...(s.rows || [])].filter((r) => r.latest_state === "failing" || r.latest_state === "error").sort((a, b) => (num(b.failing_days) ?? 0) - (num(a.failing_days) ?? 0)), w = bad[0], a = sumOf(c.rows, (r) => num(r.base_tables)), cv = sumOf(c.rows, (r) => num(r.covered_tables)), su = sumOf(c.rows, (r) => num(r.sensitive_uncovered)), m = sumOf(st.rows ? flagged(st.rows) : null, (r) => usd(r, "est_wasted_usd_list")), readers = w ? act.get(String(w.table_fqn)) : null;
    return {
      h: !s.rows ? missing("Quality rules", s.why) : w ? say("Table ", B(shortName(w.table_fqn)), w.latest_state === "error" ? "'s check cannot run" : " fails its check", ` (${String(w.metric_name || w.expectation_name).toLowerCase().replace(/_/g, " ")})`, ...(num(w.failing_days) ? [" for ", B(n1(num(w.failing_days)!, "day"))] : []), ...(readers ? ["; ", B(fmtInt(readers)), " read it"] : []), ".") : say(s.rows.length ? "No quality rule fails now." : "No quality rule is set."),
      facts: [{ k: "Rules that fail or cannot run", v: countFact(s, bad.length), n: s.rows ? `of ${fmtInt(s.rows.length)}` : undefined, part: "rules" }, { k: "Tables with a quality rule", v: a ? pct((100 * (cv ?? 0)) / a) : countFact(c, null), n: a ? `${fmtInt(cv ?? 0)} of ${fmtInt(a)}; ${fmtInt(su ?? 0)} sensitive ones without` : undefined, part: "watch" }, { k: "Checked for nothing", v: st.rows ? cash(m ?? 0) : countFact(st, null), n: "on tables where nothing changed", part: "cost" }],
      title: bad.length ? `${n1(bad.length, "rule")} fail or cannot run, the longest first` : "Quality rules", go: ["rules", "All rules"],
      picture: bars(bad.slice(0, 8).map((r, i) => ({ key: `${r.table_fqn}${i}`, label: `${shortName(r.table_fqn)}, ${String(r.metric_name || "").toLowerCase().replace(/_/g, " ")}`, value: num(r.failing_days) ?? 0, valueText: n1(num(r.failing_days) ?? 0, "failing day"), share: r.latest_state === "error" ? "cannot run" : act.get(String(r.table_fqn)) ? `${fmtInt(act.get(String(r.table_fqn))!)} readers` : undefined, onClick: openTo(DMF, "table_fqn", r.table_fqn, shortName(r.table_fqn)) })), "Failing rules", s, 340),
    };
  }), tab("rules", "All rules", Q_RULES), tab("watch", "Which tables are watched", Q_WATCH), tab("cost", "What rules cost", Q_COST), checksPart("gov-quality", Q_IDS)],
  replaces: { "pii.quality": "main" },
};

export const screens: Screen[] = [sensitive, reads, tags, quality];
