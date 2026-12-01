// web/src/screens/compute-warehouses.screen.tsx -- Compute > Warehouses: one verdict per warehouse on one spend scale, then waits, spill
// and cache in one view, the memory, the rise, why they stay awake, the sizes and the settings, each from its own check.
import { fmtInt } from "../format";
import { CxBars, CxTable } from "../components/cx";
import { openProfile } from "../components/profile";
import { DrawerBus } from "../components/drawer";
import { HeatGrid, Spark, SparkDates } from "../components/pics";
import { LoadingRows, ObjectLink } from "../components/kit";
import { numOrZero } from "../components/hooks";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { datesOf, useAgg, useChange, useLimits, useSrc, windowDayList } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, cash, changeParts, checksPart, desc, gb, hrs, idsOf, n1, pct, say, sumOf, tab, totalOf, usd, secs } from "./topic_kit";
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
    title: (rows) => { const w = worst(rows, "remote_spill_gb"), t = sumOf(rows, (r) => Number(r.remote_spill_gb)); return t ? `${w.warehouse_name} sent ${gb(numOrZero(w.remote_spill_gb))} of the ${gb(t)} written to slow disk` : null; } },
];
const RISE: Block[] = [
  { id: "cost_chargeback_by_warehouse", noun: ["warehouse", "warehouses"], sort: "change_usd_list", keep: (r) => r.warehouse_id != null && r.is_other !== true, cols: [WID, { k: "usd_list", label: "Spend" }, { k: "prev_usd_list", label: "Before" }, { k: "change_usd_list", label: "Change" }, { k: "change_pct", label: "Change" , kind: "pct" }, { k: "queries", label: "Queries" }, { k: "usd_per_1000_queries", label: "Per 1,000 queries" }, { k: "billed_hours", label: "Billed hours", kind: "int" }],
    title: (rows) => { const w = [...rows].sort((a, b) => (usd(b, "change_usd_list") ?? 0) - (usd(a, "change_usd_list") ?? 0))[0], d = w && usd(w, "change_usd_list"); return d && d > 0 ? `The largest rise is ${cash(d)}: one warehouse went from ${cash(usd(w, "prev_usd_list") ?? 0)} to ${cash(usd(w, "usd_list") ?? 0)}` : "No warehouse costs more than before"; } },
  { id: "sf_wh_spend_monthly", noun: ["month of a warehouse", "months of a warehouse"], sort: "month_start", cols: [{ k: "month_start", label: "Month", kind: "day" }, W, { k: "usd_list", label: "Spend" }, { k: "credits_billed", label: "Credits" }, { k: "days_captured", label: "Days" }, { k: "is_partial_month", label: "Partial" }] },
];
const CACHE_WORD: Record<string, string> = { not_used: "cache not used: stop sooner", idle_costs_more: "idle costs more than reading again: keep the stop time short", worth_keeping: "cache worth keeping: a longer stop time pays", used_cost_unknown: "cache used, worth not measured", too_little_data: "too little data" };
const HINT_WORD: Record<string, string> = { group_runs: "group the runs", share_warehouse: "try one shared warehouse", cache_used: "cache is used", little_reuse: "little reuse" };
const ofBytes = (n: string, v: string) => (r: Row) => (numOrZero(r[n]) ? `${pct(numOrZero(r[v]))} of bytes (${n1(numOrZero(r[n]), "query", "queries")})` : "–");
const nowOf = (r: Row) => usd(r, "est_idle_now_usd_list")! + usd(r, "est_reread_usd_list")!;
/** Warehouses whose cache was judged: what idle costs at their setting against reading the data again. */
export const CACHE: Block = { id: "sf_wh_auto_suspend_tuning", noun: ["warehouse", "warehouses"], sort: "est_idle_now_usd_list",
  about: "Does keeping a warehouse on between queries pay for itself through its cache? A running warehouse keeps the data it read on local disk; a stop empties it, so the next queries read from storage again and run a little longer. For each warehouse: how much of what the first 3 queries after a pause read came from that cache, by how long the pause was, how much longer the same query runs after a stop, and what staying on costs against reading again. If idle costs more, keep the stop time short: the cache is no reason to stay on. Waiting for a restart can still be one; the time people wait is not priced.",
  title: (rows) => { if (!rows.some((r) => "cache_verdict" in r)) return "What the cache is worth is not in this export: run a new one"; const t = rows.filter((r) => (r.cache_verdict === "not_used" || r.cache_verdict === "idle_costs_more") && r.recommended_auto_suspend_s != null), k = rows.filter((r) => r.cache_verdict === "worth_keeping" && numOrZero(r.auto_suspend_s) > 0 && numOrZero(r.auto_suspend_s) < numOrZero(r.target_auto_suspend_s)); return `${n1(t.length, "warehouse")} kept on without enough use of the cache${k.length ? `; ${fmtInt(k.length)} worth a longer stop time` : ""}`; },
  pic: (rows, _s, p) => { const t = rows.filter((r) => ["est_idle_now_usd_list", "est_reread_usd_list", "est_idle_60s_usd_list", "est_reread_60s_usd_list"].every((k) => usd(r, k) != null)).sort((a, b) => nowOf(b) - nowOf(a)).slice(0, 8); return t.length ? <div className="k-mb"><h3 className="k-tk-h3">Idle plus reading again: at the setting now, against 60 s</h3><CxBars ariaLabel="Idle cost by warehouse" layout="grid" labelWidth={260} items={t.map((r) => ({ key: String(r.warehouse_id), label: String(r.warehouse_name), value: nowOf(r), valueText: cash(nowOf(r)), share: `now; ${cash(usd(r, "est_idle_60s_usd_list")! + usd(r, "est_reread_60s_usd_list")!)} at 60 s`, onClick: () => openProfile(p.goTo, "warehouse", String(r.warehouse_id)) }))} /></div> : null; },
  cols: [W, { k: "cache_verdict", label: "Verdict", width: "minmax(150px, 1.2fr)", help: "Whether staying on for the cache pays: what idle costs at the setting, against the extra reading after a stop.", render: (r) => ("cache_verdict" in r ? CACHE_WORD[String(r.cache_verdict)] || "not judged" : "not in this export") }, { k: "auto_suspend_s", label: "Stops after", help: "The auto-suspend setting now: how long it stays on after the last query." }, { k: "target_auto_suspend_s", label: "Costs least at", help: "The auto-suspend setting with the lowest idle plus reading-again cost, of now, 60 s, 2, 5 and 10 min." }, { k: "on_queries_lt1m", label: "From cache, pause under 1 min", help: "After a pause under 1 min, while it stayed on: the share of bytes the first 3 queries read from the warehouse cache, and how many queries.", render: ofBytes("on_queries_lt1m", "on_cache_pct_lt1m") }, { k: "on_queries_1_5m", label: "1–5 min", help: "The same after a pause of 1 to 5 min while it stayed on.", render: ofBytes("on_queries_1_5m", "on_cache_pct_1_5m") }, { k: "on_queries_5_10m", label: "5–10 min", help: "The same after a pause of 5 to 10 min while it stayed on.", render: ofBytes("on_queries_5_10m", "on_cache_pct_5_10m") }, { k: "on_queries_over10m", label: "Over 10 min", help: "The same after a pause over 10 min while it stayed on.", render: ofBytes("on_queries_over10m", "on_cache_pct_over10m") }, { k: "off_queries", label: "After it stopped", help: "The same after it stopped and started again. Some can still come from cache when it restarts on the same machines.", render: ofBytes("off_queries", "off_cache_pct") }, { k: "extra_s_per_cold_run", label: "Cold run takes longer", help: "How much longer the same query pattern runs right after a stop than when the warehouse was on.", render: (r) => (r.extra_s_per_cold_run == null ? "–" : secs(numOrZero(r.extra_s_per_cold_run))) }, { k: "compared_patterns", label: "Patterns compared", help: "Query patterns that ran at least 5 times both right after a stop and while on, the base of the two columns beside it." }, { k: "extra_gb_per_cold_run", label: "And reads more, GB", help: "How much more the same query pattern reads from storage right after a stop." }, { k: "est_idle_now_usd_list", label: "Idle now", help: "Idle cost at the setting now: billed time with no query." }, { k: "est_idle_60s_usd_list", label: "Idle at 60 s", help: "Idle cost if it stopped after 60 s." }, { k: "est_reread_usd_list", label: "Read again now", help: "The extra running after stops at the setting now, priced: the cold-run time once per stop." }, { k: "est_reread_60s_usd_list", label: "Read again at 60 s", help: "The same if it stopped after 60 s, which means more stops." }] };
export const CACHE_T: Block = { id: "sf_wh_cache_tables", noun: ["table of a warehouse", "tables of a warehouse"], sort: "reads_again_after_suspend", n: 25, keyCol: "table_fqn",
  about: "Tables that many queries of a warehouse read, whatever the query, and whether the cache helps. The same table is not the same part of it, so this explains the verdict above and does not decide it. Figures are of whole queries; do not add them.",
  title: (rows) => { const g = rows.filter((r) => r.hint === "group_runs"), w = worst(rows, "reads_again_after_suspend"); return g.length ? `${w.table_fqn} is read again after a stop most: ${fmtInt(numOrZero(w.reads_again_after_suspend))} times on ${w.warehouse_name}` : "No table is read again right after its warehouse stopped"; },
  cols: [W, { k: "table_fqn", label: "Table", link: "table", width: "minmax(200px, 2fr)" }, { k: "hint", label: "To look at", render: (r) => HINT_WORD[String(r.hint)] || String(r.hint) }, { k: "reads", label: "Queries" }, { k: "query_patterns", label: "Different" }, { k: "users", label: "Users" }, { k: "median_gap_min", label: "Typical gap", kind: "min" }, { k: "near_pct", label: "Within 10 min" }, { k: "cache_pct", label: "From cache" }, { k: "reads_again_after_suspend", label: "Again after a stop" }, { k: "other_warehouses", label: "Other warehouses" }] };
const CYCLE_WORD: Record<string, string> = { use_other: "run it on another warehouse", combine_runs: "combine its runs", test_adaptive: "test as adaptive", fits: "fits as it is", not_judged: "not judged" };
export const CYCLE: Block = { id: "sf_wh_auto_suspend_tuning", noun: ["warehouse", "warehouses"], sort: "est_cycle_idle_usd_list", keep: (r) => r.cycle_verdict != null,
  about: "Warehouses that work in short bursts and are billed for the pause after each one, up to their auto-suspend. A job that runs 10 seconds every 2 minutes on a 60 s setting pays 60 idle seconds each time. The way out: another warehouse that runs at the same times, fewer or chained runs, or adaptive, billed per query. The idle spend is part of the idle figure on this page, not an extra saving, and not all of it would go.",
  title: (rows) => { const t = rows.filter((r) => ["use_other", "combine_runs", "test_adaptive"].includes(String(r.cycle_verdict))), m = sumOf(t, (r) => usd(r, "est_cycle_idle_usd_list")); return t.length ? `${n1(t.length, "warehouse")} pay${t.length === 1 ? "s" : ""} for the time between short bursts${m != null ? `: ${cash(m)} of the idle spend` : ""}` : "No warehouse pays much between short bursts"; },
  pic: (rows, _s, p) => { const t = rows.filter((r) => r.cycle_verdict !== "fits" && r.cycle_verdict !== "not_judged" && usd(r, "est_cycle_idle_usd_list") != null).sort(desc("est_cycle_idle_usd_list")).slice(0, 8); return t.length ? <div className="k-mb"><h3 className="k-tk-h3">Idle spend between bursts (part of the idle spend)</h3><CxBars ariaLabel="Idle spend between bursts by warehouse" layout="grid" labelWidth={260} items={t.map((r) => ({ key: String(r.warehouse_id), label: String(r.warehouse_name), value: usd(r, "est_cycle_idle_usd_list")!, valueText: cash(usd(r, "est_cycle_idle_usd_list")!), share: `${secs(numOrZero(r.median_busy_s))} of work every ${secs(numOrZero(r.median_cycle_s))}`, onClick: () => openProfile(p.goTo, "warehouse", String(r.warehouse_id)) }))} /></div> : null; },
  cols: [W, { k: "est_cycle_idle_usd_list", label: "Idle spend" }, { k: "ways", label: "Ways out", width: "minmax(260px, 2.4fr)", render: (r) => String(r.ways ?? CYCLE_WORD[String(r.cycle_verdict)] ?? r.cycle_verdict ?? "–") }, { k: "warehouse_size", label: "Size", width: "90px" }, { k: "auto_suspend_s", label: "Stops after" }, { k: "bursts_per_day", label: "Bursts a day" }, { k: "median_cycle_s", label: "One every" }, { k: "median_busy_s", label: "Works" }, { k: "median_pause_s", label: "Then pauses" }, { k: "pause_pct", label: "Paid for pauses" }, { k: "opener_user_name", label: "Opened most by", link: "user" }, { k: "opener_hash", label: "Pattern", link: "query", width: "minmax(160px, 1.6fr)" }, { k: "host_name", label: "Runs at the same time", link: "warehouse" }] };
const TOGETHER: Block = { id: "sf_wh_consolidation_candidates", noun: ["warehouse", "warehouses"], sort: "est_saving_usd_list",
  title: (rows) => { const t = rows.filter((r) => numOrZero(r.shared_hours) > 0); return t.length ? `${n1(t.length, "warehouse")} ran lightly loaded at the same hours as another of the same size` : "No two warehouses of the same size were lightly loaded at the same hours"; },
  cols: [W, { k: "warehouse_size", label: "Size" }, { k: "partners", label: "Could share with", width: "minmax(220px, 2fr)" }, { k: "shared_hours", label: "Hours together" }, { k: "max_warehouses_together", label: "At once, most" }, { k: "est_saving_usd_list", label: "Saving" }] };
export const IDLE: Block[] = [
  { id: "sf_wh_keepalive_pollers", noun: ["warehouse", "warehouses"], sort: "est_idle_context_usd_list", cols: [W, { k: "top_poll_user_name", label: "Who keeps it awake", link: "user" }, { k: "top_poll_type", label: "Repeats a", help: "The kind of statement that runs again and again, the most frequent one." }, { k: "top_poll_every_s", label: "Runs every", help: "The typical time between two runs of it." }, { k: "auto_suspend_s", label: "Stops after", help: "The auto-suspend setting: how long the warehouse waits without a query before it stops." }, { k: "up_hours_now", label: "Up now", help: "Hours the warehouse was up in this period." }, { k: "up_hours_without_polls", label: "Up without it", help: "Hours it would have been up if these repeated queries had not run." }, { k: "keepalive_hours", label: "Kept awake", help: "Hours the repeated queries added. Never more than the hours it was idle, so it can be less than the difference of the two columns before it." }, { k: "est_idle_context_usd_list", label: "Cost of that", help: "The price of those hours, part of what the warehouse cost while idle. Never added to it." }],
    about: "Which repeated small queries keep a warehouse from stopping. The same short query comes again before the warehouse would suspend, so it stays up and is billed. A query that is real work, such as a dashboard that refreshes each minute, is listed too: check who sends it before you stop it.",
    title: (rows) => { const w = worst(rows, "keepalive_hours"); return numOrZero(w.keepalive_hours) > 0 ? `${w.warehouse_name} is up ${hrs(numOrZero(w.up_hours_now))}; without its repeated small query it would be up ${hrs(numOrZero(w.up_hours_without_polls))}` : null; } },
  { id: "sf_wh_auto_suspend_tuning", noun: ["warehouse", "warehouses"], sort: "idle_min_now", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "auto_suspend_s", label: "Stops after" }, { k: "idle_min_now", label: "Idle now" , kind: "min" }, { k: "idle_min_60s", label: "Idle at 60 s", kind: "min" }, { k: "idle_min_120s", label: "At 120 s", kind: "min" }, { k: "idle_min_300s", label: "At 300 s", kind: "min" }, { k: "idle_min_600s", label: "At 600 s", kind: "min" }, { k: "median_gap_s", label: "Typical gap" }, { k: "est_saving_usd_list", label: "Saving" }] },
  { id: "sf_wh_idle_minutes", noun: ["warehouse", "warehouses"], sort: "est_wasted_usd_list", cols: [WID, { k: "warehouse_size", label: "Size" }, { k: "up_minutes", label: "Up", kind: "min" }, { k: "busy_minutes", label: "Busy", kind: "min" }, { k: "idle_minutes", label: "Idle", kind: "min" }, { k: "idle_share_pct", label: "Idle share" }, { k: "resumes", label: "Starts" }, { k: "est_usd_list", label: "Spend" }, { k: "est_wasted_usd_list", label: "Ran no query" }, { k: "waste_reason", label: "Why" }] },
];
export const SAVE: Block[] = [
  { id: "sf_wh_oversized", noun: ["warehouse", "warehouses"], sort: "est_saving_usd_list", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "suggested_size", label: "Next size" }, { k: "small_query_pct", label: "Small queries" }, { k: "p90_exec_s", label: "Slow runs (p90)" }, { k: "p90_scan_gb", label: "Read (p90)" }, { k: "spill_reason", label: "Spill" }, { k: "est_compute_usd_list", label: "Spend" }, { k: "est_saving_usd_list", label: "Saving" }],
    title: (rows) => { const f = rows.filter((r) => r.status === "CRITICAL" || r.status === "WARN"); return f.length ? `${n1(f.length, "warehouse")} could run one size smaller` : null; } },
  { id: "sf_wh_consolidation_candidates", noun: ["warehouse", "warehouses"], sort: "est_saving_usd_list", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "partners", label: "Could share with" }, { k: "shared_hours", label: "Hours together" }, { k: "est_saving_usd_list", label: "Saving" }] },
  { id: "sf_wh_resize_left_upsized", noun: ["warehouse", "warehouses"], keyCol: "warehouse", sort: "est_saving_usd_list", cols: [{ k: "warehouse", label: "Warehouse" }, { k: "baseline_size", label: "Was" }, { k: "current_size", label: "Is" }, { k: "current_size_since", label: "Since", kind: "day" }, { k: "resized_by", label: "By", link: "user" }, { k: "est_saving_usd_list", label: "Saving" }] },
  { id: "sf_wh_snowpark_optimized_fit", noun: ["warehouse", "warehouses"], sort: "est_saving_usd_list", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "rate_multiplier", label: "Rate", kind: "x" }, { k: "call_exec_pct", label: "Procedure time" }, { k: "spill_exec_pct", label: "Spilling time" }, { k: "verdict", label: "Verdict" }, { k: "est_saving_usd_list", label: "Saving" }] },
];
const SET: Block[] = [
  { id: "sf_wh_config_posture", noun: ["warehouse", "warehouses"], cols: [W, { k: "warehouse_size", label: "Size" }, { k: "min_clusters", label: "Clusters, least" }, { k: "max_clusters", label: "Most" }, { k: "auto_stop_minutes", label: "Stops after", kind: "min" }, { k: "created_by", label: "Made by", link: "role" }, { k: "change_time", label: "Changed", kind: "day" }, { k: "reasons", label: "What is wrong" }] },
  { id: "sf_cost_resource_monitor_coverage", noun: ["warehouse", "warehouses"], sort: "est_window_usd_list", cols: [W, { k: "monitor_name", label: "Monitor" }, { k: "monitor_level", label: "On" }, { k: "credit_quota", label: "Credits allowed" }, { k: "used_pct", label: "Used" }, { k: "notify_at", label: "Warns at %" }, { k: "suspend_at", label: "Stops at %" }, { k: "est_window_usd_list", label: "Spend" }],
    title: (rows) => { const f = rows.filter((r) => r.has_suspend !== true && (r.status === "CRITICAL" || r.status === "WARN")), m = sumOf(f, (r) => usd(r, "est_window_usd_list")); return f.length ? `No limit stops ${n1(f.length, "warehouse")}${m != null ? `, ${cash(m)} of spend` : ""}` : null; } },
  { id: "sf_wh_config_current", noun: ["warehouse", "warehouses"], cols: [W, { k: "warehouse_type", label: "Type" }, { k: "warehouse_generation", label: "Generation" }, { k: "warehouse_size", label: "Size" }, { k: "credits_per_hour", label: "Credits an hour" }, { k: "min_clusters", label: "Clusters, least" }, { k: "max_clusters", label: "Most" }, { k: "auto_stop_minutes", label: "Stops after", kind: "min" }, { k: "delete_time", label: "Dropped", kind: "day" }] },
];
/** The share of each warehouse's starts that its main pattern makes. */
const startedBy = (r: Row) => (r.user_name ? String(r.user_name) : "not recorded");
const STARTED: Block = { id: "sf_wh_started_by", noun: ["pattern", "patterns"], sort: "starts", n: 25, keyCol: "query_parameterized_hash",
  cols: [W, { k: "user_name", label: "Started by", link: "user" }, { k: "query_parameterized_hash", label: "Query pattern", link: "query", width: "minmax(200px, 2fr)" }, { k: "query_type", label: "Kind" }, { k: "starts", label: "Starts" }, { k: "start_share_pct", label: "Of its starts" }, { k: "starts_per_day", label: "A day" }, { k: "short_runs", label: "Up under a minute" }, { k: "up_minutes", label: "Up after", kind: "min" }, { k: "wait_p50_s", label: "Query waited" }, { k: "last_start", label: "Last start" }],
  pic: (rows, _s, p) => <div className="k-mb"><h3 className="k-tk-h3">The patterns that start a warehouse most</h3><CxBars ariaLabel="Starts by user and warehouse" layout="grid" labelWidth={380} items={[...rows].sort(desc("starts")).slice(0, 10).map((r, i) => ({ key: String(i), label: `${startedBy(r)} on ${r.warehouse_name}`, value: numOrZero(r.starts), valueText: fmtInt(numOrZero(r.starts)), share: `${pct(numOrZero(r.start_share_pct))} of its starts${numOrZero(r.short_runs) ? `, ${fmtInt(numOrZero(r.short_runs))} up under a minute` : ""}`, onClick: () => openProfile(p.goTo, "warehouse", String(r.warehouse_id)) }))} /></div>,
  title: (rows) => { const w = worst(rows, "starts"); return `${startedBy(w)} started ${w.warehouse_name} ${fmtInt(numOrZero(w.starts))} of its ${fmtInt(numOrZero(w.warehouse_starts))} times with one query pattern`; } };
const STARTS: Block[] = [
  STARTED,
  { id: "sf_wh_starts_resumes", noun: ["warehouse", "warehouses"], sort: "resumes", cols: [W, { k: "resumes", label: "Starts" }, { k: "resumes_per_day", label: "A day" }, { k: "auto_resumes", label: "By a query" }, { k: "manual_resumes", label: "By hand" }, { k: "monitor_suspends", label: "Stopped by a limit" }, { k: "queries_waiting_provisioning", label: "Queries that waited" }, { k: "provisioning_wait_s", label: "Waited" }, { k: "provisioning_p95_s", label: "Slow starts (p95)" }, { k: "last_resume_time", label: "Last start", kind: "day" }],
    title: (rows) => { const w = worst(rows, "resumes"); return `${w.warehouse_name} started most often: ${fmtInt(numOrZero(w.resumes))} times`; } },
  { id: "sf_wh_auto_suspend_tuning", noun: ["warehouse", "warehouses"], sort: "short_runs", keep: (r) => Number(r.short_runs) > 0, cols: [W, { k: "runs", label: "Runs" }, { k: "short_runs", label: "Under a minute" }, { k: "short_run_pct", label: "Share" }, { k: "median_short_run_s", label: "Typical short run" }, { k: "by_auto", label: "Stopped itself" }, { k: "by_manual", label: "Stopped by hand" }, { k: "top_suspend_user_name", label: "Who stops it", link: "user" }, { k: "est_minimum_usd_list", label: "Idle spend" }] },
  { id: "sf_wh_run_intervals", noun: ["run", "runs"], sort: "started_at", cols: [W, { k: "started_at", label: "Started", kind: "text" }, { k: "stopped_at", label: "Stopped", kind: "text" }, { k: "minutes", label: "Up", kind: "min" }, { k: "started_by", label: "Started by" }, { k: "stopped_by", label: "Stopped by" }, { k: "still_running", label: "Still running" }] },
  { id: "sf_wh_last_activity", noun: ["warehouse", "warehouses"], sort: "days_since_activity", cols: [W, { k: "size", label: "Size" }, { k: "state", label: "State" }, { k: "last_query_time", label: "Last query", kind: "day" }, { k: "days_since_activity", label: "Days since" }, { k: "activity_band", label: "Use" }, { k: "credits_last_30d", label: "Credits, 30 days" }, { k: "finding", label: "To know" }] },
];
const VERDICT_WORD: Record<string, string> = { test_adaptive: "test as adaptive", fits_now: "fits as it is", small: "too small to matter", cannot_convert: "cannot be converted", already_adaptive: "already adaptive" };
const ADAPT: Block = { id: "sf_wh_adaptive_fit", noun: ["warehouse", "warehouses"], sort: "compute_credits",
  pic: (rows, _s, p) => { const t = rows.filter((r) => r.verdict === "test_adaptive" && usd(r, "est_compute_usd_list") != null); return t.length ? <div className="k-mb"><h3 className="k-tk-h3">Worth a test, by spend (not a saving)</h3><CxBars ariaLabel="Warehouses worth a test as adaptive" layout="grid" labelWidth={260} items={[...t].sort(desc("est_compute_usd_list")).slice(0, 8).map((r) => ({ key: String(r.warehouse_id), label: String(r.warehouse_name), value: usd(r, "est_compute_usd_list")!, valueText: cash(usd(r, "est_compute_usd_list")!), share: `${fmtInt(numOrZero(r.signs))} signs`, onClick: () => openProfile(p.goTo, "warehouse", String(r.warehouse_name)) }))} /></div> : null; },
  cols: [W, { k: "verdict", label: "Verdict", width: "minmax(120px, 1fr)", render: (r) => VERDICT_WORD[String(r.verdict)] || String(r.verdict) }, { k: "reasons", label: "Why", width: "minmax(220px, 2.4fr)", render: (r) => String(r.why_not || r.reasons || "no sign") }, { k: "warehouse_size", label: "Size" }, { k: "max_clusters", label: "Clusters, most" }, { k: "est_compute_usd_list", label: "Spend" }, { k: "idle_pct", label: "Idle" }, { k: "queued_hours", label: "Waited, hours" }, { k: "small_query_pct", label: "Small queries" }, { k: "spilling_query_pct", label: "That spill" }, { k: "convert_sql", label: "To test", width: "minmax(220px, 2fr)" }],
  title: (rows) => { const t = rows.filter((r) => r.verdict === "test_adaptive"), m = sumOf(t, (r) => usd(r, "est_compute_usd_list")); return t.length ? `${n1(t.length, "warehouse")} worth testing as adaptive${m != null ? `, ${cash(m)} of spend (not a saving)` : ""}` : "No warehouse shows two signs for adaptive"; } };
const SIZE: Block[] = [
  ADAPT,
  { id: "sf_wh_multicluster_scaling", noun: ["warehouse", "warehouses"], sort: "queued_hours", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "scaling_policy", label: "Policy" }, { k: "min_clusters", label: "Clusters, least" }, { k: "max_clusters", label: "Most" }, { k: "max_cluster_seen", label: "Seen" }, { k: "extra_cluster_query_pct", label: "On extra clusters" }, { k: "queued_hours", label: "Query-hours queued", help: "Queued queries times the hours they queued. Not the time one query waited." }, { k: "est_compute_usd_list", label: "Spend" }, { k: "scaling_hint", label: "Hint" }] },
  { id: "sf_wh_load_utilization", noun: ["warehouse", "warehouses"], sort: "est_low_load_usd_list", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "billed_hours", label: "Billed hours", kind: "int" }, { k: "avg_load_per_billed_hour", label: "Queries at once" }, { k: "peak_hour_load", label: "Busiest hour" }, { k: "low_load_hours", label: "Hours with low load", kind: "int" }, { k: "est_low_load_usd_list", label: "Spend in them" }, { k: "queued_pct", label: "Queued" }] },
  { id: "sf_wh_gen2_fit", noun: ["warehouse", "warehouses"], cols: [W, { k: "warehouse_size", label: "Size" }, { k: "generation", label: "Generation" }, { k: "dml_exec_pct", label: "Writing time" }, { k: "credits_per_query_change_pct", label: "Credits per query, change" }, { k: "same_shape_exec_change_pct", label: "Same queries, change" }, { k: "verdict", label: "Verdict" }] },
  { id: "sf_wh_query_acceleration_eligible", noun: ["warehouse", "warehouses"], sort: "eligible_hours", cols: [W, { k: "warehouse_size", label: "Size" }, { k: "qas_enabled", label: "Acceleration on" }, { k: "eligible_queries", label: "Could use it" }, { k: "eligible_hours", label: "Their time" }, { k: "eligible_pct", label: "Of its time" }, { k: "suggested_scale_factor", label: "Scale" }] },
  { id: "sf_wh_query_acceleration_spend", noun: ["warehouse", "warehouses"], sort: "est_qas_usd_list", cols: [W, { k: "max_scale_factor", label: "Scale" }, { k: "accelerated_queries", label: "Queries" }, { k: "est_qas_usd_list", label: "Acceleration" }, { k: "est_compute_usd_list", label: "Warehouse" }, { k: "qas_share_pct", label: "Share" }] },
  { id: "sf_wh_adaptive_attribution", noun: ["row", "rows"], sort: "est_usd_list", cols: [W, { k: "row_kind", label: "Row" }, { k: "user_name", label: "User", link: "user" }, { k: "queries", label: "Queries" }, { k: "est_usd_list", label: "Spend" }, { k: "share_pct", label: "Share" }, { k: "reasons", label: "To know" }] },
  { id: "sf_wh_mixed_workload_contention", noun: ["warehouse", "warehouses"], sort: "read_queued_hours", cols: [W, { k: "reads", label: "Reads" }, { k: "read_queued_pct", label: "Queued" }, { k: "queued_pct_pipeline_hours", label: "While loads run" }, { k: "queued_pct_other_hours", label: "At other times" }, { k: "read_queued_hours", label: "Waited" }, { k: "top_pipeline_user_name", label: "Loads of", link: "user" }, { k: "verdict", label: "Verdict" }] },
  { id: "sf_use_query_type_mix", noun: ["warehouse", "warehouses"], sort: "est_attributed_usd_list", cols: [W, { k: "queries", label: "Queries" }, { k: "main_kind", label: "Mostly" }, { k: "read_pct", label: "Reads" }, { k: "dml_pct", label: "Writes" }, { k: "ddl_pct", label: "DDL" }, { k: "metadata_pct", label: "Metadata" }, { k: "est_attributed_usd_list", label: "Spend of queries" }] },
];
const IDS = [...idsOf(IDLE, [CYCLE, CACHE_T], MEM, SAVE, SET, SIZE, STARTS, RISE), "query_warehouse_pressure", "sf_wh_state_daily", "query_cache_coldstart", "sf_cost_warehouse_idle_credits_daily", "sf_qry_daily_by_warehouse"];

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

/** What to do for each problem, and how urgent: money lost or a warehouse that cannot keep up, something to look at, or fine. */
const TODO: Record<string, [string, string]> = {
  idle: ["Stop it sooner, or find what wakes it", "var(--crit)"], memory: ["Tune the query, then one size up", "var(--warn-mark)"], full: ["More clusters, or move a job", "var(--warn-mark)"], locks: ["Find the statement that holds the table", "var(--warn-mark)"],
  size: ["One size down", "var(--warn-mark)"], unknown: ["Let the export role see them", "var(--line-2)"], ok: ["Nothing", "var(--ok)"],
};
/** The problems of the warehouses, one row each: how many, how large, the worst one and what to do. A warehouse is counted once. */
function Verdicts({ p, list, priced }: { p: ScreenProps; list: Wh[]; priced: boolean }) {
  const groups = VERDICTS.map(([k, label]) => ({ k, label, ws: list.filter((w) => w.verdict === k) })).filter((g) => g.ws.length), max = Math.max(1, ...groups.map((g) => g.ws.length));
  const sum = (ws: Wh[], f: (w: Wh) => number | null) => ws.reduce((a, w) => a + (f(w) ?? 0), 0);
  // How large the problem is, what it ranks the warehouses by, and one warehouse's own figure.
  const problem = (k: string, ws: Wh[]): [string, (w: Wh) => number | null, (w: Wh) => string] => {
    switch (k) {
      case "idle": return [`${cash(sum(ws, (w) => w.idle))} paid while no query ran`, (w) => w.idle, (w) => cash(w.idle ?? 0)];
      case "memory": return [`${gb(sum(ws, (w) => w.localGb))} to local disk, ${gb(sum(ws, (w) => w.spillGb))} to slow disk`, (w) => (w.localGb ?? 0) + (w.spillGb ?? 0), (w) => gb((w.localGb ?? 0) + (w.spillGb ?? 0))];
      case "full": return [`queries waited ${hrs(sum(ws, (w) => w.waitH))} for a free slot`, (w) => w.waitH, (w) => hrs(w.waitH ?? 0)];
      case "locks": return [`queries waited ${hrs(sum(ws, (w) => w.lockH))} on locked tables`, (w) => w.lockH, (w) => hrs(w.lockH ?? 0)];
      case "size": return [`${cash(sum(ws, (w) => w.saving))} possible saving`, (w) => w.saving, (w) => cash(w.saving ?? 0)];
      case "unknown": return ["this role cannot see their settings", (w) => w.usd, (w) => (w.usd == null ? "–" : cash(w.usd))];
      default: return ["", (w) => w.usd, (w) => (w.usd == null ? "–" : cash(w.usd))];
    }
  };
  return (
    <CxTable ariaLabel="What is wrong with the warehouses" noun="problems" n={10} minWidth={980} cols={[{ label: "Problem", width: "minmax(150px, 1.1fr)" }, { label: "Warehouses", width: "minmax(150px, 1.2fr)" }, { label: "How large", width: "minmax(210px, 2fr)" }, { label: "Their spend", num: true }, { label: "The largest", width: "minmax(230px, 2fr)" }, { label: "What to do", width: "minmax(170px, 1.6fr)" }]}
      rows={groups.map((g) => {
        const [words, by, own] = problem(g.k, g.ws), [todo, color] = TODO[g.k], top = [...g.ws].sort((a, b) => (by(b) ?? -1) - (by(a) ?? -1)), more = top.length - 3;
        return { key: g.k, cells: [<b key="l">{g.label}</b>, <span key="b" className="k-tk-segbar"><i style={{ width: `${(70 * g.ws.length) / max}%`, background: color }} /><b className="k-num">{fmtInt(g.ws.length)}</b></span>, words || "–",
          priced ? cash(g.ws.reduce((a, w) => a + (w.usd ?? 0), 0)) : "–", <span key="w">{top.slice(0, 3).map((w) => <span key={w.id} style={{ display: "block" }}><ObjectLink kind="warehouse" name={w.name} id={w.name} goTo={p.goTo} /> {own(w)}</span>)}{more > 0 && <button type="button" className="k-textlink" onClick={(e) => { e.stopPropagation(); p.goTo({ tab: TOPIC, subtab: "all" }); }}>{`${fmtInt(more)} more`}</button>}</span>, todo] };
      })} foot="Each warehouse is in one row: its most important problem. Their spend is all of it, not what you would save." />
  );
}

/** Why a warehouse is paid while idle and what to do, from its own settings; null where the checks do not say. */
export function idleWhy(i: { suspend: number | null | undefined; known: boolean; stops: number | null; pollEvery: number | null; pollHours: number | null; idlePct: number | null }): [string, string] {
  if (i.idlePct != null && i.idlePct >= 99.5) return ["it ran, but no query did", "Ask its owner, then switch it off"];
  if (i.pollHours != null && i.pollHours >= 1 && i.pollEvery != null) return [`a small query every ${secs(i.pollEvery)} keeps it on`, "Run that query less often"];
  if (i.known && i.suspend == null) return i.stops ? [`auto-suspend is off, yet it stopped ${n1(i.stops, "time")}`, "Find what stops it, then set 1 min"] : ["auto-suspend is off", "Set auto-suspend to 1 min"];
  if (i.suspend != null && i.suspend > 60) return [`stops only after ${hrs(i.suspend / 3600)} without a query`, "Let it stop after 1 min"];
  return ["many short gaps between queries", "Group the work into fewer runs"];
}
/** The warehouses that cost the most while no query ran: who, how much, why, fix. */
function PaidForNothing({ p }: { p: ScreenProps }) {
  const f = p.filters, by = p.findingsById, idle = useSrc("sf_wh_idle_minutes", f, by), tune = useSrc("sf_wh_auto_suspend_tuning", f, by), poll = useSrc("sf_wh_keepalive_pollers", f, by), w = useWh(p);
  if (idle.loading || tune.loading || poll.loading || w.loading) return <LoadingRows rows={4} />;
  if (!idle.rows) return <Gone title="Idle cost is not shown" why={idle.why} />;
  const m = (s: { rows: Row[] | null }) => new Map((s.rows || []).map((r) => [String(r.warehouse_id), r])), tm = m(tune), pm = new Map((poll.rows || []).map((r) => [String(r.warehouse_id), r]));
  const bad = idle.rows.filter((r) => r.status === "CRITICAL" || r.status === "WARN").sort((a, b) => (usd(b, "est_wasted_usd_list") ?? 0) - (usd(a, "est_wasted_usd_list") ?? 0)), top = bad.slice(0, 5), max = Math.max(1, ...top.map((r) => usd(r, "est_usd_list") ?? 0));
  if (!top.length) return <p className="k-sm k-mut k-none">No warehouse is idle often enough to flag.</p>;
  const name = (r: Row) => { const x = w.list.find((y) => y.id === String(r.warehouse_id)); return x ? x.name : String(r.warehouse_id); };
  return (
    <>
      <div className="k-key k-mb"><span><i style={{ background: "var(--crit)" }} />no query ran</span><span><i style={{ background: "var(--d2)" }} />did work</span></div>
      <CxTable ariaLabel="Paid while no query ran" noun="warehouses" n={5} minWidth={900} cols={[{ label: "Warehouse", width: "minmax(170px, 1.3fr)" }, { label: "Its spend", width: "minmax(170px, 1.8fr)" }, { label: "Paid for nothing", num: true }, { label: "Why", width: "minmax(190px, 1.8fr)" }, { label: "Fix", width: "minmax(170px, 1.6fr)" }]}
        rows={top.map((r) => {
          const id = String(r.warehouse_id), t = tm.get(id), q = pm.get(id), all = usd(r, "est_usd_list") ?? 0, no = usd(r, "est_wasted_usd_list") ?? 0;
          const [why, fix] = idleWhy({ known: !!t, suspend: t ? numOrNull(t.auto_suspend_s) : null, stops: t ? numOrNull(t.observed_suspends) : null, pollEvery: q ? numOrNull(q.top_poll_every_s) : null, pollHours: q ? numOrNull(q.keepalive_hours) : null, idlePct: numOrNull(r.idle_share_pct) });
          return { key: id, onOpen: () => DrawerBus.open({ id: "sf_wh_idle_minutes", col: "warehouse_id", val: id, label: name(r) } as any), cells: [<ObjectLink key="n" kind="warehouse" name={name(r)} id={name(r)} goTo={p.goTo} />,
            <span key="b" className="k-tk-segbar"><i style={{ width: `${(80 * no) / max}%`, background: "var(--crit)" }} /><i style={{ width: `${(80 * Math.max(0, all - no)) / max}%`, background: "var(--d2)" }} /></span>, <span key="a"><b className="k-num">{cash(no)}</b> <span className="k-xs k-mut">{`of ${cash(all)}`}</span></span>, why, fix] };
        })} foot={bad.length > 5 ? `${n1(bad.length - 5, "more warehouse")}: ${cash(bad.slice(5).reduce((a, r) => a + (usd(r, "est_wasted_usd_list") ?? 0), 0))}` : undefined} />
    </>
  );
}
const numOrNull = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
function Main(p: ScreenProps) {
  const w = useWh(p), change = useChange(p.filters, p.findingsById, p.meta), lim = useLimits(p.filters, p.findingsById), cb = useSrc("cost_chargeback_by_warehouse", p.filters, p.findingsById);
  const loading = w.loading || change.loading;
  const svc = change.movers ? change.movers.all.find((x) => x.svc === "WAREHOUSE_METERING") : null;
  const now = svc ? svc.cur : w.priced && w.spend.total != null ? w.spend.total : null;
  const isBad = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";
  const idle = totalOf(w.idle, (r) => usd(r, "est_wasted_usd_list"), isBad);
  const idleW = (w.idle.rows || []).filter(isBad);
  // Warehouses that bill but SHOW WAREHOUSES hides from this role: no size, load or limit check judges them.
  const cov = useSrc("sf_cost_resource_monitor_coverage", p.filters, p.findingsById), hidden = (cov.rows || []).filter((r) => r.not_assessed_reason === "not_in_show_warehouses").length;
  const riser = cb.rows ? [...cb.rows].filter((r) => r.is_other !== true && r.warehouse_id != null).sort((a, b) => (usd(b, "change_usd_list") ?? 0) - (usd(a, "change_usd_list") ?? 0))[0] : null;
  const riserName = riser ? (w.list.find((x) => x.id === String(riser.warehouse_id)) || { name: String(riser.warehouse_id) }).name : null;
  const h = now == null ? missing("The cost of the warehouses", change.why || w.spend.why) : say("Warehouses cost ", B(cash(now)), svc ? changeParts(svc.cur, svc.prev) : [], ...(idle ? ["; ", B(cash(idle)), " of it ran no query"] : []), ".");
  const bad = w.list.filter((x) => x.verdict !== "ok" && x.verdict !== "unknown").length;
  return (
    <MainTab p={p} h={h} loading={loading} ids={IDS} topic={TOPIC}
      facts={<>
        <Fact k={`Change on the ${datesOf(p.meta, p.filters.window).days} days before`} v={svc ? `${svc.delta >= 0 ? "+" : "−"}${cash(Math.abs(svc.delta))}` : money(null, change.why)} n={riser && (usd(riser, "change_usd_list") ?? 0) > 0 ? `most on warehouse ${riserName}, +${cash(usd(riser, "change_usd_list")!)}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "rise" })} />
        <Fact k="Paid while no query ran" v={w.idle.rows ? `${fmtInt(idleW.length)} of ${fmtInt(w.list.length)}` : money(null, w.idle.why)} n={idle != null ? `warehouses idle often enough to flag, ${cash(idle)}` : "warehouses"} onClick={() => p.goTo({ tab: TOPIC, subtab: "idle" })} />
        <Fact k="No limit that stops spending" v={lim.noStop.n != null ? n1(lim.noStop.n, "warehouse") : money(null, lim.noStop.usd.why)} n={lim.noStop.usd.value != null ? `${cash(lim.noStop.usd.value)} spend` : "see Settings"} onClick={() => p.goTo({ tab: TOPIC, subtab: "set" })} />
      </>}
      title={!w.list.length ? "No warehouse to judge" : bad ? `${fmtInt(bad)} of ${n1(w.list.length, "warehouse")} ${bad === 1 ? "has" : "have"} a problem` : "No warehouse has a problem the checks see"} of="Metered compute, cloud services apart."
      go={<GoPart p={p} topic={TOPIC} part="all">{`All ${fmtInt(w.list.length)}, with settings`}</GoPart>}
      picture={w.list.length ? <>{hidden > 0 && cov.rows && <p className="k-sm k-mut k-mb">{`${fmtInt(hidden)} of ${n1(cov.rows.length, "warehouse")} bill but are hidden from this role, so their size, load and limits are not judged. `}<GoPart p={p} topic="trust" part="hidden">Which ones</GoPart></p>}<h3 className="k-tk-h3">Paid for nothing</h3><PaidForNothing p={p} /><h3 className="k-tk-h3">Every problem</h3><Verdicts p={p} list={w.list} priced={w.priced} /></> : <Gone title="Warehouses are not shown" why={w.idle.why} />} />
  );
}

function All(p: ScreenProps) {
  const w = useWh(p);
  const label = Object.fromEntries(VERDICTS);
  return (
    <SubTab p={p} title={w.loading ? "…" : `${fmtInt(w.list.length)} warehouses, ${fmtInt(w.list.filter((x) => x.verdict !== "ok" && x.verdict !== "unknown").length)} with a problem`}>
      <section className="k-sec">{w.loading ? <LoadingRows rows={6} /> : (
        <CxTable ariaLabel="All warehouses" chart="Spend" noun="warehouses" n={60} minWidth={1240} cols={[{ label: "Warehouse" }, { label: "First problem" }, { label: "Size" }, { label: "Spend", num: true }, { label: "Ran no query", num: true }, { label: "Idle share", num: true }, { label: "Waited, no free slot", num: true }, { label: "Waited, locks", num: true }, { label: "Run time that spills", num: true }, { label: "To local disk", num: true }, { label: "To slow disk", num: true }, { label: "Queries", num: true }, { label: "Stops after", num: true }]}
          rows={w.list.map((x) => ({ key: x.id, onOpen: () => DrawerBus.open({ id: "sf_wh_idle_minutes", col: "warehouse_id", val: x.id, label: x.name } as any), cells: [
            <ObjectLink kind="warehouse" name={x.name} id={x.name} goTo={p.goTo} />, label[x.verdict], x.size || "–", x.usd == null ? "–" : cash(x.usd), x.idle == null ? "–" : cash(x.idle), x.idlePct == null ? "–" : pct(x.idlePct),
            x.waitH == null ? "–" : hrs(x.waitH), x.lockH == null ? "–" : hrs(x.lockH), x.spillPct == null ? "–" : pct(x.spillPct), x.localGb == null ? "–" : gb(x.localGb), x.spillGb == null ? "–" : gb(x.spillGb), x.queries == null ? "–" : fmtInt(x.queries), x.stopMin == null ? "–" : hrs(x.stopMin / 60)] }))} foot="Spills to disk: queries needed more memory than this size gives and wrote to disk. They are slower but do not fail. Slow disk is remote storage, the slowest. – is not recorded for that warehouse." />)}
      </section>
    </SubTab>
  );
}

const ALSO = ["blocked_s", "queued_overload_s", "queued_provisioning_s", "compilation_s", "bytes_spilled_local", "bytes_spilled_remote", "failed_queries"];
const ROWS: [string, string, (v: number) => string][] = [["blocked_s", "Locked table", (v) => hrs(v / 3600)], ["queued_overload_s", "No free slot", (v) => hrs(v / 3600)], ["queued_provisioning_s", "Warehouse start", (v) => hrs(v / 3600)], ["compilation_s", "Compile", (v) => hrs(v / 3600)],
  ["bytes_spilled_local", "Local disk", (v) => gb(v / 1024 ** 3)], ["bytes_spilled_remote", "Slow disk", (v) => gb(v / 1024 ** 3)], ["failed_queries", "Failed", (v) => fmtInt(v)]];
const COLOR: Record<string, string> = { blocked_s: "var(--lock)", queued_overload_s: "var(--full)", queued_provisioning_s: "var(--start)", compilation_s: "var(--compile)", bytes_spilled_local: "var(--h4)", bytes_spilled_remote: "var(--warn-mark)", failed_queries: "var(--crit)" };
function Load(p: ScreenProps) {
  const f = p.filters, by = p.findingsById;
  const day = useAgg("sf_qry_daily_by_warehouse", f, by, ["usage_date"], "queries", ALSO), wh = useAgg("sf_qry_daily_by_warehouse", f, by, ["warehouse_name"], "queries", ALSO);
  const money_ = useAgg("sf_wh_state_daily", f, by, ["usage_date"], "est_compute_usd_list");
  if (day.loading || wh.loading || money_.loading) return <SubTab p={p} title="…"><LoadingRows rows={8} /></SubTab>;
  if (!day.groups || !wh.groups) return <SubTab p={p} title="Waits, spill and cache are not shown"><Gone title="Not shown" why={day.why} /></SubTab>;
  const at = (g: Row, k: string) => (k === "queries" ? numOrZero(g.value) : numOrZero(g.also && g.also[k]));
  const days = windowDayList(p.meta, f.window, day.groups.map((g) => String(g.key[0]).slice(0, 10)));
  const byDay = new Map(day.groups.map((g) => [String(g.key[0]).slice(0, 10), g])), usdDay = new Map((money_.groups || []).map((g) => [String(g.key[0]).slice(0, 10), numOrZero(g.value) * (1 - money_.disc)]));
  const strip = (label: string, v: (d: string) => number | null, fmt: (v: number) => string, color: string) => {
    const pts = days.map((d) => ({ day: d, value: v(d) }));
    return [<b key={label}>{label}</b>, <Spark key={`${label}s`} days={pts} fmt={fmt} color={color} />, <span key={`${label}t`} className="k-num k-r">{fmt(pts.reduce((a, x) => a + (x.value || 0), 0))}</span>];
  };
  const wait = (g: Row) => at(g, "blocked_s") + at(g, "queued_overload_s") + at(g, "queued_provisioning_s");
  const list = [...wh.groups].sort((a, b) => wait(b) - wait(a)), tot = list.reduce((a, g) => a + wait(g), 0) / 3600, first = list[0];
  const max = Object.fromEntries(["queries", ...ALSO].map((k) => [k, Math.max(1e-9, ...list.map((g) => at(g, k)))]));
  const shade = (g: Row, k: string, t: string) => { const s = at(g, k) / max[k]; return <span className={s > 0.6 ? "k-tk-hot k-3" : s > 0.25 ? "k-tk-hot k-2" : s > 0.05 ? "k-tk-hot k-1" : undefined}>{t}</span>; };
  return (
    <SubTab p={p} title={tot > 0 && first ? `Queries waited ${hrs(tot)}: ${hrs(wait(first) / 3600)} of it on ${first.key[0]}` : "No query waited"}>
      <Section title="The whole account, day by day" of="Each row has its own scale: compare days, not rows. Compile is work, never added to waiting.">
        <div className="k-tk-strip">
          {money_.groups && !money_.unpriced && strip("Spend", (d) => usdDay.get(d) ?? null, cash, "var(--p3)")}
          {strip("Queries", (d) => (byDay.has(d) ? at(byDay.get(d)!, "queries") : null), fmtInt, "var(--p4)")}
          {ROWS.map(([k, label, fmt]) => strip(label, (d) => (byDay.has(d) ? at(byDay.get(d)!, k) : null), fmt, COLOR[k]))}
          <span /><SparkDates days={days} /><span />
        </div>
      </Section>
      <Section title="By warehouse, longest waits first" of="Darker is more in its own column">
        <CxTable ariaLabel="Waits, spill and failures by warehouse" noun="warehouses" n={60} minWidth={1000} cols={[{ label: "Warehouse" }, { label: "Queries", num: true }, ...ROWS.map(([, l]) => ({ label: l, num: true }))]}
          rows={list.map((g) => ({ key: String(g.key[0]), onOpen: () => DrawerBus.open({ id: "sf_qry_daily_by_warehouse", col: "warehouse_name", val: String(g.key[0]) } as any), cells: [
            <ObjectLink kind="warehouse" name={String(g.key[0])} id={String(g.key[0])} goTo={p.goTo} />, shade(g, "queries", fmtInt(at(g, "queries"))), ...ROWS.map(([k, , fmt]) => shade(g, k, fmt(at(g, k))))] }))}
          foot="Locked table: another statement holds the table. No free slot: every slot of the warehouse was taken, so queries queued. Warehouse start: it was starting. Slow disk: data that did not fit in memory or on local disk." />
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
    tab("mem", "Spill", MEM), tab("rise", "What raised it", RISE), { key: "idle", label: "Why idle", View: Idle }, tab("save", "Savings", SAVE),
    tab("set", "Settings", SET), tab("starts", "Starts & hours", STARTS), tab("size", "Clusters & type", SIZE), { ...tab("cache", "Short runs, sharing & cache", [CYCLE, TOGETHER, CACHE, CACHE_T]), ids: ["sf_wh_auto_suspend_tuning", "sf_wh_cache_tables"] }, checksPart(TOPIC, IDS),
  ],
  replaces: { "warehouses.summary": "main", "warehouses.idle": "idle", "warehouses.sizing": "size", "warehouses.load": "load" },
};
