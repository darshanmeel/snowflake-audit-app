-- query_id: sf_storage_table_rows_monthly
-- title: Rows added and removed per table and month
-- domain: storage   tier: deep
-- entity: tables = table_fqn
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.TABLE_DML_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :top_tables (default 500) tables with the largest net change of rows that are listed
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one table in one month: rows added, removed and changed by statements, and their
--   difference. It stands for growth: Snowflake keeps no size per table over time.
-- healthy: n/a - inventory
-- investigate_if: n/a - inventory
-- actions: n/a - inventory, nothing to act on
-- next: none
-- caveats: TABLE_DML_HISTORY lags up to 6 hours, leaves out hybrid tables and background maintenance. Rows are
--   not bytes. A table made by CREATE TABLE AS can miss its first rows. The first month in the list may not be
--   whole.
WITH m AS (
  SELECT table_id, MAX_BY(database_name || '.' || schema_name || '.' || table_name, start_time) AS table_fqn,
         DATE_TRUNC('month', start_time) AS month_start, COUNT(DISTINCT DATE(start_time)) AS active_days,
         SUM(rows_added) AS rows_added, SUM(rows_removed) AS rows_removed, SUM(rows_updated) AS rows_updated
  FROM SNOWFLAKE.ACCOUNT_USAGE.TABLE_DML_HISTORY
  WHERE start_time >= DATEADD(month, -12, DATE_TRUNC('month', __AS_OF_DATE__)) AND start_time < __AS_OF_DATE__
  GROUP BY table_id, DATE_TRUNC('month', start_time)
),
top AS (
  SELECT table_id, SUM(ABS(COALESCE(rows_added, 0) - COALESCE(rows_removed, 0))) AS moved
  FROM m GROUP BY table_id
  QUALIFY ROW_NUMBER() OVER (ORDER BY moved DESC, table_id) <= :top_tables
),
last_name AS (
  SELECT table_id, MAX_BY(table_fqn, month_start) AS table_fqn FROM m GROUP BY table_id
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, n.table_fqn, TO_VARCHAR(m.table_id) AS table_id, SPLIT_PART(n.table_fqn, '.', 1) AS database_name,
       m.month_start, m.month_start = DATE_TRUNC('month', __AS_OF_DATE__) AS is_partial_month, m.active_days,
       m.rows_added, m.rows_removed, m.rows_updated, COALESCE(m.rows_added, 0) - COALESCE(m.rows_removed, 0) AS net_rows, 'OK' AS status
FROM m
JOIN top ON top.table_id = m.table_id
JOIN last_name n ON n.table_id = m.table_id
ORDER BY n.table_fqn, m.month_start
