// web/src/screens/compute-warehouses.screen.tsx -- Compute > Warehouses: one verdict per warehouse on one spend scale, then waits, spill
// and cache in one view, the memory, the rise, why they stay awake, the sizes and the settings, each from its own check.
import { fmtDayShort, fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { DrawerBus } from "../components/drawer";
import { HeatGrid, Spark } from "../components/pics";
import { LoadingRows, ObjectLink } from "../components/kit";
import { numOrZero } from "../components/hooks";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { datesOf, useAgg, useChange, useLimits, useSrc, windowDayList } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, cash, changeParts, checksPart, gb, hrs, idsOf, n1, pct, say, sumOf, tab, totalOf, usd } from "./topic_kit";
import type { Block } from "./topic_kit";
import { VERDICTS, warehousesOf } from "./wh_data";
import type { Wh } from "./wh_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "compute-warehouses";
const W = { k: "warehouse_name", label: "Warehouse", link: "warehouse" as const };
const WID = { k: "warehouse_id", label: "Warehouse", link: "warehouse" as const };
const worst = (rows: Row[], k: string) => [...rows].sort((a, b) => numOrZero(b[k]) - numOrZero(a[k]))[0];

const MEM: Block[] = [
  { id: "sf_wh_undersized", noun: ["warehouse", "warehouses"], sort: "remote_spill_gb", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "remote_spill_gb", label: "To slow disk", help: "Written to remote storage, after memory and local disk were full. The slowest path." }, { k: "local_spill_gb", label: "To local disk", help: "Written to the warehouse's own disk, because the query needed more memory than the size gives." }, { k: "spill_time_pct", label: "Run time that spills", help: "Share of all run time spent in queries that spilled at all, even a little." }, { k: "long_queries", label: "Long queries", help: "Queries that ran very long; the check sets the limit in minutes." }, { k: "p95_exec_s", label: "Slow runs (p95)", help: "95 of 100 queries were faster than this." }, { k: "est_spilling_usd_list", label: "Spend of runs that spill", help: "What the queries that spilled cost in all. Not what a larger size would save." }, { k: "suggested_size", label: "Next size", help: "One size up, with about twice the memory, at twice the price per hour. Tune the query first." }],
    about: "Warehouses whose queries need more memory than the size gives, so they write to disk (spill). Spilling queries do not fail, they run slower. The warehouses with the most on slow disk come first. A larger size can cost the same when the queries finish faster, but not always.",
    title: (rows) => { const w = worst(rows, "remote_spill_gb"), t = sumOf(rows, (r) => Number(r.remote_spill_gb)); return t ? `${w.warehouse_name} sent ${gb(numOrZero(w.remote_spill_gb))} of the ${gb(t)} that did not fit in memory to slow disk` : null; } },
  { id: "cost_failed_statement_waste", noun: ["warehouse", "warehouses"], cols: [WID, { k: "statements", label: "Statements" }, { k: "failed_statements", label: "Failed" }, { k: "failed_cost_share_pct", label: "Of its query spend" }, { k: "est_wasted_usd_list", label: "Paid for failed runs" }, { k: "waste_reason", label: "Why" }], sort: "est_wasted_usd_list" },
];
const RISE: Block[] = [
  { id: "cost_chargeback_by_warehouse", noun: ["warehouse", "warehouses"], sort: "change_usd_list", keep: (r) => r.warehouse_id != null && r.is_other !== true, cols: [WID, { k: "usd_list", label: "Spend" }, { k: "prev_usd_list", label: "Before" }, { k: "change_usd_list", label: "Change" }, { k: "change_pct", label: "Change" , kind: "pct" }, { k: "queries", label: "Queries" }, { k: "usd_per_1000_queries", label: "Per 1,000 queries" }, { k: "billed_hours", label: "Billed hours", kind: "int" }],
    title: (rows) => { const w = [...rows].sort((a, b) => (usd(b, "change_usd_list") ?? 0) - (usd(a, "change_usd_list") ?? 0))[0], d = w && usd(w, "change_usd_list"); return d && d > 0 ? `The largest rise is ${cash(d)}: one warehouse went from ${cash(usd(w, "prev_usd_list") ?? 0)} to ${cash(usd(w, "usd_list") ?? 0)}` : "No warehouse costs more than before"; } },
  { id: "sf_wh_spend_monthly", noun: ["month of a warehouse", "months of a warehouse"], sort: "month_start", cols: [{ k: "month_start", label: "Month", kind: "day" }, W, { k: "usd_list", label: "Spend" }, { k: "credits_billed", label: "Credits" }, { k: "days_captured", label: "Days" }, { k: "is_partial_month", label: "Partial" }] },
];
const IDLE: Block[] = [
  { id: "sf_wh_keepalive_pollers", noun: ["warehouse", "warehouses"], sort: "est_idle_context_usd_list", cols: [W, { k: "top_poll_user_name", label: "Who keeps it awake", link: "user" }, { k: "top_poll_type", label: "Repeats a", help: "The kind of statement that runs again and again, the most frequent one." }, { k: "top_poll_every_s", label: "Runs every", help: "The typical time between two runs of it." }, { k: "auto_suspend_s", label: "Stops after", help: "The auto-suspend setting: how long the warehouse waits without a query before it stops." }, { k: "up_hours_now", label: "Up now", help: "Hours the warehouse was up in this period." }, { k: "up_hours_without_polls", label: "Up without it", help: "Hours it would have been up if these repeated queries had not run." }, { k: "keepalive_hours", label: "Kept awake", help: "Hours the repeated queries added. Never more than the hours it was idle, so it can be less than the difference of the two columns before it." }, { k: "est_idle_context_usd_list", label: "Cost of that", help: "The price of those hours, part of what the warehouse cost while idle. Never added to it." }],
    about: "Which repeated small queries keep a warehouse from stopping. The same short query comes again before the warehouse would suspend, so it stays up and is billed. A query that is real work, such as a dashboard that refreshes each minute, is listed too: check who sends it before you stop it.",
    title: (rows) => { const w = worst(rows, "keepalive_hours"); return numOrZero(w.keepalive_hours) > 0 ? `${w.warehouse_name} is up ${hrs(numOrZero(w.up_hours_now))}; without its repeated small query it would be up ${hrs(numOrZero(w.up_hours_without_polls))}` : null; } },
  { id: "sf_wh_auto_suspend_tuning", noun: ["warehouse", "warehouses"], sort: "idle_min_now", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "auto_suspend_s", label: "Stops after" }, { k: "idle_min_now", label: "Idle now" , kind: "min" }, { k: "idle_min_60s", label: "Idle at 60 s", kind: "min" }, { k: "idle_min_120s", label: "At 120 s", kind: "min" }, { k: "idle_min_300s", label: "At 300 s", kind: "min" }, { k: "idle_min_600s", label: "At 600 s", kind: "min" }, { k: "median_gap_s", label: "Typical gap" }, { k: "est_saving_usd_list", label: "Saving" }] },
  { id: "sf_wh_idle_minutes", noun: ["warehouse", "warehouses"], sort: "est_wasted_usd_list", cols: [WID, { k: "warehouse_size", label: "Size" }, { k: "up_minutes", label: "Up", kind: "min" }, { k: "busy_minutes", label: "Busy", kind: "min" }, { k: "idle_minutes", label: "Idle", kind: "min" }, { k: "idle_share_pct", label: "Idle share" }, { k: "resumes", label: "Starts" }, { k: "est_usd_list", label: "Spend" }, { k: "est_wasted_usd_list", label: "Ran no query" }, { k: "waste_reason", label: "Why" }] },
];
const SAVE: Block[] = [
  { id: "sf_wh_oversized", noun: ["warehouse", "warehouses"], sort: "est_saving_usd_list", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "suggested_size", label: "Next size" }, { k: "small_query_pct", label: "Small queries" }, { k: "p90_exec_s", label: "Slow runs (p90)" }, { k: "p90_scan_gb", label: "Read (p90)" }, { k: "spill_reason", label: "Spill" }, { k: "est_compute_usd_list", label: "Spend" }, { k: "est_saving_usd_list", label: "Saving" }],
    title: (rows) => { const f = rows.filter((r) => r.status === "CRITICAL" || r.status === "WARN"); return f.length ? `${n1(f.length, "warehouse")} could run one size smaller` : null; } },
  { id: "sf_wh_consolidation_candidates", noun: ["warehouse", "warehouses"], sort: "est_saving_usd_list", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "partners", label: "Could share with" }, { k: "shared_hours", label: "Hours together" }, { k: "est_saving_usd_list", label: "Saving" }] },
  { id: "sf_wh_resize_left_upsized", noun: ["warehouse", "warehouses"], keyCol: "warehouse", sort: "est_saving_usd_list", cols: [{ k: "warehouse", label: "Warehouse" }, { k: "baseline_size", label: "Was" }, { k: "current_size", label: "Is" }, { k: "current_size_since", label: "Since", kind: "day" }, { k: "resized_by", label: "By", link: "user" }, { k: "est_saving_usd_list", label: "Saving" }] },
  { id: "sf_wh_snowpark_optimized_fit", noun: ["warehouse", "warehouses"], sort: "est_saving_usd_list", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "rate_multiplier", label: "Rate", kind: "x" }, { k: "call_exec_pct", label: "Procedure time" }, { k: "spill_exec_pct", label: "Spilling time" }, { k: "verdict", label: "Verdict" }, { k: "est_saving_usd_list", label: "Saving" }] },
];
const SET: Block[] = [
  { id: "sf_wh_config_posture", noun: ["warehouse", "warehouses"], cols: [W, { k: "warehouse_size", label: "Size" }, { k: "min_clusters", label: "Clusters, least" }, { k: "max_clusters", label: "Most" }, { k: "auto_stop_minutes", label: "Stops after", kind: "min" }, { k: "created_by", label: "Made by", link: "user" }, { k: "change_time", label: "Changed", kind: "day" }, { k: "reasons", label: "What is wrong" }] },
  { id: "sf_cost_resource_monitor_coverage", noun: ["warehouse", "warehouses"], sort: "est_window_usd_list", cols: [W, { k: "monitor_name", label: "Monitor" }, { k: "monitor_level", label: "On" }, { k: "credit_quota", label: "Credits allowed" }, { k: "used_pct", label: "Used" }, { k: "notify_at", label: "Warns at %" }, { k: "suspend_at", label: "Stops at %" }, { k: "est_window_usd_list", label: "Spend" }],
    title: (rows) => { const f = rows.filter((r) => r.has_suspend !== true && (r.status === "CRITICAL" || r.status === "WARN")), m = sumOf(f, (r) => usd(r, "est_window_usd_list")); return f.length ? `No limit stops ${n1(f.length, "warehouse")}${m != null ? `, ${cash(m)} of spend` : ""}` : null; } },
  { id: "sf_wh_config_current", noun: ["warehouse", "warehouses"], cols: [W, { k: "warehouse_type", label: "Type" }, { k: "warehouse_generation", label: "Generation" }, { k: "warehouse_size", label: "Size" }, { k: "credits_per_hour", label: "Credits an hour" }, { k: "min_clusters", label: "Clusters, least" }, { k: "max_clusters", label: "Most" }, { k: "auto_stop_minutes", label: "Stops after", kind: "min" }, { k: "delete_time", label: "Dropped", kind: "day" }] },
];
const STARTS: Block[] = [
  { id: "sf_wh_starts_resumes", noun: ["warehouse", "warehouses"], sort: "resumes", cols: [W, { k: "resumes", label: "Starts" }, { k: "resumes_per_day", label: "A day" }, { k: "auto_resumes", label: "By a query" }, { k: "manual_resumes", label: "By hand" }, { k: "monitor_suspends", label: "Stopped by a limit" }, { k: "queries_waiting_provisioning", label: "Queries that waited" }, { k: "provisioning_wait_s", label: "Waited" }, { k: "provisioning_p95_s", label: "Slow starts (p95)" }, { k: "last_resume_time", label: "Last start", kind: "day" }],
    title: (rows) => { const w = worst(rows, "resumes"); return `${w.warehouse_name} started most often: ${fmtInt(numOrZero(w.resumes))} times`; } },
  { id: "sf_wh_resume_churn", noun: ["warehouse", "warehouses"], sort: "short_runs", cols: [W, { k: "runs", label: "Runs" }, { k: "short_runs", label: "Under a minute" }, { k: "short_run_pct", label: "Share" }, { k: "median_short_run_s", label: "Typical short run" }, { k: "by_auto", label: "Stopped itself" }, { k: "by_manual", label: "Stopped by hand" }, { k: "top_suspend_user_name", label: "Who stops it", link: "user" }, { k: "est_idle_context_usd_list", label: "Idle spend" }] },
  { id: "sf_wh_run_intervals", noun: ["run", "runs"], sort: "started_at", cols: [W, { k: "started_at", label: "Started", kind: "text" }, { k: "stopped_at", label: "Stopped", kind: "text" }, { k: "minutes", label: "Up", kind: "min" }, { k: "started_by", label: "Started by" }, { k: "stopped_by", label: "Stopped by" }, { k: "still_running", label: "Still running" }] },
  { id: "sf_wh_last_activity", noun: ["warehouse", "warehouses"], sort: "days_since_activity", cols: [W, { k: "size", label: "Size" }, { k: "state", label: "State" }, { k: "last_query_time", label: "Last query", kind: "day" }, { k: "days_since_activity", label: "Days since" }, { k: "activity_band", label: "Use" }, { k: "credits_last_30d", label: "Credits, 30 days" }, { k: "finding", label: "To know" }] },
];
const SIZE: Block[] = [
  { id: "sf_wh_multicluster_scaling", noun: ["warehouse", "warehouses"], sort: "queued_hours", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "scaling_policy", label: "Policy" }, { k: "min_clusters", label: "Clusters, least" }, { k: "max_clusters", label: "Most" }, { k: "max_cluster_seen", label: "Seen" }, { k: "extra_cluster_query_pct", label: "On extra clusters" }, { k: "queued_hours", label: "Queued" }, { k: "est_compute_usd_list", label: "Spend" }, { k: "scaling_hint", label: "Hint" }] },
  { id: "sf_wh_load_utilization", noun: ["warehouse", "warehouses"], sort: "est_low_load_usd_list", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "billed_hours", label: "Billed hours", kind: "int" }, { k: "avg_load_per_billed_hour", label: "Queries at once" }, { k: "peak_hour_load", label: "Busiest hour" }, { k: "low_load_hours", label: "Hours with low load", kind: "int" }, { k: "est_low_load_usd_list", label: "Spend in them" }, { k: "queued_pct", label: "Queued" }] },
  { id: "sf_wh_gen2_fit", noun: ["warehouse", "warehouses"], cols: [W, { k: "warehouse_size", label: "Size" }, { k: "generation", label: "Generation" }, { k: "dml_exec_pct", label: "Writing time" }, { k: "credits_per_query_change_pct", label: "Credits per query, change" }, { k: "same_shape_exec_change_pct", label: "Same queries, change" }, { k: "verdict", label: "Verdict" }] },
  { id: "sf_wh_query_acceleration_eligible", noun: ["warehouse", "warehouses"], sort: "eligible_hours", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "qas_enabled", label: "Acceleration on" }, { k: "eligible_queries", label: "Could use it" }, { k: "eligible_hours", label: "Their time" }, { k: "eligible_pct", label: "Of its time" }, { k: "suggested_scale_factor", label: "Scale" }] },
  { id: "sf_wh_query_acceleration_spend", noun: ["warehouse", "warehouses"], sort: "est_qas_usd_list", cols: [W, { k: "max_scale_factor", label: "Scale" }, { k: "accelerated_queries", label: "Queries" }, { k: "est_qas_usd_list", label: "Acceleration" }, { k: "est_compute_usd_list", label: "Warehouse" }, { k: "qas_share_pct", label: "Share" }] },
  { id: "sf_wh_adaptive_attribution", noun: ["row", "rows"], sort: "est_usd_list", cols: [W, { k: "row_kind", label: "Row" }, { k: "user_name", label: "User", link: "user" }, { k: "queries", label: "Queries" }, { k: "est_usd_list", label: "Spend" }, { k: "share_pct", label: "Share" }, { k: "reasons", label: "To know" }] },
  { id: "sf_wh_mixed_workload_contention", noun: ["warehouse", "warehouses"], sort: "read_queued_hours", cols: [W, { k: "reads", label: "Reads" }, { k: "read_queued_pct", label: "Queued" }, { k: "queued_pct_pipeline_hours", label: "While loads run" }, { k: "queued_pct_other_hours", label: "At other times" }, { k: "read_queued_hours", label: "Waited" }, { k: "top_pipeline_user_name", label: "Loads of", link: "user" }, { k: "verdict", label: "Verdict" }] },
  { id: "sf_use_query_type_mix", noun: ["warehouse", "warehouses"], sort: "est_attributed_usd_list", cols: [W, { k: "queries", label: "Queries" }, { k: "main_kind", label: "Mostly" }, { k: "read_pct", label: "Reads" }, { k: "dml_pct", label: "Writes" }, { k: "ddl_pct", label: "DDL" }, { k: "metadata_pct", label: "Metadata" }, { k: "est_attributed_usd_list", label: "Spend of queries" }] },
];
const IDS = [...idsOf(IDLE, MEM, SAVE, SET, SIZE, STARTS, RISE), "query_warehouse_pressure", "sf_wh_state_daily", "query_cache_coldstart", "sf_cost_warehouse_idle_credits_daily", "sf_qry_daily_by_warehouse"];

function useWh(p: ScreenProps) {
  const f = p.filters, by = p.findingsById;
  const idle = useSrc("sf_wh_idle_minutes", f, by), pressure = useSrc("query_warehouse_pressure", f, by), over = useSrc("sf_wh_oversized", f, by), under = useSrc("sf_wh_undersized", f, by);
  const cover = useSrc("sf_cost_resource_monitor_coverage", f, by), config = useSrc("sf_wh_config_current", f, by);
  const spend = useAgg("sf_wh_state_daily", f, by, ["warehouse_id"], "est_compute_usd_list");
  const loading = [idle, pressure, over, under, cover, config].some((s) => s.loading) || spend.loading;
  const usdBy = spend.groups && !spend.unpriced ? new Map(spend.groups.map((g) => [String(g.key[0]), numOrZero(g.value) * (1 - spend.disc)])) : null;
  const list = loading ? [] : warehousesOf({ idle: idle.rows, pressure: pressure.rows, over: over.rows, under: under.rows, cover: cover.rows, config: config.rows, spend: usdBy });
  return { loading, list, idle, pressure, spend, cover, priced: !!usdBy };
}

/** The first problem of each warehouse; one segment is one warehouse, the light part ran no query. */
function Verdicts({ p, list, priced }: { p: ScreenProps; list: Wh[]; priced: boolean }) {
  const groups = VERDICTS.map(([k, label]) => ({ k, label, ws: list.filter((w) => w.verdict === k) })).filter((g) => g.ws.length);
  const total = (ws: Wh[]) => ws.reduce((a, w) => a + (w.usd ?? 0), 0), max = Math.max(1, ...groups.map((g) => total(g.ws)));
  const problem = (k: string, ws: Wh[]): [string, Wh | null] => {
    const top = (f: (w: Wh) => number | null) => [...ws].sort((a, b) => (f(b) ?? -1) - (f(a) ?? -1))[0] || null, s = (f: (w: Wh) => number | null) => ws.reduce((a, w) => a + (f(w) ?? 0), 0);
    switch (k) {
      case "idle": return [`${cash(s((w) => w.idle))} ran no query`, top((w) => w.idle)];
      case "memory": return [`${gb(s((w) => w.localGb))} to local disk, ${gb(s((w) => w.spillGb))} to slow disk`, top((w) => (w.spillGb ?? 0) * 1e6 + (w.localGb ?? 0))];
      case "full": return [`${hrs(s((w) => w.waitH))} waited for a free slot`, top((w) => w.waitH)];
      case "locks": return [`${hrs(s((w) => w.lockH))} waited on locked tables`, top((w) => w.lockH)];
      case "size": return [`${cash(s((w) => w.saving))} possible saving`, top((w) => w.saving)];
      case "unknown": return ["not visible to this role", top((w) => w.usd)];
      default: return ["", top((w) => w.usd)];
    }
  };
  return (
    <div>
      <div className="k-key k-mb"><span><i style={{ background: "var(--d1)" }} />used</span><span><i style={{ background: "var(--d2)" }} />ran no query</span><span>one segment is one warehouse</span></div>
      <div className="k-tk-seg">
        <span className="k-xs k-mut">First problem</span><span className="k-xs k-mut k-r">No.</span><span className="k-xs k-mut">{priced ? "Spend" : "Warehouses"}</span><span className="k-xs k-mut">The problem</span><span className="k-xs k-mut">Most of it</span>
        {groups.map((g) => {
          const [words, top] = problem(g.k, g.ws), t = total(g.ws);
          return [
            <b key={g.k}>{g.label}</b>, <b key={`${g.k}n`} className="k-num k-r">{fmtInt(g.ws.length)}</b>,
            <span key={`${g.k}b`} className="k-tk-segbar">
              {priced && g.ws.filter((w) => (w.usd ?? 0) > 0).flatMap((w) => {
                const px = (v: number) => `${Math.max(0.2, (72 * v) / max)}%`, idle = Math.min(w.usd!, w.verdict === "idle" ? w.idle ?? 0 : 0), tip = `${w.name}: ${cash(w.usd!)}${idle ? `, ${cash(idle)} of it ran no query` : ""}`;
                return [<i key={w.id} title={tip} style={{ width: px(w.usd! - idle) }} />, ...(idle ? [<i key={`${w.id}i`} className="k-light" title={tip} style={{ width: px(idle) }} />] : [])];
              })}
              <b className="k-num">{priced ? cash(t) : "–"}</b>
            </span>,
            <span key={`${g.k}p`}>{words}</span>,
            <span key={`${g.k}m`}>{top && g.k !== "ok" ? <ObjectLink kind="warehouse" name={top.name} id={top.name} goTo={p.goTo} /> : null}</span>,
          ];
        })}
      </div>
    </div>
  );
}

function Main(p: ScreenProps) {
  const w = useWh(p), change = useChange(p.filters, p.findingsById, p.meta), lim = useLimits(p.filters, p.findingsById), cb = useSrc("cost_chargeback_by_warehouse", p.filters, p.findingsById);
  const loading = w.loading || change.loading;
  const svc = change.movers ? change.movers.all.find((x) => x.svc === "WAREHOUSE_METERING") : null;
  const now = svc ? svc.cur : w.priced && w.spend.total != null ? w.spend.total : null;
  const isBad = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";
  const idle = totalOf(w.idle, (r) => usd(r, "est_wasted_usd_list"), isBad);
  const idleW = (w.idle.rows || []).filter(isBad);
  const riser = cb.rows ? [...cb.rows].filter((r) => r.is_other !== true && r.warehouse_id != null).sort((a, b) => (usd(b, "change_usd_list") ?? 0) - (usd(a, "change_usd_list") ?? 0))[0] : null;
  const riserName = riser ? (w.list.find((x) => x.id === String(riser.warehouse_id)) || { name: String(riser.warehouse_id) }).name : null;
  const h = now == null ? missing("The cost of the warehouses", change.why || w.spend.why) : say("Warehouses cost ", B(cash(now)), svc ? changeParts(svc.cur, svc.prev) : [], ...(idle ? ["; ", B(cash(idle)), " of it ran no query"] : []), ".");
  const top = VERDICTS.map(([k, label]) => ({ k, label, ws: w.list.filter((x) => x.verdict === k) })).find((g) => g.ws.length && g.k !== "ok");
  const word: Record<string, string> = { idle: "run idle", memory: "spill to disk: a larger size gives more memory", full: "are full at peak", locks: "wait on locked tables", size: "have the wrong size", unknown: "have settings this role cannot see" };
  return (
    <MainTab p={p} h={h} loading={loading} ids={IDS} topic={TOPIC}
      facts={<>
        <Fact k={`Change on the ${datesOf(p.meta, p.filters.window).days} days before`} v={svc ? `${svc.delta >= 0 ? "+" : "−"}${cash(Math.abs(svc.delta))}` : money(null, change.why)} n={riser && (usd(riser, "change_usd_list") ?? 0) > 0 ? `most on warehouse ${riserName}, +${cash(usd(riser, "change_usd_list")!)}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "rise" })} />
        <Fact k="Ran with no query" v={w.idle.rows ? `${fmtInt(idleW.length)} of ${fmtInt(w.list.length)}` : money(null, w.idle.why)} n={idle != null ? `warehouses; ${cash(idle)}` : "warehouses"} onClick={() => p.goTo({ tab: TOPIC, subtab: "idle" })} />
        <Fact k="No limit that stops spending" v={lim.noStop.n != null ? n1(lim.noStop.n, "warehouse") : money(null, lim.noStop.usd.why)} n={lim.noStop.usd.value != null ? `${cash(lim.noStop.usd.value)} spend` : "see Settings"} onClick={() => p.goTo({ tab: TOPIC, subtab: "set" })} />
      </>}
      title={!w.list.length ? "No warehouse to judge" : top ? `${n1(top.ws.length, "warehouse")} ${word[top.k]}` : "No warehouse has a problem the checks see"} of="Each warehouse is listed once, at its first problem in the order shown. Metered compute, cloud services apart."
      go={<GoPart p={p} topic={TOPIC} part="all">{`All ${fmtInt(w.list.length)}, with settings`}</GoPart>}
      picture={w.list.length ? <Verdicts p={p} list={w.list} priced={w.priced} /> : <Gone title="Warehouses are not shown" why={w.idle.why} />} />
  );
}

function All(p: ScreenProps) {
  const w = useWh(p);
  const label = Object.fromEntries(VERDICTS);
  return (
    <SubTab p={p} title={w.loading ? "…" : `${fmtInt(w.list.length)} warehouses, ${fmtInt(w.list.filter((x) => x.verdict !== "ok" && x.verdict !== "unknown").length)} with a problem`}>
      <section className="k-sec">{w.loading ? <LoadingRows rows={6} /> : (
        <CxTable ariaLabel="All warehouses" noun="warehouses" n={60} minWidth={1240} cols={[{ label: "Warehouse" }, { label: "First problem" }, { label: "Size" }, { label: "Spend", num: true }, { label: "Ran no query", num: true }, { label: "Idle share", num: true }, { label: "Waited, full", num: true }, { label: "Waited, locks", num: true }, { label: "Run time that spills", num: true }, { label: "To local disk", num: true }, { label: "To slow disk", num: true }, { label: "Queries", num: true }, { label: "Stops after", num: true }]}
          rows={w.list.map((x) => ({ key: x.id, onOpen: () => DrawerBus.open({ id: "sf_wh_idle_minutes", col: "warehouse_id", val: x.id, label: x.name } as any), cells: [
            <ObjectLink kind="warehouse" name={x.name} id={x.name} goTo={p.goTo} />, label[x.verdict], x.size || "–", x.usd == null ? "–" : cash(x.usd), x.idle == null ? "–" : cash(x.idle), x.idlePct == null ? "–" : pct(x.idlePct),
            x.waitH == null ? "–" : hrs(x.waitH), x.lockH == null ? "–" : hrs(x.lockH), x.spillPct == null ? "–" : pct(x.spillPct), x.localGb == null ? "–" : gb(x.localGb), x.spillGb == null ? "–" : gb(x.spillGb), x.queries == null ? "–" : fmtInt(x.queries), x.stopMin == null ? "–" : hrs(x.stopMin / 60)] }))} foot="Spills to disk: queries needed more memory than this size gives and wrote to disk. They are slower but do not fail. Slow disk is remote storage, the slowest. – is not recorded for that warehouse." />)}
      </section>
    </SubTab>
  );
}

const ALSO = ["blocked_s", "queued_overload_s", "queued_provisioning_s", "compilation_s", "bytes_spilled_local", "bytes_spilled_remote", "failed_queries"];
const ROWS: [string, string, (v: number) => string][] = [["blocked_s", "Lock", (v) => hrs(v / 3600)], ["queued_overload_s", "Full", (v) => hrs(v / 3600)], ["queued_provisioning_s", "Start", (v) => hrs(v / 3600)], ["compilation_s", "Compile", (v) => hrs(v / 3600)],
  ["bytes_spilled_local", "Local disk", (v) => gb(v / 1024 ** 3)], ["bytes_spilled_remote", "Slow disk", (v) => gb(v / 1024 ** 3)], ["failed_queries", "Failed", (v) => fmtInt(v)]];
function Load(p: ScreenProps) {
  const f = p.filters, by = p.findingsById;
  const day = useAgg("sf_qry_daily_by_warehouse", f, by, ["usage_date"], "queries", ALSO), wh = useAgg("sf_qry_daily_by_warehouse", f, by, ["warehouse_name"], "queries", ALSO);
  const money_ = useAgg("sf_wh_state_daily", f, by, ["usage_date"], "est_compute_usd_list");
  if (day.loading || wh.loading || money_.loading) return <SubTab p={p} title="…"><LoadingRows rows={8} /></SubTab>;
  if (!day.groups || !wh.groups) return <SubTab p={p} title="Waits, spill and cache are not shown"><Gone title="Not shown" why={day.why} /></SubTab>;
  const at = (g: Row, k: string) => (k === "queries" ? numOrZero(g.value) : numOrZero(g.also && g.also[k]));
  const days = windowDayList(p.meta, f.window, day.groups.map((g) => String(g.key[0]).slice(0, 10)));
  const byDay = new Map(day.groups.map((g) => [String(g.key[0]).slice(0, 10), g])), usdDay = new Map((money_.groups || []).map((g) => [String(g.key[0]).slice(0, 10), numOrZero(g.value) * (1 - money_.disc)]));
  const strip = (label: string, v: (d: string) => number | null, fmt: (v: number) => string) => {
    const pts = days.map((d) => ({ day: d, value: v(d) }));
    return [<b key={label}>{label}</b>, <Spark key={`${label}s`} days={pts} fmt={fmt} />, <span key={`${label}t`} className="k-num k-r">{fmt(pts.reduce((a, x) => a + (x.value || 0), 0))}</span>];
  };
  const wait = (g: Row) => at(g, "blocked_s") + at(g, "queued_overload_s") + at(g, "queued_provisioning_s");
  const list = [...wh.groups].sort((a, b) => wait(b) - wait(a)), tot = list.reduce((a, g) => a + wait(g), 0) / 3600, first = list[0];
  const max = Object.fromEntries(["queries", ...ALSO].map((k) => [k, Math.max(1e-9, ...list.map((g) => at(g, k)))]));
  const shade = (g: Row, k: string, t: string) => { const s = at(g, k) / max[k]; return <span className={s > 0.6 ? "k-tk-hot k-3" : s > 0.25 ? "k-tk-hot k-2" : s > 0.05 ? "k-tk-hot k-1" : undefined}>{t}</span>; };
  return (
    <SubTab p={p} title={tot > 0 && first ? `Queries waited ${hrs(tot)}: ${hrs(wait(first) / 3600)} of it on ${first.key[0]}` : "No query waited"}>
      <Section title="The whole account, day by day" of="Each row has its own scale: compare days, not rows. Compile is work, never added to waiting.">
        <div className="k-tk-strip">
          {money_.groups && !money_.unpriced && strip("Spend", (d) => usdDay.get(d) ?? null, cash)}
          {strip("Queries", (d) => (byDay.has(d) ? at(byDay.get(d)!, "queries") : null), fmtInt)}
          {ROWS.map(([k, label, fmt]) => strip(label, (d) => (byDay.has(d) ? at(byDay.get(d)!, k) : null), fmt))}
        </div>
        <p className="k-xs k-mut k-basisfoot">{days.length ? `${fmtDayShort(days[0])} to ${fmtDayShort(days[days.length - 1])}` : ""}</p>
      </Section>
      <Section title="By warehouse, longest waits first" of="Darker is more in its own column">
        <CxTable ariaLabel="Waits, spill and failures by warehouse" noun="warehouses" n={60} minWidth={1000} cols={[{ label: "Warehouse" }, { label: "Queries", num: true }, ...ROWS.map(([, l]) => ({ label: l, num: true }))]}
          rows={list.map((g) => ({ key: String(g.key[0]), onOpen: () => DrawerBus.open({ id: "sf_qry_daily_by_warehouse", col: "warehouse_name", val: String(g.key[0]) } as any), cells: [
            <ObjectLink kind="warehouse" name={String(g.key[0])} id={String(g.key[0])} goTo={p.goTo} />, shade(g, "queries", fmtInt(at(g, "queries"))), ...ROWS.map(([k, , fmt]) => shade(g, k, fmt(at(g, k))))] }))}
          foot="Lock: another statement holds the table. Full: no free slot. Start: the warehouse was starting. Slow disk: data that did not fit in memory or on local disk." />
      </Section>
    </SubTab>
  );
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const idlePart = tab("idle", "Why idle", IDLE);
function Idle(p: ScreenProps) {
  const a = useAgg("sf_cost_warehouse_idle_credits_daily", p.filters, p.findingsById, ["day_of_week", "hour_of_day"], "est_idle_context_usd_list");
  const at = new Map((a.groups || []).map((g) => [`${g.key[0]}|${g.key[1]}`, numOrZero(g.value) * (1 - a.disc)]));
  const dows = [...new Set((a.groups || []).map((g) => String(g.key[0])))].sort((x, y) => Number(x) - Number(y));
  return (
    <>
      <idlePart.View {...p} />
      {a.groups && !a.unpriced && dows.length > 0 && (
        <Section title="When warehouses run with no query" of="by weekday and hour, UTC">
          <HeatGrid rows={dows.map((d) => ({ key: d, label: DOW[Number(d) % 7] || d }))} cols={Array.from({ length: 24 }, (_, i) => ({ key: String(i), label: String(i) }))}
            value={(r, c) => at.get(`${r}|${c}`) ?? null} fmt={cash} unit="idle spend" label="Idle spend by weekday and hour" />
        </Section>
      )}
    </>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [
    { key: "main", label: "Overview", View: Main }, { key: "load", label: "Waits, spill, cache", View: Load }, { key: "all", label: "All warehouses", View: All },
    tab("mem", "Spill & failures", MEM), tab("rise", "What raised it", RISE), { key: "idle", label: "Why idle", View: Idle }, tab("save", "Savings", SAVE),
    tab("set", "Settings", SET), tab("starts", "Starts & hours", STARTS), tab("size", "Clusters & type", SIZE), checksPart(TOPIC, IDS),
  ],
  replaces: { "warehouses.summary": "main", "warehouses.idle": "idle", "warehouses.sizing": "size", "warehouses.load": "load" },
};
