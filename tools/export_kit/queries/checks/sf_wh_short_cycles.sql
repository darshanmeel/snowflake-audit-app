-- query_id: sf_wh_short_cycles
-- title: Warehouses that work in short bursts and pay for the time between
-- domain: compute   tier: standard
-- windowed: yes
-- entity: warehouses = warehouse_id
-- pre: SHOW WAREHOUSES
-- empty_if: role_cannot_see, no_activity
-- reads: SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_LOAD_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY, SHOW WAREHOUSES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; MONITOR on the warehouses (SHOW WAREHOUSES
--   lists only warehouses the role can see)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :min_pause_s (default 10) seconds without a query that end a burst; :min_bursts_day (default 10)
--   bursts a day a warehouse needs to be judged; :idle_pct (default 30) percent of its billed time between bursts at
--   or above which it is worth a change; :min_idle_credits (default 1) idle credits in the window it needs, too;
--   :host_pct (default 60) percent of its bursts during which one other warehouse ran queries with room, to name
--   it; :max_host_load (default 1) queries that warehouse runs at once, on average, to have room; :regular_pct
--   (default 60) percent of cycles within a fifth of the typical one, to be regular; :opener_pct
--   (default 50) percent of the bursts one query pattern opens, to name it
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one warehouse. A burst is work without a pause of min_pause_s; the pause after it is billed up to
--   the auto-suspend. median_cycle_s = typical time from one burst to the next, median_busy_s = its length,
--   median_pause_s = the pause after it. stops = pauses longer than the auto-suspend (it stopped and started again);
--   the rest were billed in full. billed_pause_min and busy_min add up to the time it was up; pause_pct = the share that was pauses.
--   regular_pct = share of cycles close to the typical one. opener_* = the query pattern that opens most bursts. host_name =
--   the warehouse that most often ran queries, with room, in the same five minutes. verdict: use_other (host_pct of bursts or
--   more could run there), combine_runs (one regular pattern opens them: run it less often or several jobs together),
--   test_adaptive (billed per query, so a pause costs nothing), fits (too few bursts, or little paid between them), or
--   not_judged. ways lists every way that applies.
-- healthy: n/a - inventory: candidates, never a saving by itself.
-- investigate_if: n/a - inventory. Start with the highest est_idle_context_usd_list.
-- actions: 1) run the pattern that opens the bursts less often, or chain the jobs into one run (free); 2) point it at
--   the named warehouse, when its owner agrees (config); 3) test ADAPTIVE, or a serverless task for small jobs (config)
-- next: sf_wh_started_by, sf_wh_consolidation_candidates, sf_wh_adaptive_fit
-- caveats: est_idle_context_usd_list is part of the idle spend of sf_wh_idle_minutes, never added to it, and not all of it
--   would go: the host may run longer. It is capped at the metered idle credits. The pause is replayed at
--   the auto-suspend of today, one cluster assumed. Adaptive needs Enterprise Edition and is not in every region. Same
--   five minutes is not the same second. Owners, isolation and access can be good reasons for a separate warehouse.
WITH -- Current warehouse settings from the SHOW WAREHOUSES run just before (a check's `-- pre:` line),
-- with the numeric id taken from metering history by name. credits_per_hour is the Service
-- Consumption Table rate for the size, generation and resource constraint (rate_multiplier is its
-- ratio to a Gen1 standard warehouse of the same size; multi-cluster warehouses pay it per running
-- cluster; an estimate input, never billed spend). SHOW returns the counts and
-- auto_suspend as NUMBER, so they are cast, not TRY_TO_NUMBER'd (that takes text only).
-- An ADAPTIVE warehouse has no size, cluster counts or auto_suspend in SHOW, so those stay NULL.
warehouse_show AS (
  SELECT * FROM TABLE(RESULT_SCAN(LAST_QUERY_ID()))
),
-- Newer SHOW columns are read by key, since not every account returns them (is_interactive is AWS only).
warehouse_show_opt AS (
  SELECT r."name", r."type", r."size", r."state", r."min_cluster_count", r."max_cluster_count",
         r."auto_suspend", r."auto_resume", r."scaling_policy", r."resource_monitor", r."owner",
         r."enable_query_acceleration", r."updated_on", r."created_on",
         r.o:"resource_constraint"::VARCHAR AS "resource_constraint",
         r.o:"generation"::VARCHAR AS "generation",
         r.o:"is_interactive"::VARCHAR AS "is_interactive"
  FROM (SELECT w.*, OBJECT_CONSTRUCT(*) AS o FROM warehouse_show w) r
),
warehouse_config AS (
  SELECT COALESCE(TO_VARCHAR(ids.warehouse_id), s."name") AS warehouse_id,
         s."name" AS warehouse_name, s."type" AS warehouse_type, s."size" AS warehouse_size,
         s."state" AS warehouse_state,
         CAST(s."min_cluster_count" AS NUMBER) AS min_clusters,
         CAST(s."max_cluster_count" AS NUMBER) AS max_clusters,
         CAST(s."auto_suspend" AS NUMBER) / 60 AS auto_stop_minutes,
         s."auto_resume" AS auto_resume, s."scaling_policy" AS scaling_policy,
         s."resource_monitor" AS resource_monitor, s."owner" AS owner,
         s."enable_query_acceleration" AS query_acceleration, s."updated_on" AS updated_on,
         s."created_on" AS created_on,
         s."resource_constraint" AS resource_constraint,
         CASE WHEN UPPER(s."type") = 'ADAPTIVE' THEN 'ADAPTIVE'
              WHEN UPPER(s."type") = 'SNOWPARK-OPTIMIZED' THEN 'SNOWPARK_OPTIMIZED'
              WHEN UPPER(COALESCE(s."resource_constraint", '')) = 'STANDARD_GEN_2'
                   OR s."generation" = '2' THEN 'GEN2'
              ELSE 'GEN1' END AS warehouse_generation,
         CASE UPPER(REPLACE(s."size", '-', ''))
           WHEN 'XSMALL' THEN 1 WHEN 'SMALL' THEN 2 WHEN 'MEDIUM' THEN 4 WHEN 'LARGE' THEN 8
           WHEN 'XLARGE' THEN 16 WHEN '2XLARGE' THEN 32 WHEN 'XXLARGE' THEN 32
           WHEN '3XLARGE' THEN 64 WHEN 'XXXLARGE' THEN 64 WHEN '4XLARGE' THEN 128
           WHEN '5XLARGE' THEN 256 WHEN '6XLARGE' THEN 512
         END * s.rate_multiplier AS credits_per_hour,
         s.rate_multiplier
  FROM (
    -- Multipliers from Tables 1(b) to 1(d) of the Service Consumption Table (Gen2 is 1.25 on Azure,
    -- 1.35 elsewhere; Snowpark-optimized by resource constraint; interactive 0.6).
    SELECT r.*, CASE
      -- adaptive warehouses have no fixed hourly rate: unknown, never a size-based guess
      WHEN UPPER(r."type") = 'ADAPTIVE' THEN CAST(NULL AS DOUBLE)
      WHEN UPPER(r."type") = 'SNOWPARK-OPTIMIZED' THEN
        -- MEMORY_16X is the documented default for Snowpark-optimized (CREATE WAREHOUSE)
        CASE UPPER(COALESCE(r."resource_constraint", 'MEMORY_16X'))
          WHEN 'MEMORY_1X_X86' THEN 1.1 WHEN 'MEMORY_16X' THEN 1.5 WHEN 'MEMORY_16X_X86' THEN 1.5625
          WHEN 'MEMORY_64X' THEN 1.875 WHEN 'MEMORY_64X_X86' THEN 2.0 ELSE 1.0 END
      WHEN UPPER(r."type") = 'INTERACTIVE' OR LOWER(r."is_interactive") IN ('true', 'y') THEN 0.6
      WHEN UPPER(COALESCE(r."resource_constraint", '')) = 'STANDARD_GEN_2' OR r."generation" = '2'
        THEN IFF(__CLOUD__ = 'AZURE', 1.25, 1.35)
      ELSE 1.0 END AS rate_multiplier
    FROM warehouse_show_opt r
  ) s
  LEFT JOIN (
    SELECT warehouse_name, MAX(warehouse_id) AS warehouse_id
    FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY
    WHERE start_time >= DATEADD(day, -400, __AS_OF_DATE__)
    GROUP BY warehouse_name
  ) ids ON ids.warehouse_name = s."name"
),
q0 AS (
  -- only what ran on compute: a SHOW or DDL that carries the warehouse neither uses nor wakes it
  SELECT query_id, warehouse_name, start_time, end_time, user_name, query_parameterized_hash, query_type,
         MAX(end_time) OVER (PARTITION BY warehouse_name ORDER BY start_time, end_time, query_id
                             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev_end
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND warehouse_id IS NOT NULL AND warehouse_size IS NOT NULL AND execution_time > 0
),
q1 AS (
  SELECT q0.*, SUM(IFF(prev_end IS NULL OR DATEDIFF(millisecond, prev_end, start_time) >= :min_pause_s * 1000, 1, 0))
                 OVER (PARTITION BY warehouse_name ORDER BY start_time, end_time, query_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS burst_no
  FROM q0
),
b0 AS (
  SELECT warehouse_name, burst_no, MIN(start_time) AS burst_start, MAX(end_time) AS burst_end,
         MIN_BY(user_name, start_time) AS opener_user, MIN_BY(query_parameterized_hash, start_time) AS opener_hash,
         MIN_BY(query_type, start_time) AS opener_type
  FROM q1
  GROUP BY 1, 2
),
b AS (
  SELECT b0.*, DATEDIFF(millisecond, burst_start, burst_end) / 1000 AS busy_s,
         DATEDIFF(millisecond, burst_end, LEAD(burst_start) OVER (PARTITION BY warehouse_name ORDER BY burst_no)) / 1000 AS pause_s,
         DATEDIFF(millisecond, burst_start, LEAD(burst_start) OVER (PARTITION BY warehouse_name ORDER BY burst_no)) / 1000 AS cycle_s
  FROM b0
),
md AS (
  SELECT warehouse_name, MEDIAN(cycle_s) AS median_cycle_s FROM b GROUP BY 1
),
g AS (
  SELECT b.warehouse_name, COUNT(*) AS bursts, MAX(md.median_cycle_s) AS median_cycle_s, MEDIAN(b.busy_s) AS median_busy_s,
         MEDIAN(b.pause_s) AS median_pause_s, SUM(b.busy_s) / 60 AS busy_min,
         COUNT_IF(c.auto_stop_minutes > 0 AND b.pause_s > GREATEST(c.auto_stop_minutes * 60, 60)) AS stops,
         SUM(IFF(COALESCE(c.auto_stop_minutes, 0) = 0, b.pause_s, LEAST(b.pause_s, GREATEST(c.auto_stop_minutes * 60, 60)))) / 60 AS billed_pause_min,
         100 * COUNT_IF(b.cycle_s BETWEEN md.median_cycle_s * 0.8 AND md.median_cycle_s * 1.2) / NULLIF(COUNT(b.cycle_s), 0) AS regular_pct
  FROM b
  JOIN md ON md.warehouse_name = b.warehouse_name
  LEFT JOIN warehouse_config c ON c.warehouse_name = b.warehouse_name
  GROUP BY 1
),
o AS (
  SELECT warehouse_name, opener_user, opener_hash, MAX(opener_type) AS opener_type, COUNT(*) AS opens
  FROM b0
  GROUP BY 1, 2, 3
  QUALIFY ROW_NUMBER() OVER (PARTITION BY warehouse_name ORDER BY COUNT(*) DESC, opener_user, opener_hash) = 1
),
ld AS (
  SELECT warehouse_name, TIME_SLICE(start_time::TIMESTAMP_NTZ, 5, 'MINUTE') AS slot, AVG(avg_running) AS avg_running
  FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_LOAD_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__ AND avg_running > 0
  GROUP BY 1, 2
),
bs AS (
  -- bursts per five minutes: an equal join on the slot, never a range join
  SELECT warehouse_name, TIME_SLICE(burst_start::TIMESTAMP_NTZ, 5, 'MINUTE') AS slot, COUNT(*) AS bursts FROM b0 GROUP BY 1, 2
),
hb AS (
  SELECT bs.warehouse_name, ld.warehouse_name AS host_name, SUM(bs.bursts) AS host_bursts
  FROM bs
  JOIN ld ON ld.slot = bs.slot AND ld.warehouse_name <> bs.warehouse_name AND ld.avg_running < :max_host_load
  JOIN warehouse_config hc ON hc.warehouse_name = ld.warehouse_name
  GROUP BY 1, 2
  QUALIFY ROW_NUMBER() OVER (PARTITION BY bs.warehouse_name ORDER BY SUM(bs.bursts) DESC, ld.warehouse_name) = 1
),
m AS (
  SELECT warehouse_name,
         IFF(COUNT(credits_attributed_compute_queries) = 0, NULL,
             GREATEST(SUM(IFF(credits_attributed_compute_queries IS NOT NULL, credits_used_compute, 0)) - SUM(credits_attributed_compute_queries), 0)) AS idle_credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND start_time < DATEADD(hour, -8, CURRENT_TIMESTAMP())
  GROUP BY 1
),
j AS (
  SELECT c.warehouse_id, c.warehouse_name, c.warehouse_size, c.warehouse_type, c.credits_per_hour,
         CAST(c.auto_stop_minutes * 60 AS INTEGER) AS auto_suspend_s, g.bursts, g.bursts / :period_days AS bursts_per_day, g.stops,
         g.median_cycle_s, g.median_busy_s, g.median_pause_s, g.busy_min, g.billed_pause_min,
         100 * g.billed_pause_min / NULLIF(g.billed_pause_min + g.busy_min, 0) AS pause_pct, g.regular_pct,
         o.opener_user, o.opener_hash, o.opener_type, 100 * o.opens / NULLIF(g.bursts, 0) AS opener_pct,
         hb.host_name, 100 * hb.host_bursts / NULLIF(g.bursts, 0) AS host_pct,
         LEAST(g.billed_pause_min / 60 * c.credits_per_hour, m.idle_credits) AS idle_credits,
         UPPER(COALESCE(c.warehouse_type, 'STANDARD')) IN ('STANDARD', '')
           AND UPPER(REPLACE(COALESCE(c.warehouse_size, ''), '-', '')) NOT IN ('5XLARGE', '6XLARGE', 'X5LARGE', 'X6LARGE') AS can_be_adaptive
  FROM g
  JOIN warehouse_config c ON c.warehouse_name = g.warehouse_name
  LEFT JOIN o ON o.warehouse_name = g.warehouse_name
  LEFT JOIN hb ON hb.warehouse_name = g.warehouse_name
  LEFT JOIN m ON m.warehouse_name = g.warehouse_name
),
v AS (
  SELECT j.*,
         COALESCE(host_pct >= :host_pct, FALSE) AS way_host,
         COALESCE(opener_pct >= :opener_pct AND regular_pct >= :regular_pct, FALSE) AS way_combine,
         CASE WHEN idle_credits IS NULL THEN 'not_judged'
              WHEN bursts_per_day < :min_bursts_day OR pause_pct < :idle_pct OR idle_credits < :min_idle_credits THEN 'fits'
              WHEN way_host THEN 'use_other' WHEN way_combine THEN 'combine_runs'
              WHEN can_be_adaptive THEN 'test_adaptive' ELSE 'fits' END AS verdict
  FROM j
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, warehouse_id, warehouse_name, warehouse_size, auto_suspend_s,
       verdict,
       IFF(verdict IN ('fits', 'not_judged'), NULL, ARRAY_TO_STRING(ARRAY_CONSTRUCT_COMPACT(
         IFF(way_host, 'run it on ' || host_name || ', which ran queries with room during ' || ROUND(host_pct) || '% of its bursts', NULL),
         IFF(way_combine, 'one pattern opens ' || ROUND(opener_pct) || '% of its bursts, about every ' || ROUND(median_cycle_s) || ' s: run it less often or chain the jobs', NULL),
         IFF(can_be_adaptive, 'test it as adaptive, billed per query', NULL)), '; ')) AS ways,
       bursts, ROUND(bursts_per_day, 1) AS bursts_per_day, stops, ROUND(median_cycle_s) AS median_cycle_s, ROUND(median_busy_s, 1) AS median_busy_s,
       ROUND(median_pause_s) AS median_pause_s, ROUND(busy_min, 1) AS busy_min, ROUND(billed_pause_min, 1) AS billed_pause_min,
       ROUND(pause_pct, 1) AS pause_pct, ROUND(regular_pct, 1) AS regular_pct,
       opener_user AS user_name, opener_hash AS query_parameterized_hash, opener_type AS query_type, ROUND(opener_pct, 1) AS opener_pct,
       host_name, ROUND(host_pct, 1) AS host_pct, idle_credits, idle_credits * __CREDIT_PRICE__ AS est_idle_context_usd_list,
       IFF(__CREDIT_PRICE__ IS NULL, 'unpriced', 'priced') AS price_basis,
       IFF(verdict = 'not_judged', 'unknown_size', NULL) AS not_assessed_reason,
       IFF(verdict = 'not_judged', 'NOT_ASSESSED', 'OK') AS status
FROM v
ORDER BY IFF(verdict IN ('fits', 'not_judged'), 1, 0), idle_credits DESC NULLS LAST, warehouse_name
