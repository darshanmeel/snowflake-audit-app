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
WITH -- ACCESS_HISTORY flattened to one event per query x object x kind (read, write, ddl). Columns: query_id,
-- query_start_time, usage_date, user_name, kind, object_domain, object_id, object_name, is_table_like,
-- ddl_operation. sf_use_access_seen holds access_rows. Only ids, names and the DDL operation, never query text.
sf_use_ah AS (
  SELECT ah.query_id, ah.query_start_time, ah.user_name, ah.base_objects_accessed, ah.direct_objects_accessed,
         ah.objects_modified, ah.object_modified_by_ddl
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah
  WHERE ah.query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__)
    AND ah.query_start_time < __AS_OF_DATE__
),
sf_use_raw AS (
  SELECT a.query_id, a.query_start_time, a.user_name, 'read' AS kind,
         UPPER(f.value:"objectDomain"::STRING) AS object_domain, f.value:"objectId"::NUMBER AS object_id,
         UPPER(f.value:"objectName"::STRING) AS object_name, CAST(NULL AS VARCHAR) AS ddl_operation
  FROM sf_use_ah a, LATERAL FLATTEN(input => a.base_objects_accessed) f
  UNION ALL
  SELECT a.query_id, a.query_start_time, a.user_name, 'read',
         UPPER(f.value:"objectDomain"::STRING), f.value:"objectId"::NUMBER,
         UPPER(f.value:"objectName"::STRING), CAST(NULL AS VARCHAR)
  FROM sf_use_ah a, LATERAL FLATTEN(input => a.direct_objects_accessed) f
  -- table-like objects are already in base_objects_accessed; views, stages, functions, streams are not
  WHERE UPPER(f.value:"objectDomain"::STRING) NOT IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE',
                                                       'EXTERNAL TABLE', 'MATERIALIZED VIEW')
  UNION ALL
  SELECT a.query_id, a.query_start_time, a.user_name, 'write',
         UPPER(f.value:"objectDomain"::STRING), f.value:"objectId"::NUMBER,
         UPPER(f.value:"objectName"::STRING), CAST(NULL AS VARCHAR)
  FROM sf_use_ah a, LATERAL FLATTEN(input => a.objects_modified) f
  UNION ALL
  SELECT a.query_id, a.query_start_time, a.user_name, 'ddl',
         UPPER(COALESCE(a.object_modified_by_ddl:"objectDomain"::STRING, 'UNKNOWN')),
         a.object_modified_by_ddl:"objectId"::NUMBER,
         UPPER(a.object_modified_by_ddl:"objectName"::STRING),
         UPPER(a.object_modified_by_ddl:"operationType"::STRING)
  FROM sf_use_ah a
  WHERE a.object_modified_by_ddl IS NOT NULL
),
sf_use_raw_t AS (
  SELECT r.*, r.object_domain IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE', 'EXTERNAL TABLE',
                                  'MATERIALIZED VIEW') AS is_table_like
  FROM sf_use_raw r
),
sf_use_events AS (
  SELECT DISTINCT r.query_id, r.query_start_time, DATE(r.query_start_time) AS usage_date, r.user_name, r.kind,
         r.object_domain, r.object_id, r.object_name, r.is_table_like, r.ddl_operation
  FROM sf_use_raw_t r
  -- a MERGE or INSERT ... SELECT from itself is a write, not a read of its target
  LEFT JOIN sf_use_raw_t w
    ON r.kind = 'read' AND w.kind = 'write' AND w.query_id = r.query_id
   AND w.is_table_like = r.is_table_like AND w.object_id = r.object_id
  WHERE w.query_id IS NULL
),
sf_use_access_seen AS (
  SELECT COUNT(*) AS access_rows FROM sf_use_ah
),
sf_use_access_events AS (
  SELECT * FROM sf_use_events
),
-- Live tables with their current storage split: TABLE_STORAGE_METRICS holds the bytes, TABLES the
-- settings. The YES/NO text flags are turned into booleans so every storage check reads them alike.
sf_storage_live_tables AS (
  SELECT m.id AS table_id, m.table_catalog AS database_name, m.table_catalog_id AS database_id,
         m.table_schema AS schema_name, m.table_schema_id AS schema_id, m.table_name,
         m.table_catalog || '.' || m.table_schema || '.' || m.table_name AS table_fqn,
         m.clone_group_id,
         COALESCE(m.active_bytes, 0) AS active_bytes,
         COALESCE(m.time_travel_bytes, 0) AS time_travel_bytes,
         COALESCE(m.failsafe_bytes, 0) AS failsafe_bytes,
         COALESCE(m.retained_for_clone_bytes, 0) AS retained_for_clone_bytes,
         COALESCE(m.active_bytes, 0) + COALESCE(m.time_travel_bytes, 0) + COALESCE(m.failsafe_bytes, 0)
           + COALESCE(m.retained_for_clone_bytes, 0) AS total_bytes,
         -- no TABLES row would make this NULL and drop the table from NOT is_transient filters
         COALESCE(m.is_transient = 'YES' OR t.is_transient = 'YES', m.is_transient = 'YES', FALSE) AS is_transient,
         COALESCE(t.table_type, 'BASE TABLE') AS table_type,
         t.retention_time, t.clustering_key,
         COALESCE(t.auto_clustering_on = 'YES', FALSE) AS auto_clustering_on,
         COALESCE(t.is_iceberg = 'YES', FALSE) AS is_iceberg,
         COALESCE(t.is_dynamic = 'YES', FALSE) AS is_dynamic,
         COALESCE(t.is_hybrid = 'YES', FALSE) AS is_hybrid,
         t.row_count, t.bytes AS table_bytes, t.table_owner, t.created, t.last_altered
  FROM SNOWFLAKE.ACCOUNT_USAGE.TABLE_STORAGE_METRICS m
  LEFT JOIN SNOWFLAKE.ACCOUNT_USAGE.TABLES t ON t.table_id = m.id AND t.deleted IS NULL
  -- Fail-safe rows have NULL names (and can carry deleted = FALSE): they are not live tables.
  WHERE NOT COALESCE(m.deleted, FALSE) AND m.table_dropped IS NULL
    AND m.schema_dropped IS NULL AND m.catalog_dropped IS NULL
    AND m.table_name IS NOT NULL AND m.table_entered_failsafe IS NULL
),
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
