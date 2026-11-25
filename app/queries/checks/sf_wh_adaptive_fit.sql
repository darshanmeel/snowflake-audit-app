-- query_id: sf_wh_adaptive_fit
-- title: Which warehouses are worth testing as adaptive
-- domain: compute   tier: standard
-- windowed: yes
-- entity: warehouses = warehouse_id
-- pre: SHOW WAREHOUSES
-- empty_if: role_cannot_see, no_activity
-- reads: SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY, SHOW
--   WAREHOUSES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; MONITOR on the warehouses (SHOW WAREHOUSES
--   lists only warehouses the role can see)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :min_credits (default 20) compute credits a warehouse needs in the window to be worth a test;
--   :idle_pct (default 30) percent of its compute that ran no query at or above which idle is a sign;
--   :queued_h (default 1) hours queries waited for a free slot at or above which waiting is a sign;
--   :small_pct (default 30) percent of queries that are small at or above which, beside heavy ones, a mix of sizes is
--   a sign; :spill_pct (default 1) percent of queries that spill, for heavy; :long_exec_s (default 300) seconds the
--   slowest 1 percent run, for heavy; :small_scan_gb (default 1) GB
--   scanned under which a query is small; :small_exec_s (default 10) seconds it runs under, for the same
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one warehouse. An adaptive warehouse has no size, clusters, suspend or resume to set and is
--   billed per query, so it suits a warehouse that is idle much of its time, waits at its peaks, or runs small
--   and large queries together. signs counts these three: idle (idle_pct of its compute ran no query), waits
--   (queued_hours for a free slot) and mixed (many small queries beside some that spill or run long). verdict: test_adaptive
--   (two signs or more), fits_now (fewer), small (under min_credits), cannot_convert (why_not says it), or
--   already_adaptive. convert_sql is the statement for a test; converting back is the same with STANDARD.
-- healthy: n/a - inventory: candidates to test, never a finding or a saving by itself.
-- investigate_if: n/a - inventory. Test the largest test_adaptive warehouse for a week and compare its credits per
--   query and its waits with the week before.
-- actions: 1) convert one candidate: ALTER WAREHOUSE ... SET WAREHOUSE_TYPE = 'ADAPTIVE', and compare a week
--   (config); 2) set MAX_QUERY_PERFORMANCE_LEVEL and QUERY_THROUGHPUT_MULTIPLIER and a resource monitor first, so
--   the test has a limit (config); 3) fix what keeps it idle or spilling first, which may be enough (free)
-- next: sf_wh_oversized, sf_wh_undersized, sf_wh_idle_minutes
-- caveats: no saving is estimated: Snowflake publishes no rate per query to price it with. Adaptive needs Enterprise
--   Edition and is not in every region; this check reads neither. 5X- and 6X-Large, Snowpark-optimized and
--   interactive warehouses cannot be converted. During the move both kinds are billed until running queries end.
--   Per-query attribution of an adaptive warehouse is in QUERY_METERING_HISTORY only. Idle credits leave out hours
--   newer than 8 hours and count queries under about 100 ms as idle.
WITH __INCLUDE_warehouse_config__,
q AS (
  SELECT warehouse_name, COUNT(*) AS queries,
         SUM(COALESCE(queued_overload_time, 0)) / 3600000 AS queued_hours,
         100 * COUNT_IF(bytes_scanned < :small_scan_gb * POWER(1024, 3) AND execution_time < :small_exec_s * 1000) / NULLIF(COUNT(*), 0) AS small_query_pct,
         100 * COUNT_IF(COALESCE(bytes_spilled_to_local_storage, 0) + COALESCE(bytes_spilled_to_remote_storage, 0) > 0) / NULLIF(COUNT(*), 0) AS spilling_query_pct,
         APPROX_PERCENTILE(execution_time / 1000, 0.5) AS p50_exec_s, APPROX_PERCENTILE(execution_time / 1000, 0.99) AS p99_exec_s
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND warehouse_id IS NOT NULL AND execution_time > 0
  GROUP BY 1
),
m AS (
  SELECT warehouse_name, SUM(credits_used_compute) AS compute_credits,
         SUM(IFF(credits_attributed_compute_queries IS NOT NULL AND start_time < DATEADD(hour, -8, CURRENT_TIMESTAMP()), credits_used_compute, NULL)) AS judged_credits,
         SUM(IFF(start_time < DATEADD(hour, -8, CURRENT_TIMESTAMP()), credits_attributed_compute_queries, NULL)) AS query_credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
  GROUP BY 1
),
j AS (
  SELECT c.warehouse_id, c.warehouse_name, c.warehouse_type, c.warehouse_size, CAST(c.max_clusters AS INTEGER) AS max_clusters,
         COALESCE(q.queries, 0) AS queries, COALESCE(q.queued_hours, 0) AS queued_hours, q.small_query_pct, q.spilling_query_pct,
         q.p50_exec_s, q.p99_exec_s, COALESCE(m.compute_credits, 0) AS compute_credits,
         100 * GREATEST(m.judged_credits - m.query_credits, 0) / NULLIF(m.judged_credits, 0) AS idle_pct_now,
         UPPER(REPLACE(COALESCE(c.warehouse_type, 'STANDARD'), ' ', '_')) AS kind,
         UPPER(REPLACE(COALESCE(c.warehouse_size, ''), '-', '')) AS size_key
  FROM warehouse_config c
  LEFT JOIN q ON q.warehouse_name = c.warehouse_name
  LEFT JOIN m ON m.warehouse_name = c.warehouse_name
),
s AS (
  SELECT j.*, kind LIKE '%ADAPTIVE%' OR size_key = 'ADAPTIVE' AS is_adaptive,
         CASE WHEN kind LIKE '%SNOWPARK%' THEN 'Snowpark-optimized warehouses cannot be converted'
              WHEN kind LIKE '%INTERACTIVE%' THEN 'interactive warehouses cannot be converted'
              WHEN size_key IN ('5XLARGE', 'X5LARGE', '6XLARGE', 'X6LARGE') THEN '5X- and 6X-Large cannot be converted' END AS why_not,
         COALESCE(idle_pct_now >= :idle_pct, FALSE) AS is_idle, queued_hours >= :queued_h AS is_waiting,
         COALESCE(small_query_pct >= :small_pct AND (spilling_query_pct >= :spill_pct OR p99_exec_s >= :long_exec_s), FALSE) AS is_mixed
  FROM j
),
v AS (
  SELECT s.*, IFF(is_idle, 1, 0) + IFF(is_waiting, 1, 0) + IFF(is_mixed, 1, 0) AS signs,
         CASE WHEN is_adaptive THEN 'already_adaptive' WHEN why_not IS NOT NULL THEN 'cannot_convert'
              WHEN compute_credits < :min_credits THEN 'small'
              WHEN IFF(is_idle, 1, 0) + IFF(is_waiting, 1, 0) + IFF(is_mixed, 1, 0) >= 2 THEN 'test_adaptive' ELSE 'fits_now' END AS verdict
  FROM s
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, warehouse_id, warehouse_name, warehouse_type, warehouse_size,
       max_clusters, queries, compute_credits, compute_credits * __CREDIT_PRICE__ AS est_compute_usd_list,
       verdict, signs, why_not,
       ARRAY_TO_STRING(ARRAY_CONSTRUCT_COMPACT(
         IFF(is_idle, ROUND(idle_pct_now) || '% of its compute ran no query', NULL),
         IFF(is_waiting, ROUND(queued_hours, 1) || ' h waiting for a free slot', NULL),
         IFF(is_mixed, ROUND(small_query_pct) || '% small queries beside large ones (' || ROUND(spilling_query_pct, 1) || '% spill, the slowest 1% run ' || ROUND(p99_exec_s / 60, 1) || ' min)', NULL)), '; ') AS reasons,
       ROUND(idle_pct_now, 1) AS idle_pct, ROUND(queued_hours, 2) AS queued_hours, ROUND(small_query_pct, 1) AS small_query_pct,
       ROUND(spilling_query_pct, 2) AS spilling_query_pct, ROUND(p50_exec_s, 2) AS p50_exec_s, ROUND(p99_exec_s, 1) AS p99_exec_s,
       IFF(verdict = 'test_adaptive', 'ALTER WAREHOUSE "' || warehouse_name || '" SET WAREHOUSE_TYPE = ''ADAPTIVE''', NULL) AS convert_sql,
       IFF(__CREDIT_PRICE__ IS NULL, 'unpriced', 'priced') AS price_basis, 'OK' AS status
FROM v
ORDER BY IFF(verdict = 'test_adaptive', 0, 1), signs DESC, compute_credits DESC, warehouse_name
