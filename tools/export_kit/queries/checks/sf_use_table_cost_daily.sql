-- query_id: sf_use_table_cost_daily
-- title: What each table costs a day, and how fast it is read and written
-- domain: storage   tier: deep
-- money: est_compute_usd_list
-- entity: tables = table_fqn, usage_date
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.TABLE_STORAGE_METRICS,
--   SNOWFLAKE.ACCOUNT_USAGE.TABLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise Edition (ACCESS_HISTORY)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :row_cap (default 1000000) rows: the export keeps at most this many, the costliest first
-- empty_if: edition_too_low, view_missing, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account. A statement that touches several tables has its credits split
--   evenly between them, an estimate.
-- read_this: one row = one table on one UTC day it was read or written. est_read_usd_list and
--   est_write_usd_list are the warehouse compute of the statements that read or wrote it that day, each
--   statement split evenly over the tables it touched, the same rule as sf_storage_table_compute_cost, so the
--   days add up to that check. read_p50_s and read_p90_s are how long those reading statements took from
--   submit to end, write_p50_s and write_p90_s the writing ones; a join's time is the whole statement's.
--   queued_overload_s, queued_provisioning_s, blocked_s, compilation_s and execution_s split the time of
--   the day's queries on the table, in seconds: waiting for a free slot, for the warehouse to start, for a
--   lock, compiling and running. They are whole queries: a query on three tables counts in full on each.
-- healthy: n/a - inventory: the daily cost and speed of each table, never a finding by itself.
-- investigate_if: n/a - inventory. A day whose cost or p90 stands out against its neighbours is worth opening
--   in sf_use_top_query_shapes.
-- actions: n/a - inventory, nothing to act on
-- next: sf_storage_table_compute_cost, sf_use_table_daily
-- caveats: ACCESS_HISTORY needs Enterprise Edition, lags up to 3 hours and does not record every statement.
--   Credits leave out idle warehouse time and statements under about 100 ms, lag up to 8 hours and are missing
--   on adaptive warehouses; a statement with none adds nothing, and unattributed_queries counts them. Serverless credits are not in them. Days with
--   no use have no row. A statement counts on the day it started.
WITH -- Live tables with their current storage split: TABLE_STORAGE_METRICS holds the bytes, TABLES the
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
acc AS (
  SELECT ah.query_id, DATE(ah.query_start_time) AS usage_date, f.value:objectId::NUMBER AS table_id,
         f.value:objectName::STRING AS object_name, FALSE AS is_write
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(input => ah.base_objects_accessed) f
  WHERE ah.query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND ah.query_start_time < __AS_OF_DATE__
    AND UPPER(f.value:objectDomain::STRING) IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE')
  UNION ALL
  SELECT ah.query_id, DATE(ah.query_start_time), f.value:objectId::NUMBER, f.value:objectName::STRING, TRUE
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(input => ah.objects_modified) f
  WHERE ah.query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND ah.query_start_time < __AS_OF_DATE__
    AND UPPER(f.value:objectDomain::STRING) IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE')
),
-- one row per statement and table: a write wins when the statement also read it
qt AS (
  SELECT query_id, table_id, MIN(usage_date) AS usage_date, MAX(object_name) AS object_name, BOOLOR_AGG(is_write) AS is_write
  FROM acc WHERE table_id IS NOT NULL GROUP BY 1, 2
),
qa AS (
  SELECT query_id, SUM(credits_attributed_compute + COALESCE(credits_used_query_acceleration, 0)) AS credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
  GROUP BY 1
),
qh AS (
  SELECT query_id, total_elapsed_time / 1000 AS s,
         (COALESCE(queued_overload_time, 0)) / 1000 AS t_queued_overload_s,
         (COALESCE(queued_provisioning_time, 0) + COALESCE(queued_repair_time, 0)) / 1000 AS t_queued_provisioning_s,
         (COALESCE(transaction_blocked_time, 0)) / 1000 AS t_blocked_s,
         (COALESCE(compilation_time, 0)) / 1000 AS t_compilation_s,
         (COALESCE(execution_time, 0)) / 1000 AS t_execution_s
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
),
shares AS (
  SELECT qt.*, qa.credits IS NULL AS unattributed, qh.s, qh.t_queued_overload_s, qh.t_queued_provisioning_s, qh.t_blocked_s, qh.t_compilation_s, qh.t_execution_s,
         COALESCE(qa.credits, 0) / COUNT(*) OVER (PARTITION BY qt.query_id) AS credits_share
  FROM qt
  LEFT JOIN qa ON qa.query_id = qt.query_id
  LEFT JOIN qh ON qh.query_id = qt.query_id
),
d AS (
  SELECT table_id, usage_date, MAX(object_name) AS object_name,
         COUNT_IF(NOT is_write) AS read_queries, COUNT_IF(is_write) AS write_queries,
         SUM(IFF(NOT is_write, credits_share, 0)) AS read_credits, SUM(IFF(is_write, credits_share, 0)) AS write_credits,
         COUNT_IF(unattributed) AS unattributed_queries,
         MEDIAN(IFF(is_write, NULL, s)) AS read_p50_s, APPROX_PERCENTILE(IFF(is_write, NULL, s), 0.9) AS read_p90_s,
         MEDIAN(IFF(is_write, s, NULL)) AS write_p50_s, APPROX_PERCENTILE(IFF(is_write, s, NULL), 0.9) AS write_p90_s,
         SUM(t_queued_overload_s) AS queued_overload_s,
         SUM(t_queued_provisioning_s) AS queued_provisioning_s,
         SUM(t_blocked_s) AS blocked_s,
         SUM(t_compilation_s) AS compilation_s,
         SUM(t_execution_s) AS execution_s
  FROM shares GROUP BY 1, 2
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, d.usage_date,
       COALESCE(l.database_name || '.' || l.schema_name || '.' || l.table_name, d.object_name) AS table_fqn, d.table_id,
       d.read_queries, d.write_queries, d.read_credits, d.write_credits,
       d.read_credits * __CREDIT_PRICE__ AS est_read_usd_list,
       d.write_credits * __CREDIT_PRICE__ AS est_write_usd_list,
       (d.read_credits + d.write_credits) * __CREDIT_PRICE__ AS est_compute_usd_list,
       d.unattributed_queries,
       ROUND(d.read_p50_s, 2) AS read_p50_s, ROUND(d.read_p90_s, 2) AS read_p90_s,
       ROUND(d.write_p50_s, 2) AS write_p50_s, ROUND(d.write_p90_s, 2) AS write_p90_s,
       ROUND(d.queued_overload_s, 1) AS queued_overload_s, ROUND(d.queued_provisioning_s, 1) AS queued_provisioning_s, ROUND(d.blocked_s, 1) AS blocked_s, ROUND(d.compilation_s, 1) AS compilation_s, ROUND(d.execution_s, 1) AS execution_s,
       IFF(__CREDIT_PRICE__ IS NULL, 'unpriced', 'priced') AS price_basis,
       'OK' AS status
FROM d
LEFT JOIN sf_storage_live_tables l ON l.table_id = d.table_id
QUALIFY ROW_NUMBER() OVER (ORDER BY d.read_credits + d.write_credits DESC, d.table_id, d.usage_date) <= :row_cap
ORDER BY est_compute_usd_list DESC NULLS LAST
