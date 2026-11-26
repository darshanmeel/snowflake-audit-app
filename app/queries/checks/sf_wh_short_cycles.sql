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
WITH __INCLUDE_warehouse_config__,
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
