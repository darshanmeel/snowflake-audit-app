-- query_id: sf_query_duration_daily
-- title: How long queries ran, by day, warehouse, user, role and kind
-- domain: performance   tier: standard
-- entity: query groups = usage_date, warehouse_id, user_name, role_name, work_kind
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.DYNAMIC_TABLE_REFRESH_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :row_cap (default 500000) rows: the export keeps at most this many, the warehouse rows first, then
--   the user rows with the longest queries
-- empty_if: role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one UTC day, warehouse, user, role and kind of work, or, with is_total_row = TRUE
--   (row_level 'warehouse'), one day, warehouse and kind for all users together, kept whole when the user
--   rows are cut. The counts split the queries by
--   how long they took from submit to end (TOTAL_ELAPSED_TIME, waiting included), each query in one band:
--   under_1m, m1_to_5, m5_to_15, m15_to_30, m30_to_60 and over_60m. queries is their sum. mostly_waited
--   counts the queries of 5 minutes and more that spent over half of it queued, blocked by a lock or waiting
--   for the warehouse to start. elapsed_h is the total time, max_elapsed_s the longest. work_kind is SELECT,
--   MERGE, INSERT, UPDATE, DELETE, COPY, CTAS (a table made from a query), DDL, CALL, Dynamic table (a
--   refresh), or Other.
-- healthy: n/a - reference feed, every row reads OK.
-- investigate_if: n/a - reference feed. Queries over 30 minutes on one warehouse or by one user are the ones
--   to open in sf_query_long_running.
-- actions: n/a - reference feed, nothing to act on
-- next: sf_query_long_running, sf_query_failed_by_error
-- caveats: only statements that ran on a warehouse. A statement counts on the day it started. A procedure's
--   CALL lasts as long as the statements inside it, and both count. A failed or cancelled query counts by the
--   time it took; failed_queries says how many. QUERY_HISTORY lags up to 45 minutes, so the last day can be
--   partial. A query still running is not in it. Days with no query have no row.
WITH dt AS (
  SELECT DISTINCT query_id
  FROM SNOWFLAKE.ACCOUNT_USAGE.DYNAMIC_TABLE_REFRESH_HISTORY
  WHERE refresh_start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND query_id IS NOT NULL
),
q AS (
  SELECT DATE(q.start_time) AS usage_date, q.start_time, TO_VARCHAR(q.warehouse_id) AS warehouse_id, q.warehouse_name,
         q.user_name, q.role_name,
         CASE WHEN dt.query_id IS NOT NULL OR UPPER(q.query_type) LIKE '%DYNAMIC_TABLE%REFRESH%'
                OR UPPER(q.query_type) LIKE '%REFRESH%DYNAMIC_TABLE%' THEN 'Dynamic table'
              WHEN UPPER(q.query_type) IN ('SELECT', 'MERGE', 'INSERT', 'UPDATE', 'DELETE', 'COPY', 'CALL') THEN UPPER(q.query_type)
              WHEN UPPER(q.query_type) = 'CREATE_TABLE_AS_SELECT' THEN 'CTAS'
              WHEN UPPER(q.query_type) LIKE 'CREATE%' OR UPPER(q.query_type) LIKE 'ALTER%' OR UPPER(q.query_type) LIKE 'DROP%'
                OR UPPER(q.query_type) LIKE 'RENAME%' OR UPPER(q.query_type) LIKE 'TRUNCATE%' THEN 'DDL'
              ELSE 'Other' END AS work_kind,
         UPPER(q.execution_status) IN ('FAIL', 'INCIDENT') AS is_failed,
         COALESCE(q.total_elapsed_time, 0) / 1000 AS s,
         (COALESCE(q.queued_overload_time, 0) + COALESCE(q.queued_provisioning_time, 0) + COALESCE(q.queued_repair_time, 0)
          + COALESCE(q.transaction_blocked_time, 0)) / 1000 AS waited_s
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY q
  LEFT JOIN dt ON dt.query_id = q.query_id
  WHERE q.start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND q.start_time < __AS_OF_DATE__
    AND q.warehouse_id IS NOT NULL
),
wh AS (
  -- one name per warehouse, so a rename mid-window does not split its days
  SELECT warehouse_id, MAX_BY(warehouse_name, start_time) AS warehouse_name FROM q GROUP BY warehouse_id
),
-- one scan for both grains: per user and role, and per warehouse for all of them
g AS (
  SELECT usage_date, warehouse_id, user_name, role_name, work_kind,
         GROUPING(user_name) = 1 AS is_total_row,
         COUNT(*) AS queries, COUNT_IF(is_failed) AS failed_queries,
         COUNT_IF(s < 60) AS under_1m,
         COUNT_IF(s >= 60 AND s < 300) AS m1_to_5,
         COUNT_IF(s >= 300 AND s < 900) AS m5_to_15,
         COUNT_IF(s >= 900 AND s < 1800) AS m15_to_30,
         COUNT_IF(s >= 1800 AND s < 3600) AS m30_to_60,
         COUNT_IF(s >= 3600) AS over_60m,
         COUNT_IF(s >= 300 AND waited_s > s / 2) AS mostly_waited,
         SUM(s) / 3600 AS elapsed_h, MAX(s) AS max_elapsed_s
  FROM q
  GROUP BY GROUPING SETS ((usage_date, warehouse_id, user_name, role_name, work_kind), (usage_date, warehouse_id, work_kind))
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, g.usage_date, g.warehouse_id, wh.warehouse_name,
       g.user_name, g.role_name, g.work_kind, g.is_total_row, IFF(g.is_total_row, 'warehouse', 'user') AS row_level, g.queries, g.failed_queries, g.under_1m, g.m1_to_5, g.m5_to_15,
       g.m15_to_30, g.m30_to_60, g.over_60m, g.mostly_waited, ROUND(g.elapsed_h, 4) AS elapsed_h,
       ROUND(g.max_elapsed_s, 1) AS max_elapsed_s, 'OK' AS status
FROM g
LEFT JOIN wh ON wh.warehouse_id = g.warehouse_id
QUALIFY ROW_NUMBER() OVER (ORDER BY IFF(g.is_total_row, 0, 1), g.max_elapsed_s DESC, g.queries DESC, g.usage_date, g.warehouse_id, g.user_name, g.role_name, g.work_kind) <= :row_cap
ORDER BY IFF(g.is_total_row, 0, 1), g.max_elapsed_s DESC, g.queries DESC
