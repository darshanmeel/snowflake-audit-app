-- query_id: sf_storage_unread_table_writes
-- title: What writes the tables nobody reads, and what the writing costs
-- domain: storage   tier: standard
-- money: est_write_usd_list
-- entity: tables = table_id
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.TASK_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.TABLE_STORAGE_METRICS, SNOWFLAKE.ACCOUNT_USAGE.TABLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise Edition (ACCESS_HISTORY)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :warn_usd (default 10) usd: writing compute in the window at or above which an unread table
--   reads WARN; :crit_usd (default 200) usd: at or above this it reads CRITICAL
-- empty_if: edition_too_low, view_missing, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account. A statement that writes several tables has its credits split
--   evenly between them, an estimate.
-- read_this: one row = one table that statements wrote in the window and no query read. writes counts the
--   writing statements and write_days the days they ran; main_writer is the task (database.schema.task) or,
--   without one, the user that wrote it most, and main_query_type the commonest statement type (INSERT, MERGE,
--   COPY ...). write_credits is the warehouse compute those statements used (QUERY_ATTRIBUTION_HISTORY, split
--   evenly when a statement writes several tables) and est_write_usd_list prices it: the spend to keep a table
--   up to date that nobody reads. est_storage_usd_month is what the table costs to store, a monthly figure kept
--   apart.
-- healthy: status = OK when writing the table cost less than warn_usd in the window.
-- investigate_if: WARN when the writes cost >= warn_usd in the window and nobody read the table; CRITICAL at
--   >= crit_usd. NOT_ASSESSED when ACCESS_HISTORY has no rows at all (edition or privilege).
-- actions: 1) ask the owner of main_writer whether anything still needs the table (free); 2) suspend the task
--   or stop the load that writes it (config); 3) drop the table (spend: frees its storage and the writing compute)
-- next: sf_storage_churn_unread
-- not_assessed_reasons: no_access_history: ACCESS_HISTORY has no rows in the window, so reads cannot be told
-- caveats: a query that also writes the table (MERGE, INSERT ... SELECT from itself) is not counted as a read. A
--   table read only through a stream, dynamic table refresh, share or an external engine may show no read here.
--   ACCESS_HISTORY needs Enterprise Edition, lags up to 3 hours and does not record every statement (Snowpipe
--   loads among them). Credits leave out idle warehouse time and statements under about 100 ms, lag up to 8
--   hours and are missing on adaptive warehouses; serverless task and pipe credits are not in them. The spend is
--   never added to waste or to the storage figure.
WITH -- How each table was read over the window: ACCESS_HISTORY names the base tables a query touched,
-- QUERY_HISTORY its partitions. Pruning is judged only on queries that read exactly one table,
-- because QUERY_HISTORY partition counts cannot be split between the tables of a join.
sf_storage_reads AS (
  SELECT ah.query_id, ah.query_start_time, f.value:objectId::NUMBER AS table_id,
         COUNT(*) OVER (PARTITION BY ah.query_id) AS tables_in_query
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(input => ah.base_objects_accessed) f
  WHERE ah.query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__)
    AND ah.query_start_time < __AS_OF_DATE__
    AND f.value:objectDomain::STRING = 'Table'
),
sf_storage_access_seen AS (
  SELECT COUNT(*) AS access_rows FROM sf_storage_reads
),
sf_storage_table_use AS (
  SELECT r.table_id,
         COUNT(DISTINCT r.query_id) AS read_queries,
         MAX(r.query_start_time) AS last_read_at,
         COUNT(DISTINCT IFF(r.tables_in_query = 1 AND q.partitions_total > 0, r.query_id, NULL))
           AS single_table_queries,
         AVG(IFF(r.tables_in_query = 1 AND q.partitions_total > 0,
                 100 * q.partitions_scanned / q.partitions_total, NULL)) AS avg_scan_pct,
         SUM(IFF(r.tables_in_query = 1, q.total_elapsed_time, 0)) / 3600000 AS single_table_hours,
         SUM(IFF(r.tables_in_query = 1, q.bytes_scanned, 0)) AS single_table_bytes_scanned
  FROM sf_storage_reads r
  LEFT JOIN SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY q
    ON q.query_id = r.query_id
   AND q.start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__)
   AND q.start_time < __AS_OF_DATE__
  GROUP BY r.table_id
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
wr AS (
  SELECT ah.query_id, COALESCE(ah.root_query_id, ah.query_id) AS root_id, ah.query_start_time, ah.user_name,
         f.value:objectId::NUMBER AS table_id, f.value:objectName::STRING AS object_name,
         COUNT(*) OVER (PARTITION BY ah.query_id) AS tables_written
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(input => ah.objects_modified) f
  WHERE ah.query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__)
    AND ah.query_start_time < __AS_OF_DATE__
    AND f.value:objectDomain::STRING = 'Table'
),
-- a read by a statement that also writes the table is not a read
rd AS (
  SELECT DISTINCT r.table_id
  FROM sf_storage_reads r
  LEFT JOIN wr ON wr.query_id = r.query_id AND wr.table_id = r.table_id
  WHERE wr.query_id IS NULL
),
qh AS (
  SELECT query_id, query_type, warehouse_id, warehouse_name
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
),
qa AS (
  SELECT query_id, SUM(credits_attributed_compute + COALESCE(credits_used_query_acceleration, 0)) AS credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
  GROUP BY 1
),
-- a task run's statements share its query id as their root
tk AS (
  SELECT query_id, MAX(database_name || '.' || schema_name || '.' || name) AS task_full_name
  FROM SNOWFLAKE.ACCOUNT_USAGE.TASK_HISTORY
  WHERE scheduled_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND scheduled_time < __AS_OF_DATE__
    AND query_id IS NOT NULL
  GROUP BY 1
),
w AS (
  SELECT wr.*, q.query_type, q.warehouse_id, q.warehouse_name, t.task_full_name,
         COALESCE(t.task_full_name, wr.user_name) AS writer,
         COALESCE(a.credits, 0) / wr.tables_written AS credits_share
  FROM wr
  LEFT JOIN rd ON rd.table_id = wr.table_id
  LEFT JOIN qh q ON q.query_id = wr.query_id
  LEFT JOIN qa a ON a.query_id = wr.query_id
  LEFT JOIN tk t ON t.query_id = wr.root_id
  WHERE rd.table_id IS NULL
),
g AS (
  SELECT table_id, MAX(object_name) AS object_name,
         COUNT(DISTINCT query_id) AS writes, COUNT(DISTINCT DATE(query_start_time)) AS write_days,
         MAX(query_start_time) AS last_write_at, MODE(writer) AS main_writer,
         -- tasks run as SYSTEM: a SYSTEM write with no task matched is still a task's
         MAX(IFF(task_full_name IS NOT NULL OR user_name = 'SYSTEM', 1, 0)) = 1 AS written_by_task, COUNT(DISTINCT writer) AS writers,
         MODE(query_type) AS main_query_type, COUNT(DISTINCT query_type) AS query_types,
         MODE(warehouse_name) AS warehouse_name, MODE(warehouse_id) AS warehouse_id,
         SUM(credits_share) AS write_credits
  FROM w
  GROUP BY table_id
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id,
       COALESCE(t.database_name, SPLIT_PART(g.object_name, '.', 1)) AS database_name,
       COALESCE(t.schema_name, SPLIT_PART(g.object_name, '.', 2)) AS schema_name,
       COALESCE(t.table_name, SPLIT_PART(g.object_name, '.', 3)) AS table_name, g.table_id,
       t.table_id IS NULL AS table_dropped, g.writes, g.write_days, g.last_write_at, g.main_writer,
       g.written_by_task, g.writers, g.main_query_type, g.query_types, g.warehouse_name, g.warehouse_id,
       g.write_credits, g.write_credits * __CREDIT_PRICE__ AS est_write_usd_list,
       (COALESCE(t.active_bytes, 0) + COALESCE(t.time_travel_bytes, 0) + COALESCE(t.failsafe_bytes, 0))
         / POWER(1024, 4) * __STORAGE_PRICE_TB_MONTH__ AS est_storage_usd_month,
       COALESCE(t.active_bytes, 0) / POWER(1024, 3) AS active_gb,
       IFF(__CREDIT_PRICE__ IS NULL, 'unpriced', 'priced') AS price_basis,
       CASE WHEN a.access_rows = 0 THEN 'no_access_history' END AS not_assessed_reason,
       CASE
         WHEN a.access_rows = 0 THEN 'NOT_ASSESSED'
         WHEN g.write_credits * __CREDIT_PRICE__ >= :crit_usd THEN 'CRITICAL'
         WHEN g.write_credits * __CREDIT_PRICE__ >= :warn_usd THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM g
LEFT JOIN sf_storage_live_tables t ON t.table_id = g.table_id
CROSS JOIN sf_storage_access_seen a
-- no access history at all: one row that says so, never an empty "nothing found"
UNION ALL
SELECT :period_days, __ACCOUNT_ID__, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
       NULL, NULL, NULL, NULL, NULL, NULL, IFF(__CREDIT_PRICE__ IS NULL, 'unpriced', 'priced'), 'no_access_history',
       'NOT_ASSESSED'
FROM sf_storage_access_seen WHERE access_rows = 0
ORDER BY est_write_usd_list DESC NULLS LAST, writes DESC
