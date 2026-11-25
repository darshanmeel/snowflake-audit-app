-- query_id: sf_storage_table_compute_cost
-- title: What each table, schema and database costs: read compute, write compute and storage
-- domain: storage   tier: standard
-- money: est_compute_usd_list
-- entity: tables = table_id
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.TABLE_STORAGE_METRICS, SNOWFLAKE.ACCOUNT_USAGE.TABLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise Edition (ACCESS_HISTORY)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :max_tables (default 100000) tables listed one by one, costliest first; :row_cap (default
--   500000) rows: the export keeps at most this many rows per window; the rest are one
--   "(other tables)" row so the totals still add up
-- empty_if: edition_too_low, view_missing, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account. A statement that touches several tables has its credits split
--   evenly between them, an estimate.
-- read_this: one row = one table, schema or database (row_level), with its read and write compute and storage.
--   Schema and database rows are marked is_total_row, so they are never added to the tables. read_credits and write_credits are
--   the warehouse compute of the statements that read or wrote the table in the window
--   (QUERY_ATTRIBUTION_HISTORY), each statement split evenly over the tables it touched; a statement that writes
--   a table counts as a write for it and as a read for the tables it only read. est_read_usd_list and
--   est_write_usd_list price them; est_compute_usd_list is the two together, in the window.
--   full_read_usd_list and full_write_usd_list are the whole cost of the statements that touched the table, not
--   split: a join's cost sits in full on each table, so they overlap and are never added up.
--   est_storage_usd_month is what the table costs to store (active, Time Travel and Fail-safe), a monthly
--   figure kept apart from the compute.
-- healthy: n/a - inventory: the cost of each table, never a finding by itself.
-- investigate_if: n/a - inventory. Tables with write compute and no read compute are the unread-table check's
--   (sf_storage_unread_table_writes).
-- actions: n/a - inventory, nothing to act on
-- next: sf_storage_unread_table_writes
-- not_assessed_reasons: no_access_history: ACCESS_HISTORY has no rows in the window, so the compute cannot be split by table
-- caveats: ACCESS_HISTORY needs Enterprise Edition, lags up to 3 hours and does not record every statement
--   (Snowpipe loads among them). Credits leave out idle warehouse time and statements under about 100 ms, lag up
--   to 8 hours and are missing on adaptive warehouses; serverless credits (tasks, pipes, clustering) are not in
--   them. Statements that touch no table (or only views and stages) are not in any row. Compute in the window
--   and storage a month are never added together.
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
  SELECT ah.query_id, f.value:objectId::NUMBER AS table_id, f.value:objectName::STRING AS object_name, FALSE AS is_write
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(input => ah.base_objects_accessed) f
  WHERE ah.query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND ah.query_start_time < __AS_OF_DATE__
    AND UPPER(f.value:objectDomain::STRING) IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE')
  UNION ALL
  SELECT ah.query_id, f.value:objectId::NUMBER, f.value:objectName::STRING, TRUE
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(input => ah.objects_modified) f
  WHERE ah.query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND ah.query_start_time < __AS_OF_DATE__
    AND UPPER(f.value:objectDomain::STRING) IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE')
),
-- one row per statement and table: a write wins when the statement also read it
qt AS (
  SELECT query_id, table_id, MAX(object_name) AS object_name, BOOLOR_AGG(is_write) AS is_write
  FROM acc WHERE table_id IS NOT NULL GROUP BY 1, 2
),
qa AS (
  SELECT query_id, SUM(credits_attributed_compute + COALESCE(credits_used_query_acceleration, 0)) AS credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
  GROUP BY 1
),
shares AS (
  SELECT qt.*, COALESCE(qa.credits, 0) / COUNT(*) OVER (PARTITION BY qt.query_id) AS credits_share,
         COALESCE(qa.credits, 0) AS credits_full
  FROM qt LEFT JOIN qa ON qa.query_id = qt.query_id
),
used AS (
  SELECT table_id, MAX(object_name) AS object_name,
         COUNT_IF(NOT is_write) AS read_queries, COUNT_IF(is_write) AS write_queries,
         SUM(IFF(NOT is_write, credits_share, 0)) AS read_credits, SUM(IFF(is_write, credits_share, 0)) AS write_credits,
         SUM(IFF(NOT is_write, credits_full, 0)) AS read_credits_full, SUM(IFF(is_write, credits_full, 0)) AS write_credits_full
  FROM shares GROUP BY 1
),
-- every live table, used or not, and used tables that are gone since
t AS (
  SELECT COALESCE(l.table_id, u.table_id) AS table_id,
         COALESCE(l.database_name, SPLIT_PART(u.object_name, '.', 1)) AS database_name,
         COALESCE(l.schema_name, SPLIT_PART(u.object_name, '.', 2)) AS schema_name,
         COALESCE(l.table_name, SPLIT_PART(u.object_name, '.', 3)) AS table_name,
         l.table_id IS NULL AS table_dropped,
         COALESCE(u.read_queries, 0) AS read_queries, COALESCE(u.write_queries, 0) AS write_queries,
         COALESCE(u.read_credits, 0) AS read_credits, COALESCE(u.write_credits, 0) AS write_credits,
         COALESCE(u.read_credits_full, 0) AS read_credits_full, COALESCE(u.write_credits_full, 0) AS write_credits_full,
         (COALESCE(l.active_bytes, 0) + COALESCE(l.time_travel_bytes, 0) + COALESCE(l.failsafe_bytes, 0)) AS storage_bytes
  FROM sf_storage_live_tables l
  FULL OUTER JOIN used u ON u.table_id = l.table_id
),
ranked AS (
  SELECT t.*, ROW_NUMBER() OVER (ORDER BY read_credits + write_credits DESC, storage_bytes DESC, table_id) AS cost_rank
  FROM t
),
rows_out AS (
  -- the costliest tables one by one
  SELECT 'table' AS row_level, FALSE AS is_total_row, database_name, schema_name, table_name, table_id, table_dropped,
         1 AS tables, read_queries, write_queries, read_credits, write_credits, read_credits_full, write_credits_full,
         storage_bytes, cost_rank
  FROM ranked WHERE cost_rank <= :max_tables
  UNION ALL
  -- the rest in one row, so the table rows still add up to the account
  SELECT 'table', FALSE, '(other tables)', NULL, NULL, NULL, NULL, COUNT(*), SUM(read_queries), SUM(write_queries),
         SUM(read_credits), SUM(write_credits), NULL, NULL, SUM(storage_bytes), NULL
  FROM ranked WHERE cost_rank > :max_tables HAVING COUNT(*) > 0
  UNION ALL
  SELECT 'schema', TRUE, database_name, schema_name, NULL, NULL, NULL, COUNT(*), SUM(read_queries), SUM(write_queries),
         SUM(read_credits), SUM(write_credits), NULL, NULL, SUM(storage_bytes), NULL
  FROM t GROUP BY database_name, schema_name
  UNION ALL
  SELECT 'database', TRUE, database_name, NULL, NULL, NULL, NULL, COUNT(*), SUM(read_queries), SUM(write_queries),
         SUM(read_credits), SUM(write_credits), NULL, NULL, SUM(storage_bytes), NULL
  FROM t GROUP BY database_name
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, row_level, is_total_row,
       database_name, schema_name, table_name, table_id, table_dropped, tables,
       IFF(table_name IS NULL, NULL, database_name || '.' || schema_name || '.' || table_name) AS table_fqn,
       -- no access history at all: the compute cannot be told, never a $0
       IFF(seen.n = 0, NULL, read_queries) AS read_queries, IFF(seen.n = 0, NULL, write_queries) AS write_queries,
       IFF(seen.n = 0, NULL, read_credits) AS read_credits, IFF(seen.n = 0, NULL, write_credits) AS write_credits,
       IFF(seen.n = 0, NULL, read_credits * __CREDIT_PRICE__) AS est_read_usd_list,
       IFF(seen.n = 0, NULL, write_credits * __CREDIT_PRICE__) AS est_write_usd_list,
       IFF(seen.n = 0, NULL, (read_credits + write_credits) * __CREDIT_PRICE__) AS est_compute_usd_list,
       -- the whole cost of the statements that touched the table, not split: overlaps between tables, never added
       IFF(seen.n = 0, NULL, read_credits_full * __CREDIT_PRICE__) AS full_read_usd_list,
       IFF(seen.n = 0, NULL, write_credits_full * __CREDIT_PRICE__) AS full_write_usd_list,
       storage_bytes / POWER(1024, 3) AS storage_gb,
       storage_bytes / POWER(1024, 4) * __STORAGE_PRICE_TB_MONTH__ AS est_storage_usd_month,
       cost_rank,
       IFF(__CREDIT_PRICE__ IS NULL, 'unpriced', 'priced') AS price_basis,
       IFF(seen.n = 0, 'no_access_history', NULL) AS not_assessed_reason,
       IFF(seen.n = 0, 'NOT_ASSESSED', 'OK') AS status
FROM rows_out CROSS JOIN (SELECT COUNT(*) AS n FROM acc) seen
ORDER BY CASE row_level WHEN 'database' THEN 0 WHEN 'schema' THEN 1 ELSE 2 END, est_compute_usd_list DESC NULLS LAST
