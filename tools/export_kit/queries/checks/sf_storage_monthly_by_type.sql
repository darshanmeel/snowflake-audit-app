-- query_id: sf_storage_monthly_by_type
-- title: Storage per month by type, for the account and each database; today's split per schema
-- domain: storage   tier: standard
-- entity: databases = database_name
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.STORAGE_USAGE, SNOWFLAKE.ACCOUNT_USAGE.DATABASE_STORAGE_USAGE_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.TABLE_STORAGE_METRICS, SNOWFLAKE.ACCOUNT_USAGE.TABLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: none
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = the account or a database in one month, or a schema today (row_kind says
--   which). Month rows are the month's
--   average bytes: table_bytes (live data plus Time Travel; the history views do not split them),
--   failsafe_bytes, stage_bytes (account only), hybrid_bytes and archive_bytes. A database's average is
--   over the account's days in that month, so a database created or dropped mid-month counts only the
--   days it held data. Schema rows split live tables today into active, Time Travel, Fail-safe and
--   retained_for_clone bytes. est_storage_usd_month prices total_bytes (archive left out: it has its own
--   rate); a partial month's figure is its average so far, never scaled up. Only the latest full month
--   of the account carries the headline $; the other rows are is_alt_basis so they are never summed.
-- healthy: n/a - inventory (a trend, not a verdict)
-- investigate_if: n/a - inventory; sf_storage_growth_by_database judges growth
-- actions: n/a - inventory; open the Time Travel, Fail-safe, unused and clone checks for what to cut
-- next: sf_storage_growth_by_database
-- caveats: the history views keep a year and lag up to 3 hours. Time Travel and clone bytes exist only
--   as today's snapshot (TABLE_STORAGE_METRICS); dropped tables still in Time Travel or Fail-safe are in
--   the month rows but not in the schema rows.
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
acct_day AS (
  SELECT usage_date,
         COALESCE(storage_bytes, 0) AS table_bytes, COALESCE(failsafe_bytes, 0) AS failsafe_bytes,
         COALESCE(stage_bytes, 0) AS stage_bytes, COALESCE(hybrid_table_storage_bytes, 0) AS hybrid_bytes,
         COALESCE(archive_storage_cool_bytes, 0) + COALESCE(archive_storage_cold_bytes, 0) AS archive_bytes
  FROM SNOWFLAKE.ACCOUNT_USAGE.STORAGE_USAGE
  WHERE usage_date >= DATEADD(month, -12, DATE_TRUNC('month', __AS_OF_DATE__)) AND usage_date < __AS_OF_DATE__
),
m AS (
  SELECT DATE_TRUNC('month', usage_date) AS month_start, COUNT(DISTINCT usage_date) AS days_captured,
         AVG(table_bytes) AS table_bytes, AVG(failsafe_bytes) AS failsafe_bytes, AVG(stage_bytes) AS stage_bytes,
         AVG(hybrid_bytes) AS hybrid_bytes, AVG(archive_bytes) AS archive_bytes
  FROM acct_day
  GROUP BY 1
),
db AS (
  -- summed over the month, divided by the account's days: a database missing on some days counts 0 there
  SELECT DATE_TRUNC('month', d.usage_date) AS month_start, d.database_id,
         MAX_BY(d.database_name, d.usage_date) AS database_name, MAX(d.deleted) AS dropped_at,
         SUM(COALESCE(d.average_database_bytes, 0)) AS table_bytes,
         SUM(COALESCE(d.average_failsafe_bytes, 0)) AS failsafe_bytes,
         SUM(COALESCE(d.average_hybrid_table_storage_bytes, 0)) AS hybrid_bytes,
         -- archive tiers and their Fail-safe: own rate, shown but never priced here
         SUM(COALESCE(d.average_archive_storage_cool_bytes, 0) + COALESCE(d.average_archive_storage_cold_bytes, 0)
             + COALESCE(d.average_archive_storage_cool_failsafe_bytes, 0)
             + COALESCE(d.average_archive_storage_cold_failsafe_bytes, 0)) AS archive_bytes
  FROM SNOWFLAKE.ACCOUNT_USAGE.DATABASE_STORAGE_USAGE_HISTORY d
  WHERE d.usage_date >= DATEADD(month, -12, DATE_TRUNC('month', __AS_OF_DATE__)) AND d.usage_date < __AS_OF_DATE__
  GROUP BY 1, 2
),
months AS (
  SELECT 'account' AS row_kind, month_start, days_captured, CAST(NULL AS VARCHAR) AS database_name,
         CAST(NULL AS VARCHAR) AS database_id, CAST(NULL AS TIMESTAMP_LTZ) AS dropped_at,
         table_bytes, failsafe_bytes, stage_bytes, hybrid_bytes, archive_bytes
  FROM m
  UNION ALL
  SELECT 'database', db.month_start, m.days_captured, db.database_name, TO_VARCHAR(db.database_id), db.dropped_at,
         db.table_bytes / NULLIF(m.days_captured, 0), db.failsafe_bytes / NULLIF(m.days_captured, 0), 0,
         db.hybrid_bytes / NULLIF(m.days_captured, 0), db.archive_bytes / NULLIF(m.days_captured, 0)
  FROM db JOIN m ON m.month_start = db.month_start
),
headline AS (
  -- the latest full month, or the latest month when the history holds no full one
  SELECT COALESCE(MAX(IFF(month_start < DATE_TRUNC('month', __AS_OF_DATE__) AND days_captured >= DAY(LAST_DAY(month_start)),
                          month_start, NULL)), MAX(month_start)) AS month_start
  FROM m
),
schemas AS (
  SELECT database_name, MAX(TO_VARCHAR(database_id)) AS database_id, schema_name, MAX(TO_VARCHAR(schema_id)) AS schema_id,
         SUM(active_bytes) AS active_bytes, SUM(time_travel_bytes) AS time_travel_bytes,
         SUM(failsafe_bytes) AS failsafe_bytes, SUM(retained_for_clone_bytes) AS retained_for_clone_bytes,
         SUM(IFF(is_hybrid, total_bytes, 0)) AS hybrid_bytes, COUNT(*) AS tables
  FROM sf_storage_live_tables
  GROUP BY database_name, schema_name
),
rows_all AS (
  SELECT mo.row_kind, mo.month_start, mo.days_captured, mo.database_name, mo.database_id, mo.dropped_at,
         CAST(NULL AS VARCHAR) AS schema_name, CAST(NULL AS VARCHAR) AS schema_id, CAST(NULL AS NUMBER) AS tables,
         mo.table_bytes, CAST(NULL AS DOUBLE) AS active_bytes, CAST(NULL AS DOUBLE) AS time_travel_bytes,
         mo.failsafe_bytes, CAST(NULL AS DOUBLE) AS retained_for_clone_bytes, mo.stage_bytes, mo.hybrid_bytes, mo.archive_bytes,
         mo.table_bytes + mo.failsafe_bytes + mo.stage_bytes + mo.hybrid_bytes AS priced_bytes,
         NOT (mo.row_kind = 'account' AND mo.month_start = h.month_start) AS is_alt_basis
  FROM months mo CROSS JOIN headline h
  UNION ALL
  SELECT 'schema', DATE_TRUNC('month', __AS_OF_DATE__), NULL, database_name, database_id, NULL,
         schema_name, schema_id, tables,
         active_bytes + time_travel_bytes, active_bytes, time_travel_bytes,
         failsafe_bytes, retained_for_clone_bytes, 0, hybrid_bytes, 0,
         active_bytes + time_travel_bytes + failsafe_bytes + retained_for_clone_bytes,
         TRUE
  FROM schemas
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id,
       row_kind, month_start,
       row_kind <> 'schema' AND (month_start = DATE_TRUNC('month', __AS_OF_DATE__)
         OR days_captured < DAY(LAST_DAY(month_start))) AS is_partial_month,
       days_captured, database_name, database_id, dropped_at, schema_name, schema_id, tables,
       table_bytes, active_bytes, time_travel_bytes, failsafe_bytes, retained_for_clone_bytes,
       stage_bytes, hybrid_bytes, archive_bytes,
       priced_bytes + archive_bytes AS total_bytes,
       (priced_bytes + archive_bytes) / POWER(1024, 4) AS total_tb,
       priced_bytes / POWER(1024, 4) * __STORAGE_PRICE_TB_MONTH__ AS est_storage_usd_month,
       IFF(__STORAGE_PRICE_TB_MONTH__ IS NULL, 'unpriced', 'priced') AS price_basis,
       is_alt_basis
FROM rows_all
ORDER BY row_kind, month_start DESC, total_bytes DESC NULLS LAST
