// web/src/screens/thing_object.tsx -- the story of one table or other object (by its full name) and of one database: what it is, who uses it, what
// it connects to, who may read it, what it costs and what is wrong with it.
import React from "react";
import { fmtDayShort, fmtInt } from "../format";
import { Linked, Spark, SparkDates, StackDays } from "../components/pics";
import { Fact, Gone, money } from "./cost_kit";
import { datesOf, windowDayList } from "./totals";
import { Section, B, cash, gb, n1, say, secs, shortName, sumOf, usd } from "./topic_kit";
import { TIME_COLS, TimeSplit } from "./time_went";
import { SIZE_PARTS, partGb } from "./table_size";
import { LineageOf } from "./lin_look";
import { openProfile } from "../components/profile";
import { RHYTHM, WeekStrip, cadenceText, signalText } from "./pipe_rhythm";
import type { Block, Col } from "./topic_kit";
import { isOn, num } from "./today_data";
import type { Thing, ThingCtx } from "./thing_page";
import type { Row } from "../types";

const U: Col = { k: "user_name", label: "Who", link: "user" };
const T: Col = { k: "table_fqn", label: "Table", link: "table", width: "minmax(180px, 2fr)" };
const Q: Col = { k: "query_parameterized_hash", label: "Query pattern", link: "query", width: "minmax(220px, 2fr)" };
const r0 = (c: ThingCtx, id: string): Row | null => (c.src[id] && c.src[id].rows && c.src[id].rows![0]) || null;

const USE: Block[] = [
  { id: RHYTHM, keep: (r) => r.row_level === "table", title: (rows) => (rows[0] ? `Changed ${cadenceText(rows[0])}; this week ${signalText(rows[0])}` : null),
    pic: (_rows, s) => { const sl = (s.rows || []).filter((r) => r.row_level === "slot"); return sl.length ? <WeekStrip slots={sl} /> : null; },
    cols: [{ k: "cadence", label: "Rhythm" }, { k: "usual_hours", label: "Usual hours a week" }, { k: "missed_hours", label: "Missed" }, { k: "late_hours", label: "Late" }, { k: "silent_h", label: "Quiet now, h" }, { k: "max_gap_h", label: "Longest quiet before, h" }, { k: "last_change_at", label: "Last change" }, { k: "signal", label: "Signal" }] },
  { id: "sf_use_table_readers", title: () => "Who reads it", noun: ["user", "users"], sort: "read_queries", n: 25, cols: [U, { k: "user_type", label: "Kind" }, { k: "role_name", label: "With role", link: "role" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "active_days", label: "Days" }, { k: "last_at", label: "Last" }] },
  { id: "sf_use_table_columns", title: () => "Which of its columns are used", noun: ["column", "columns"], sort: "queries", cols: [{ k: "column_name", label: "Column" }, { k: "access_type", label: "Used in" }, { k: "queries", label: "Queries" }, { k: "prune_pct", label: "Partitions skipped" }, { k: "exec_s", label: "Run time" }, { k: "last_used", label: "Last" }] },
  { id: "sf_use_table_procedures", title: () => "Procedures that use it", noun: ["procedure", "procedures"], sort: "calls", cols: [{ k: "procedure_name", label: "Procedure", link: "object" }, { k: "reads", label: "Reads" }, { k: "writes", label: "Writes" }, { k: "calls", label: "Calls" }, { k: "last_at", label: "Last" }] },
  { id: "sf_use_access_log", title: () => "Its reads and writes, from the access log", noun: ["access", "accesses"], cols: ["access_date", "usage_date", "access_kind", U, "role_name", "warehouse_name", "client", "queries", "last_at"] },
];
const LINEAGE: Block[] = [
  { id: "sf_lin_table_flows", title: () => "What feeds it and what it feeds", cols: [{ k: "feeds_tables", label: "Feeds" }, { k: "fed_by_tables", label: "Fed by" }, { k: "sample_sources", label: "From, for example" }, { k: "sample_targets", label: "Into, for example" }, { k: "last_written", label: "Last filled" }, { k: "reasons", label: "To know" }] },
  { id: "sf_lin_copied_links", title: () => "Copied from and into it", noun: ["link", "links"], sort: "queries", n: 25, cols: [{ k: "source_fqn", label: "From", link: "table" }, { k: "target_fqn", label: "Into", link: "table" }, { k: "queries", label: "Queries" }, { k: "last_written", label: "Last filled" }] },
  { id: "sf_lin_declared_links", title: () => "Its declared links", noun: ["link", "links"], n: 25, cols: [{ k: "source_fqn", label: "From", link: "table" }, { k: "target_fqn", label: "Into", link: "table" }, { k: "target_kind", label: "Kind" }] },
  { id: "sf_lin_blast_radius", title: () => "What depends on it", cols: [{ k: "direct_dependents", label: "Built right on it" }, { k: "total_dependents", label: "In all" }, { k: "max_depth", label: "Steps down" }, { k: "dependent_kinds", label: "Kinds" }] },
  { id: "sf_use_related_tables", title: () => "Tables read in the same queries as it, and how often", about: "The other tables in the queries that read this one.", noun: ["table", "tables"], sort: "shared_queries", cols: [{ k: "related_fqn", label: "Read together with", link: "table" }, { k: "shared_queries", label: "Queries" }, { k: "users", label: "Users" }] },
];
const ACCESS: Block[] = [
  { id: "sf_acc_object_grant_log", title: () => "Grants on it, over time", noun: ["change", "changes"], sort: "changed_at", n: 25, cols: [{ k: "changed_at", label: "Day" }, { k: "change_kind", label: "Change" }, { k: "privilege", label: "Right" }, { k: "role_name", label: "Role", link: "role" }, { k: "granted_by_role", label: "By role", link: "role" }, { k: "grant_option", label: "May pass on" }] },
  { id: "sf_share_table_consumers", title: () => "Accounts it is shared with", noun: ["share", "shares"], cols: [{ k: "share_name", label: "Goes out in share" }, { k: "consumer_count", label: "Accounts" }, { k: "consumer_accounts", label: "Which" }, { k: "shared_since", label: "Since" }, { k: "last_listing_access", label: "Last read, listing", kind: "day" }] },
  { id: "sf_acc_address_by_object", title: () => "Where it is read from", noun: ["user and address", "users and addresses"], sort: "queries", n: 20, cols: [U, { k: "address_hash", label: "Address (hashed)", kind: "text" }, { k: "addresses_of_user", label: "Addresses of that user" }, { k: "queries", label: "Queries" }, { k: "first_at", label: "First" }, { k: "last_at", label: "Last" }] },
  { id: "sf_acc_sensitive_reach", title: () => "Who can reach its sensitive data", cols: [{ k: "readers", label: "Can read it" }, { k: "people_readers", label: "People" }, { k: "dormant_readers", label: "Of them not seen" }, { k: "people_writers", label: "Can write it" }, { k: "sensitive_columns", label: "Sensitive columns" }, { k: "masked_columns", label: "Masked" }, { k: "has_row_policy", label: "Row rule" }, { k: "reasons", label: "To know" }] },
  { id: "sf_gov_sensitive_columns_unprotected", title: () => "Its sensitive columns without masking", noun: ["column", "columns"], cols: [{ k: "column_name", label: "Column" }, { k: "semantic_category", label: "What it holds" }, { k: "privacy_category", label: "Class" }, { k: "is_masked", label: "Masked" }, { k: "masking_policies", label: "Mask" }, { k: "row_access_policies", label: "Row rule" }] },
  { id: "sf_gov_sensitive_data_access", title: () => "Who read its sensitive columns", noun: ["user", "users"], sort: "queries", cols: [U, { k: "role_name", label: "With role", link: "role" }, { k: "queries", label: "Reads" }, { k: "sensitive_columns_read", label: "Sensitive columns" }, { k: "unmasked_columns", label: "Not masked" }, { k: "first_read", label: "First" }, { k: "last_read", label: "Last" }] },
  { id: "sf_gov_public_role_grants", title: () => "What PUBLIC may do on it", noun: ["grant", "grants"], cols: [{ k: "privilege", label: "Right" }, { k: "object_type", label: "On" }, { k: "granted_by_role", label: "By role", link: "role" }, { k: "granted_on_time", label: "Since", kind: "day" }] },
  { id: "sf_gov_policy_separation_of_duties", title: () => "Who owns the policies on it", noun: ["rule", "rules"], cols: [{ k: "policy_kind", label: "Rule" }, { k: "policy_fqn", label: "Name" }, { k: "policy_owner", label: "Owner", link: "role" }, { k: "table_owner", label: "Table owner", link: "role" }, { k: "same_owner", label: "Same owner" }, { k: "reasons", label: "To know" }] },
];
const COST: Block[] = [
  { id: "sf_use_table_cost_daily", noun: ["day", "days"], sort: "usage_date", title: () => "Cost and speed, a day", cols: [{ k: "usage_date", label: "Day" }, { k: "est_read_usd_list", label: "Reading" }, { k: "est_write_usd_list", label: "Writing" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "read_p50_s", label: "Usual read" }, { k: "read_p90_s", label: "Slow read (p90)" }, { k: "write_p50_s", label: "Usual write" }, { k: "write_p90_s", label: "Slow write (p90)" }] },
  { id: "sf_dt_daily", noun: ["day", "days"], sort: "usage_date", title: () => "Refreshes, a day", cols: [{ k: "usage_date", label: "Day" }, { k: "refreshes", label: "Refreshes" }, { k: "data_refreshes", label: "That moved rows" }, { k: "failed_refreshes", label: "Failed" }, { k: "run_p50_s", label: "Usual run" }, { k: "run_max_s", label: "Longest run" }, { k: "rows_changed", label: "Rows changed" }, { k: "est_dt_usd_list", label: "Spend" }] },
  { id: "sf_dt_refresh_profile", title: () => "Refreshes in this period", cols: [{ k: "target_lag_seconds", label: "May be late by" }, { k: "refresh_every_s", label: "Refreshed every" }, { k: "no_data_pct", label: "Found nothing new" }, { k: "run_p50_s", label: "Usual run" }, { k: "runs_5m", label: "5 min +" }, { k: "runs_15m", label: "15 min +" }, { k: "runs_30m", label: "30 min +" }, { k: "runs_60m", label: "1 hour +" }, { k: "rows_changed_per_run", label: "Rows a run" }] },
  { id: "sf_storage_table_rows_monthly", noun: ["month", "months"], sort: "month_start", title: () => "Rows a month", cols: [{ k: "month_start", label: "Month", kind: "day" }, { k: "rows_added", label: "Added" }, { k: "rows_removed", label: "Removed" }, { k: "rows_updated", label: "Changed" }, { k: "net_rows", label: "Net" }, { k: "is_partial_month", label: "Partial" }] },
  { id: "sf_storage_table_compute_cost", title: () => "What it costs: reading, writing and storage", cols: [{ k: "est_compute_usd_list", label: "Query cost" }, { k: "est_read_usd_list", label: "Reading" }, { k: "est_write_usd_list", label: "Writing" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "est_storage_usd_month", label: "Storage a month" }] },
  { id: "sf_use_top_query_shapes", title: () => "Query patterns that read or write it", about: "Each pattern reads or writes this table; its name shows the tables it reads, which can include others.", noun: ["pattern", "patterns"], sort: "total_elapsed_s", cols: [{ k: "shape_hash", label: "Query pattern", link: "query", width: "minmax(220px, 2fr)" }, { k: "runs", label: "Runs" }, { k: "total_elapsed_s", label: "Run time" }, { k: "avg_elapsed_s", label: "Each" }, { k: "scan_pct", label: "Scanned" }, { k: "gb_scanned", label: "Read" }, ...TIME_COLS] },
  { id: "sf_use_query_profile", noun: ["user", "users"], sort: "queries", keep: (r) => r.row_level === "table" || r.row_level === "table_user",
    title: () => "Its queries, and who sends them",
    pic: (rows) => <TimeSplit rows={rows.filter((r) => r.row_level === "table")} what="across all its queries" />,
    cols: [{ k: "user_name", label: "User", link: "user", value: (r) => (r.row_level === "table" ? "all users" : String(r.user_name ?? "")), render: (r) => (r.row_level === "table" ? "All users" : String(r.user_name ?? "")) }, { k: "queries", label: "Queries" }, { k: "avg_elapsed_s", label: "Each" }, { k: "p90_elapsed_s", label: "Slow (p90)" }, ...TIME_COLS] },
  { id: "sf_query_full_scans", title: () => "Query patterns that scan most of it", noun: ["pattern", "patterns"], cols: [Q, { k: "runs", label: "Runs" }, { k: "avg_scan_pct", label: "Of the table read" }, { k: "exec_hours", label: "Run time" }, { k: "est_usd_list", label: "Spend" }] },
  { id: "sf_storage_clustering_value", title: () => "Its clustering: what it costs and saves", cols: [{ k: "clustering_key", label: "Key" }, { k: "est_clustering_usd_list", label: "Clustering" }, { k: "read_queries", label: "Reads" }, { k: "waste_reason", label: "Why" }] },
  { id: "sf_storage_search_optimization_value", title: () => "Its search optimization: what it costs and saves", cols: [{ k: "est_search_optimization_usd_list", label: "Search optimization" }, { k: "scans_helped", label: "Scans it helped" }, { k: "waste_reason", label: "Why" }] },
  { id: "sf_storage_time_travel_heavy", title: () => "The Time Travel it keeps", cols: [{ k: "retention_days", label: "Keeps, days" }, { k: "active_bytes", label: "Live" }, { k: "time_travel_bytes", label: "Old versions" }, { k: "failsafe_bytes", label: "Safety copy" }, { k: "est_storage_usd_month", label: "A month" }] },
];
const days$ = (c: ThingCtx) => datesOf(c.p.meta, c.p.filters.window).days;
/** What keeping the table costs a month at today's size. */
const storeOf = (c: ThingCtx): number | null => { const r = r0(c, "sf_storage_table_compute_cost") || r0(c, "sf_storage_time_travel_heavy"); return r ? usd(r, "est_storage_usd_month") : null; };
/** Its compute and storage a month, the compute at this period's pace; both are spend a month, so they add up. */
function monthOf(c: ThingCtx): { all: number; comp: number | null; store: number | null; unread: boolean } | null {
  const k = costOf(c), d = days$(c), comp = k != null && d ? (k * 30) / d : null, store = storeOf(c);
  const reads = sumOf(c.src.sf_use_table_cost_daily.rows || [], (r) => num(r.read_queries));
  return comp == null && store == null ? null : { all: (comp || 0) + (store || 0), comp, store, unread: reads === 0 };
}
/** Its compute in the period: reading, plus refreshing (a dynamic table) or writing. */
const costOf = (c: ThingCtx): number | null => {
  const dt = c.src.sf_dt_daily.rows || [], q = c.src.sf_use_table_cost_daily.rows || [];
  const a = sumOf(q, (r) => usd(r, "est_read_usd_list")), b = dt.length ? sumOf(dt, (r) => usd(r, "est_dt_usd_list")) : sumOf(q, (r) => usd(r, "est_write_usd_list"));
  return a == null && b == null ? null : (a || 0) + (b || 0);
};
/** One strip of bars: a bar is a day, the figure at the end says what they come to. */
interface Strip { label: string; help: string; values: Map<string, number | null>; end: string; fmt: (v: number) => string; color: string }
const byDay = (rows: Row[] | null, v: (r: Row) => number | null) => new Map((rows || []).map((r) => [String(r.usage_date).slice(0, 10), v(r)]));
const peak = (m: Map<string, number | null>, f: (v: number) => string) => { const l = [...m.values()].filter((x): x is number => x != null); return l.length ? `up to ${f(Math.max(...l))} a day` : "not recorded"; };
const typical = (m: Map<string, number | null>) => { const l = [...m.values()].filter((x): x is number => x != null).sort((a, b) => a - b); return l.length ? `${secs(l[Math.floor(l.length / 2)])} on a usual day` : "not recorded"; };
/** A view, stage or other object is not in the table checks: its days come from the access log, one row a day. */
const logDays = (rows: Row[] | null): Row[] => {
  const by = new Map<string, { r: number; w: number; u: Set<string> }>();
  (rows || []).forEach((x) => {
    if (!x.bucket_start) return;
    const d = String(x.bucket_start).slice(0, 10), o = by.get(d) || { r: 0, w: 0, u: new Set<string>() };
    o.r += num(x.read_queries) || 0; o.w += num(x.write_queries) || 0;
    if ((num(x.read_queries) || 0) > 0 && x.user_name) o.u.add(String(x.user_name));
    by.set(d, o);
  });
  return [...by.entries()].map(([d, o]) => ({ usage_date: d, read_queries: o.r, write_queries: o.w, readers: o.u.size }));
};
const useRowsOf = (c: ThingCtx): Row[] => { const t = c.src.sf_use_table_daily.rows; return t && t.length ? t : logDays(c.src.sf_use_access_log.rows); };
const allOf = (m: Map<string, number | null>) => [...m.values()].reduce((a: number, v) => a + (v || 0), 0);
/** What it costs a day, how fast it is, and how it is used, each group with what its bars are. A strip with nothing recorded is left out. */
function dayGroups(c: ThingCtx, days: string[]) {
  const use = { rows: useRowsOf(c) }, cost = c.src.sf_use_table_cost_daily, dt = c.src.sf_dt_daily, isDt = !!(dt.rows || []).length;
  const strip = (label: string, help: string, rows: Row[] | null, v: (r: Row) => number | null, color: string, end: (m: Map<string, number | null>) => string, fmt: (x: number) => string = fmtInt): Strip | null => {
    const values = byDay(rows, v);
    return [...values.values()].some((x) => x) ? { label, help, values, end: end(values), fmt, color } : null;
  };
  const sum$ = (m: Map<string, number | null>) => cash(allOf(m));
  const groups: [string, string, (Strip | null)[], string | null][] = [
    ["What it costs a day", isDt ? "compute of its refreshes and of the queries that read it; a query on several tables is split between them" : "compute of the queries that read and wrote it; a query on several tables is split between them", [
      isDt ? strip("Refreshing", "compute of its refreshes", dt.rows, (r) => usd(r, "est_dt_usd_list"), "var(--p2)", sum$, cash) : strip("Writing", "compute of the queries that wrote it", cost.rows, (r) => usd(r, "est_write_usd_list"), "var(--p3)", sum$, cash),
      strip("Reading", "compute of the queries that read it", cost.rows, (r) => usd(r, "est_read_usd_list"), "var(--p4)", sum$, cash),
    ], cost.rows ? null : cost.why],
    ["How fast it is", "the time of a usual query that day, from submit to end", [
      isDt ? strip("A refresh", "a usual refresh that changed data", dt.rows, (r) => num(r.run_p50_s), "var(--p2)", typical, secs) : strip("A write", "a usual query that wrote it", cost.rows, (r) => num(r.write_p50_s), "var(--p3)", typical, secs),
      strip("A read", "a usual query that read it", cost.rows, (r) => num(r.read_p50_s), "var(--p4)", typical, secs),
      strip("A slow read (p90)", "nine in ten reads were faster", cost.rows, (r) => num(r.read_p90_s), "var(--p6)", typical, secs),
    ], null],
    ["How it is used", "queries and people a day", [
      strip("Reads", "queries that read it", use.rows, (r) => num(r.read_queries), "var(--p4)", (m) => fmtInt(allOf(m))),
      strip("Readers", "users who read it", use.rows, (r) => num(r.readers), "var(--p5)", (m) => peak(m, fmtInt)),
      isDt ? strip("Refreshes", "every finished refresh, also those that found nothing new", dt.rows, (r) => num(r.refreshes), "var(--p2)", (m) => fmtInt(allOf(m))) : strip("Writes", "queries that wrote it", use.rows, (r) => num(r.write_queries), "var(--p3)", (m) => fmtInt(allOf(m))),
      isDt ? strip("Failed refreshes", "failed, cancelled, or its input failed", dt.rows, (r) => num(r.failed_refreshes), "var(--crit)", (m) => fmtInt(allOf(m))) : null,
      isDt ? strip("Rows changed", "rows its refreshes put in and took out", dt.rows, (r) => num(r.rows_changed), "var(--p8)", (m) => peak(m, big), big) : strip("Rows changed", "rows added, removed and updated", use.rows, (r) => num(r.dml_rows), "var(--p8)", (m) => peak(m, big), big),
    ], null],
  ];
  // Where the day's query time went: the waits and compiling stacked a day, the whole split over them.
  const tw = cost.rows || [], waitDays = days.map((d) => tw.filter((r) => String(r.usage_date).slice(0, 10) === d));
  const part = (k: string) => waitDays.map((l) => (l.length ? l.reduce((x, r) => x + (num(r[k]) || 0), 0) : null));
  const time = tw.some((r) => r.execution_s != null) ? (
    <Section key="time" title="Where the time went">
      <TimeSplit rows={tw} what="across its queries" />
      <StackDays days={days} fmt={secs} height={110} label="Waiting and compiling a day" series={[
        { key: "full", label: "waited for a free slot", color: "var(--full)", values: part("queued_overload_s") },
        { key: "start", label: "waited for the warehouse to start", color: "var(--start)", values: part("queued_provisioning_s") },
        { key: "lock", label: "waited for a lock", color: "var(--lock)", values: part("blocked_s") },
        { key: "compile", label: "compiling", color: "var(--compile)", values: part("compilation_s") }]} />
      <p className="k-xs k-mut">Waiting and compiling a day; running is in the line above. Whole queries: a query on several tables counts in full on each.</p>
    </Section>) : null;
  return [...groups.map(([title, of, list, why]) => {
    const on = list.filter((x): x is Strip => !!x);
    if (!on.length) return why ? <Section key={title} title={title} of={of}><Gone title="Not shown" why={why} /></Section> : null;
    return (
      <Section key={title} title={title}>
        <p className="k-sm k-mut k-mb">{`${of[0].toUpperCase()}${of.slice(1)}.`}</p>
        <div className="k-tk-strip k-tk-daily">
          {on.map((x) => <React.Fragment key={x.label}><b title={x.help}>{x.label}</b><Spark days={days.map((d) => ({ day: d, value: x.values.get(d) ?? 0 }))} color={x.color} fmt={x.fmt} /><span className="k-r k-xs">{x.end}</span></React.Fragment>)}
          <span className="k-xs k-mut">a bar is a day</span><SparkDates days={days} /><span />
        </div>
      </Section>
    );
  }), time];
}
const big = (v: number) => (v >= 1e9 ? `${(v / 1e9).toFixed(1)} B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)} M` : v >= 1e4 ? `${Math.round(v / 1e3)} K` : fmtInt(v));

const common = (word: string): Omit<Thing, "match" | "tabs"> => ({
  word, name: (id) => shortName(id),
  where: (id) => { const s = id.split("."); return s.length >= 3 ? `Database ${s[0]} · schema ${s[1]}` : null; },
  reads: ["sf_use_table_activity", "sf_use_table_daily", "sf_acc_sensitive_reach", "sf_gov_sensitive_columns_unprotected", "sf_gov_sensitive_data_access", "sf_lin_copied_links", "sf_use_last_active", "sf_use_table_cost_daily", "sf_dt_daily", "sf_use_access_log", "sf_storage_table_compute_cost", "sf_storage_time_travel_heavy"],
  headline: (c) => {
    const reach = r0(c, "sf_acc_sensitive_reach"), open = (c.src.sf_gov_sensitive_columns_unprotected.rows || []).filter((r) => !isOn(r.is_masked)), read = new Set((c.src.sf_gov_sensitive_data_access.rows || []).filter((r) => !!r.unmasked_columns).map((r) => r.user_name)).size, a = r0(c, "sf_use_table_activity"), l = r0(c, "sf_use_last_active");
    const name = shortName(c.id), kind = l && l.object_kind ? String(l.object_kind).charAt(0) + String(l.object_kind).slice(1).toLowerCase() : word, can = reach ? num(reach.people_readers) ?? num(reach.readers) : null;
    if (open.length && can) return say(`${kind} `, B(name), ": ", B(n1(can, "person", "people")), ` can read ${open.length === 1 ? `column ${open[0].column_name}` : `${fmtInt(open.length)} sensitive columns`} unmasked`, read ? [{ t: ", " }, B(fmtInt(read)), { t: " did" }] : [], ".");
    if (a) { const rd = num(a.read_queries) ?? 0, wr = num(a.write_queries) ?? 0; return rd || wr ? say(`${kind} `, B(name), " was read ", B(fmtInt(rd)), " times and written ", B(fmtInt(wr)), " times.") : say(`${kind} `, B(name), ": ", B("no use"), " in this period", a.last_read_at ? `; last read ${fmtDayShort(String(a.last_read_at).slice(0, 10))}` : "", "."); }
    if (l && l.last_active_at) return say(`${kind} `, B(name), " was last used ", B(fmtDayShort(String(l.last_active_at).slice(0, 10))), ".");
    return say(`${kind} `, B(name), `: ${n1(c.named.length, "check")} ${c.named.length === 1 ? "names" : "name"} it.`);
  },
  facts: (c) => {
    const a = r0(c, "sf_use_table_activity"), l = r0(c, "sf_use_last_active"), reach = r0(c, "sf_acc_sensitive_reach"), owner = (a && a.table_owner) || (l && l.object_owner);
    // Not a table: who read it and its last write come from the access log; a view is never written.
    const log = c.src.sf_use_access_log.rows || [], isView = !!l && /VIEW/i.test(String(l.object_kind || ""));
    const logReaders = new Set(log.filter((r) => (num(r.read_queries) || 0) > 0).map((r) => String(r.user_name))).size;
    const logWrite = log.filter((r) => (num(r.write_queries) || 0) > 0).map((r) => String(r.last_at || "")).sort().pop();
    return <>
      <Fact k="What it is" v={a && num(a.row_count) != null ? `${num(a.row_count)! >= 1e6 ? `${(num(a.row_count)! / 1e6).toFixed(0)} M` : fmtInt(num(a.row_count)!)} rows` : l ? String(l.object_kind || "object").toLowerCase() : "not recorded"} n={[owner ? `owner role ${owner}` : null].filter(Boolean).join(", ") || undefined} />
      {a && num(a.storage_gb) ? <Fact k="Its size" v={gb(num(a.storage_gb)!)} n={SIZE_PARTS.map((x) => [x.label, partGb(a, x)] as const).filter(([, v]) => v != null).map(([l, v]) => `${l} ${v ? gb(v) : "0"}`).join(", ")} /> : null}
      {(() => { const m = monthOf(c); return m && <Fact k="It costs a month" v={cash(m.all)} n={`compute ${m.comp == null ? "–" : cash(m.comp)}, storage ${m.store == null ? "–" : cash(m.store)}. Compute is its share of the queries that touch it, a query on several tables split between them${m.unread && m.comp ? "; nobody reads it, so all of it is writing" : ""}`} />; })()}
      <Fact k="Last filled" v={a && a.last_write_at ? fmtDayShort(String(a.last_write_at).slice(0, 10)) : l && l.last_write_at ? fmtDayShort(String(l.last_write_at).slice(0, 10)) : logWrite ? fmtDayShort(logWrite.slice(0, 10)) : isView ? "not written" : money(null, "no write recorded")} n={a ? `${fmtInt(num(a.write_queries) ?? 0)} writes in this period` : isView ? "a view holds no data of its own" : undefined} />
      <Fact k="Who uses it" v={a && num(a.readers) != null ? n1(num(a.readers)!, "reader") : log.length ? n1(logReaders, "reader") : money(null, "not recorded")} n={reach && num(reach.readers) != null ? `${fmtInt(num(reach.readers)!)} may read it` : undefined} />
    </>;
  },
  picture: (c) => {
    const s = c.src.sf_use_table_daily, ur = useRowsOf(c), days = windowDayList(c.p.meta, c.p.filters.window, ur.map((r) => String(r.usage_date).slice(0, 10)));
    const links = (c.src.sf_lin_copied_links.rows || []).slice(0, 14).map((r) => ({ from: shortName(r.source_fqn), to: shortName(r.target_fqn), value: num(r.queries) || 1 }));
    const rd = sumOf(ur, (r) => num(r.read_queries)), wr = sumOf(ur, (r) => num(r.write_queries));
    const body = <>{dayGroups(c, days)}{links.length > 0 && <Section title="Copied from and into" of="the tables queries filled it from, and filled from it"><Linked links={links} left="from" right="into" fmt={fmtInt} unit="queries" cut={links.length === 14} /></Section>}</>;
    if (ur.length) return { title: `Read ${fmtInt(rd ?? 0)} times, written ${fmtInt(wr ?? 0)} times`, body };
    if ((c.src.sf_dt_daily.rows || []).length || (c.src.sf_use_table_cost_daily.rows || []).length) return { title: "Day by day", body };
    if (links.length) return { title: "What it is copied from and into", body: <Linked links={links} left="from" right="into" fmt={fmtInt} unit="queries" /> };
    return { title: "Its use by day is not recorded", body: s.rows ? null : <Gone title="Use by day" why={s.why} /> };
  },
  back: { tab: "obj-find", label: "Find" },
});
const COLS = ["table_fqn", "object_fqn", "lineage_fqn", "source_fqn", "target_fqn", "dt_full_name", "mv_fqn", "view_fqn", "table_full_name", "procedure_name", "root_procedure_name", "app_fqn", "pipe_full_name", "stream_fqn", "stage_full_name", "service_full_name", "alert_full_name", "task_full_name"];
const tabs = [{ key: "use", label: "Use", blocks: USE }, { key: "lineage", label: "Lineage", blocks: LINEAGE, top: (c: ThingCtx) => <Section title="What feeds it and what it feeds"><LineageOf p={c.p} name={c.id} onPick={(n) => openProfile(c.p.goTo, "table", n)} /></Section> }, { key: "access", label: "Access", blocks: ACCESS }, { key: "cost", label: "Cost & speed", blocks: COST }];
export const table: Thing = { ...common("Table"), match: (id) => COLS.map((c) => `${c}:${id}`), tabs };
export const object: Thing = { ...common("Object"), match: (id) => [...COLS.map((c) => `${c}:${id}`), `app_name:${id.toUpperCase()}`, `pipe_name:${id}`], tabs: [...tabs.slice(0, 2), { key: "work", label: "How it runs", blocks: [
  { id: "sf_use_procedure_calls", noun: ["call", "calls"], sort: "started_at", n: 25, cols: [{ k: "started_at", label: "When", kind: "text" }, U, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "elapsed_s", label: "Took" }, { k: "est_usd_list", label: "Spend" }] },
  { id: "sf_obj_udfs_procedures", cols: [{ k: "object_type", label: "Kind" }, { k: "language", label: "Language" }, { k: "runtime_version", label: "Runtime" }, { k: "external_access", label: "Reaches outside" }, { k: "calls", label: "CALL statements", help: "Only statements that name it in a CALL. Calls from a task or another procedure are under Its calls." }, { k: "last_call", label: "Last CALL" }, { k: "reasons", label: "To know" }] },
  { id: "sf_load_copy_errors", cols: [T, { k: "files", label: "Files" }, { k: "failed_files", label: "Failed" }, { k: "error_rows", label: "Rows missing" }, { k: "last_error_message", label: "Last error" }] },
  { id: "sf_pipe_cost_and_files", cols: [{ k: "files_inserted", label: "Files" }, { k: "gb_inserted", label: "Loaded" }, { k: "est_pipe_usd_list", label: "Spend" }, { k: "pipe_reason", label: "To know" }] },
  { id: "sf_stream_stale", cols: [{ k: "source_fqn", label: "Of table", link: "table" }, { k: "is_stale", label: "Lost" }, { k: "stale_after", label: "Kept until" }, { k: "days_to_stale", label: "Days left" }, { k: "reasons", label: "To know" }] },
  { id: "sf_obj_streamlit_notebooks", cols: [{ k: "app_type", label: "Kind" }, { k: "query_warehouse", label: "Warehouse", link: "warehouse" }, { k: "granted_roles", label: "Who may open it" }, { k: "reasons", label: "To know" }] },
] }, { key: "access", label: "Access", blocks: ACCESS }] };

export const database: Thing = {
  word: "Database", match: (id) => [`database_name:${id}`],
  reads: ["sf_chg_by_database_schema", "sf_storage_growth_by_database", "sf_use_database_activity", "sf_gov_sensitive_columns_unprotected", "sf_storage_monthly_by_type"],
  headline: (c) => {
    const r = (c.src.sf_chg_by_database_schema.rows || []).find((x) => x.row_kind === "database"), g = r0(c, "sf_storage_growth_by_database"), u = r ? usd(r, "est_total_usd_list") : null, gp = g ? num(g.growth_pct) : null;
    return say("Database ", B(c.id), ...(u != null ? [" costs ", B(cash(u))] : [": its cost is not recorded"]), ...(gp != null && Math.abs(gp) >= 10 ? ["; its storage ", gp > 0 ? "grew " : "fell ", B(`${Math.round(Math.abs(gp))}%`)] : []), ".");
  },
  facts: (c) => {
    const g = r0(c, "sf_storage_growth_by_database"), d = (c.src.sf_use_database_activity.rows || []).find((x) => x.row_level === "database"), open = (c.src.sf_gov_sensitive_columns_unprotected.rows || []).filter((r) => !isOn(r.is_masked));
    return <>
      <Fact k="Size" v={g && num(g.end_tb) != null ? gb(num(g.end_tb)! * 1024) : money(null, c.src.sf_storage_growth_by_database.why || "not recorded")} n={g && usd(g, "est_storage_usd_month") != null ? `${cash(usd(g, "est_storage_usd_month")!)} a month` : undefined} />
      <Fact k="Use" v={d && num(d.read_queries) != null ? `${fmtInt(num(d.read_queries)!)} reads` : money(null, "not recorded")} n={d ? `${fmtInt(num(d.write_queries) ?? 0)} writes, ${fmtInt(num(d.readers) ?? 0)} readers, ${fmtInt(num(d.live_tables) ?? 0)} tables` : undefined} />
      <Fact k="Sensitive columns without a mask" v={c.src.sf_gov_sensitive_columns_unprotected.rows ? fmtInt(open.length) : money(null, c.src.sf_gov_sensitive_columns_unprotected.why)} />
    </>;
  },
  picture: (c) => {
    const rows = (c.src.sf_storage_monthly_by_type.rows || []).filter((r) => r.row_kind === "database").sort((a, b) => String(a.month_start).localeCompare(String(b.month_start)));
    if (rows.length < 2) return null;
    return { title: `From ${gb((num(rows[0].total_tb) ?? 0) * 1024)} to ${gb((num(rows[rows.length - 1].total_tb) ?? 0) * 1024)} in ${fmtInt(rows.length)} months`, body: <div className="k-tk-strip"><b>Stored, a month</b><Spark days={rows.map((r) => ({ day: String(r.month_start).slice(0, 10), value: num(r.total_tb) }))} color="var(--p4)" fmt={(v) => gb(v * 1024)} /><span className="k-num k-r">{gb((num(rows[rows.length - 1].total_tb) ?? 0) * 1024)}</span><span /><SparkDates days={rows.map((r) => String(r.month_start).slice(0, 10))} /><span /></div> };
  },
  back: { tab: "obj-find", label: "Find" },
  tabs: [
    { key: "sch", label: "Schemas & tables", blocks: [
      { id: "sf_use_database_activity", noun: ["schema", "schemas"], sort: "read_queries", n: 40, keep: (r) => r.row_level === "schema", cols: [{ k: "schema_name", label: "Schema" }, { k: "live_tables", label: "Tables" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "readers", label: "Readers" }, { k: "storage_gb", label: "Size" }] },
      { id: "sf_use_table_activity", noun: ["table", "tables"], sort: "read_queries", n: 40, keep: (r) => r.row_level === "table", cols: [T, { k: "usage_class", label: "Use" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "readers", label: "Readers" }, { k: "storage_gb", label: "Size" }] },
    ] },
    { key: "use", label: "Use", blocks: [{ id: "sf_use_table_readers", noun: ["table and user", "tables and users"], sort: "read_queries", n: 40, cols: [T, U, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "last_at", label: "Last" }] }, { id: "sf_use_last_active", noun: ["object", "objects"], sort: "days_since_active", n: 25, keep: (r) => r.row_level === "object", cols: [{ k: "object_fqn", label: "Object", link: "object" }, { k: "object_kind", label: "Kind" }, { k: "last_active_at", label: "Last used" }, { k: "days_since_active", label: "Days since" }] }] },
    { key: "acc", label: "Access", blocks: [{ id: "sf_gov_sensitive_columns_unprotected", noun: ["column", "columns"], n: 25, cols: [T, { k: "column_name", label: "Column" }, { k: "semantic_category", label: "What it holds" }, { k: "is_masked", label: "Masked" }] }, { id: "sf_acc_sensitive_reach", noun: ["table", "tables"], sort: "readers", cols: [T, { k: "readers", label: "Can read it" }, { k: "people_readers", label: "People" }, { k: "sensitive_columns", label: "Sensitive columns" }, { k: "masked_columns", label: "Masked" }] }, { id: "sf_gov_public_role_grants", noun: ["grant", "grants"], cols: [{ k: "object_fqn", label: "Object", link: "object" }, { k: "privilege", label: "Right" }, { k: "granted_on_time", label: "Since", kind: "day" }] }] },
    { key: "cost", label: "Cost", blocks: [{ id: "sf_chg_by_database_schema", noun: ["row", "rows"], sort: "est_total_usd_list", n: 25, cols: [{ k: "row_kind", label: "Level" }, { k: "schema_name", label: "Schema" }, { k: "est_query_usd_list", label: "Queries" }, { k: "est_serverless_usd_list", label: "Serverless" }, { k: "est_storage_usd_window", label: "Storage" }, { k: "est_total_usd_list", label: "All" }] }, { id: "sf_storage_retention_policy", cols: [{ k: "database_retention_days", label: "Keeps, days" }, { k: "over_policy_tables", label: "Tables over the rule" }, { k: "time_travel_bytes", label: "Old versions" }, { k: "est_saving_usd_month", label: "Saving a month" }] }, { id: "sf_storage_growth_by_database", cols: [{ k: "start_bytes", label: "Was" }, { k: "end_bytes", label: "Is" }, { k: "growth_pct", label: "Change" }, { k: "projected_added_usd_month", label: "Adds a month" }] }] },
    { key: "prob", label: "Problems", blocks: [{ id: "sf_load_copy_errors", noun: ["load", "loads"], sort: "error_rows", cols: [{ k: "table_full_name", label: "Table", link: "table" }, { k: "failed_files", label: "Files failed" }, { k: "error_rows", label: "Rows missing" }, { k: "last_error_message", label: "Error" }] }, { id: "sf_task_failures", noun: ["task", "tasks"], sort: "failed_runs", cols: [{ k: "task_full_name", label: "Task", link: "task" }, { k: "failed_runs", label: "Failed runs" }, { k: "runs", label: "Runs" }, { k: "failure_reason", label: "What happened" }] }, { id: "sf_obj_broken_views", noun: ["view", "views"], cols: [{ k: "object_fqn", label: "View", link: "table" }, { k: "missing_refs", label: "Points at" }] }] },
  ],
};
