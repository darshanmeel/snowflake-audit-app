-- query_id: sf_wh_cache_tables
-- title: Tables a warehouse reads again and again, and whether its cache helps
-- domain: compute   tier: deep
-- entity: tables of warehouses = warehouse_id, table_id
-- windowed: yes
-- empty_if: edition_too_low, role_cannot_see, no_activity
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_EVENTS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.TABLE_STORAGE_METRICS,
--   SNOWFLAKE.ACCOUNT_USAGE.TABLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise edition (ACCESS_HISTORY)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :min_reads (default 20) queries of a warehouse that read a table before it is listed; :top_tables
--   (default 50) tables: at most this many per warehouse, most read first; :near_min (default 10) minutes
--   since the last read of the same table under which a read is near; :reread_min (default 30) minutes since the
--   last read under which a read after a suspend counts as read again; :min_rereads (default 10) such reads for
--   the hint to group runs; :reread_pct (default 10) percent of the reads they must be, too; :used_pct (default 50) percent read from cache at or above which the cache is used
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one warehouse and one table that many of its queries read, whatever the query. reads = queries
--   that read the table and scanned data, with their query_patterns and users. median_gap_min = typical time
--   between two of them; near_pct = share within near_min minutes of the one before. cache_pct = share of the bytes of
--   those queries that came from the warehouse cache. reads_again_after_suspend = reads within reread_min minutes
--   of the one before, with a suspend in between, so the cache was lost. other_warehouses = how many more
--   warehouses read the table as often, each with a cache of its own. hint: group_runs, share_warehouse,
--   cache_used or little_reuse.
-- healthy: n/a - inventory, it explains sf_wh_auto_suspend_tuning and judges nothing by itself.
-- investigate_if: n/a - inventory. Look first at group_runs rows with the most reads_again_after_suspend.
-- actions: 1) run the jobs that read the same table close together, so the cache is still there (config); 2) where
--   several warehouses read the same tables, try one shared warehouse (config)
-- next: sf_wh_auto_suspend_tuning
-- caveats: the same table is not the same part of it: one query may read yesterday and another last year. cache_pct
--   and storage_gb are of whole queries, so a query on several tables counts on each; never add them. A resize
--   drops cache too and each cluster has its own. ACCESS_HISTORY lags up to 3 hours.
WITH __INCLUDE_sf_use_access_events__,
__INCLUDE_sf_storage_live_tables__,
q AS (
  SELECT query_id, TO_VARCHAR(warehouse_id) AS warehouse_id, warehouse_name, user_name, query_parameterized_hash, start_time, end_time, bytes_scanned,
         -- documented as 0 to 1; capped so a stray percent-scale value cannot read over 100%
         COALESCE(LEAST(percentage_scanned_from_cache, 1), 0) * bytes_scanned AS cache_bytes
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND warehouse_id IS NOT NULL AND bytes_scanned > 0
),
line AS (
  -- queries and suspends on one time line, so each query finds its last suspend without a range join
  SELECT warehouse_name, start_time AS ts, 1 AS is_query, query_id FROM q
  UNION ALL
  SELECT warehouse_name, timestamp, 0, NULL
  FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_EVENTS_HISTORY
  WHERE timestamp >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND timestamp < __AS_OF_DATE__
    AND event_name = 'SUSPEND_WAREHOUSE'
),
ls AS (
  SELECT query_id, is_query, MAX(IFF(is_query = 0, ts, NULL)) OVER (PARTITION BY warehouse_name ORDER BY ts, is_query
                                                                    ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS last_suspend
  FROM line
),
tq AS (
  SELECT DISTINCT e.object_id, e.object_name, e.query_id
  FROM sf_use_access_events e
  WHERE e.is_table_like AND e.object_id IS NOT NULL AND e.kind = 'read'
),
r AS (
  SELECT tq.object_id, tq.object_name, q.warehouse_id, q.warehouse_name, q.query_id, q.user_name, q.query_parameterized_hash,
         q.start_time, q.bytes_scanned, q.cache_bytes, ls.last_suspend,
         LAG(q.end_time) OVER (PARTITION BY q.warehouse_id, tq.object_id ORDER BY q.start_time, q.query_id) AS prev_end
  FROM tq
  JOIN q ON q.query_id = tq.query_id
  JOIN ls ON ls.query_id = q.query_id AND ls.is_query = 1
),
g AS (
  SELECT warehouse_id, object_id, MAX(warehouse_name) AS warehouse_name, MAX(object_name) AS object_name,
         COUNT(*) AS reads, COUNT(DISTINCT query_parameterized_hash) AS query_patterns, COUNT(DISTINCT user_name) AS users,
         MEDIAN(GREATEST(DATEDIFF(second, prev_end, start_time), 0)) / 60 AS median_gap_min,
         100 * COUNT_IF(DATEDIFF(second, prev_end, start_time) <= :near_min * 60) / NULLIF(COUNT(prev_end), 0) AS near_pct,
         100 * SUM(cache_bytes) / NULLIF(SUM(bytes_scanned), 0) AS cache_pct,
         SUM(bytes_scanned - cache_bytes) / POWER(1024, 3) AS storage_gb,
         COUNT_IF(last_suspend >= prev_end AND DATEDIFF(second, prev_end, start_time) <= :reread_min * 60) AS reads_again_after_suspend
  FROM r
  GROUP BY 1, 2
  HAVING COUNT(*) >= :min_reads
),
w AS (
  SELECT g.*, COUNT(*) OVER (PARTITION BY object_id) - 1 AS other_warehouses,
         ROW_NUMBER() OVER (PARTITION BY warehouse_id ORDER BY reads DESC, object_id) AS rank_in_warehouse
  FROM g
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, w.warehouse_id, w.warehouse_name,
       COALESCE(l.table_fqn, w.object_name) AS table_fqn, w.object_id AS table_id, w.reads, w.query_patterns, w.users,
       ROUND(w.median_gap_min, 1) AS median_gap_min, ROUND(w.near_pct, 1) AS near_pct, ROUND(w.cache_pct, 1) AS cache_pct,
       ROUND(w.storage_gb, 2) AS storage_gb, w.reads_again_after_suspend, w.other_warehouses,
       CASE WHEN w.reads_again_after_suspend >= GREATEST(:min_rereads, w.reads * :reread_pct / 100) THEN 'group_runs'
            WHEN w.cache_pct >= :used_pct THEN 'cache_used'
            WHEN w.other_warehouses > 0 THEN 'share_warehouse'
            ELSE 'little_reuse' END AS hint,
       'OK' AS status
FROM w
LEFT JOIN sf_storage_live_tables l ON l.table_id = w.object_id
WHERE w.rank_in_warehouse <= :top_tables
ORDER BY w.reads_again_after_suspend DESC, w.reads DESC, w.warehouse_name
