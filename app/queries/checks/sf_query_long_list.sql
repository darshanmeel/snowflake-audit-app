-- query_id: sf_query_long_list
-- title: Every long query, one by one
-- domain: performance   tier: deep
-- entity: queries = query_id
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.DYNAMIC_TABLE_REFRESH_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :min_seconds (default 300) seconds: queries that took at least this long are listed; :row_cap
--   (default 100000) rows: the export keeps at most this many, the longest first
-- empty_if: role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one query that took :min_seconds or more from submit to end. The time splits into
--   execution_s, compile_s, queued_s (a full warehouse), start_s (waiting for the warehouse to start) and
--   blocked_s (a lock). spilled_gb and scanned_gb are what it wrote to disk and read; scan_pct is the share of the
--   partitions it read. est_usd_list is the compute Snowflake attributed to it. query_id opens it in Snowsight
--   (Monitoring, Query History) with its text and profile.
-- healthy: n/a - inventory: the queries behind sf_query_duration_daily, never a finding by itself.
-- investigate_if: n/a - inventory. A query mostly queued needs a larger or second cluster, one that spills a
--   larger size, one that scans everything a filter or clustering.
-- actions: n/a - inventory, nothing to act on
-- next: sf_query_long_running, sf_query_remote_spill, sf_query_full_scans
-- caveats: only statements that ran on a warehouse. No query text is read. A procedure's CALL lasts as long as
--   the statements inside it, and both are listed. The cost leaves out idle warehouse time, is empty where
--   Snowflake attributes none (adaptive warehouses), and lags up to 8 hours. QUERY_HISTORY lags up to 45 minutes; a
--   query still running is not in it.
WITH dt AS (
  SELECT DISTINCT query_id
  FROM SNOWFLAKE.ACCOUNT_USAGE.DYNAMIC_TABLE_REFRESH_HISTORY
  WHERE refresh_start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND query_id IS NOT NULL
),
qa AS (
  SELECT query_id, SUM(credits_attributed_compute + COALESCE(credits_used_query_acceleration, 0)) AS credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
  GROUP BY 1
),
q AS (
  SELECT q.*, dt.query_id IS NOT NULL AS is_refresh, COALESCE(q.total_elapsed_time, 0) / 1000 AS s
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY q
  LEFT JOIN dt ON dt.query_id = q.query_id
  WHERE q.start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND q.start_time < __AS_OF_DATE__
    AND q.warehouse_id IS NOT NULL AND q.total_elapsed_time >= :min_seconds * 1000
),
wh AS (
  SELECT warehouse_id, MAX_BY(warehouse_name, start_time) AS warehouse_name FROM q GROUP BY warehouse_id
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, DATE(q.start_time) AS usage_date, q.start_time,
       q.query_id, q.query_parameterized_hash, TO_VARCHAR(q.warehouse_id) AS warehouse_id, wh.warehouse_name,
       q.warehouse_size, q.user_name, q.role_name,
       -- the same kinds as sf_query_duration_daily
       CASE WHEN q.is_refresh OR UPPER(q.query_type) LIKE '%DYNAMIC_TABLE%REFRESH%'
              OR UPPER(q.query_type) LIKE '%REFRESH%DYNAMIC_TABLE%' THEN 'Dynamic table'
            WHEN UPPER(q.query_type) IN ('SELECT', 'MERGE', 'INSERT', 'UPDATE', 'DELETE', 'COPY', 'CALL') THEN UPPER(q.query_type)
            WHEN UPPER(q.query_type) = 'CREATE_TABLE_AS_SELECT' THEN 'CTAS'
            WHEN UPPER(q.query_type) LIKE 'CREATE%' OR UPPER(q.query_type) LIKE 'ALTER%' OR UPPER(q.query_type) LIKE 'DROP%'
              OR UPPER(q.query_type) LIKE 'RENAME%' OR UPPER(q.query_type) LIKE 'TRUNCATE%' THEN 'DDL'
            ELSE 'Other' END AS work_kind,
       q.execution_status, q.error_code, ROUND(q.s, 1) AS elapsed_s,
       ROUND(COALESCE(q.execution_time, 0) / 1000, 1) AS execution_s,
       ROUND(COALESCE(q.compilation_time, 0) / 1000, 1) AS compile_s,
       ROUND(COALESCE(q.queued_overload_time, 0) / 1000, 1) AS queued_s,
       ROUND((COALESCE(q.queued_provisioning_time, 0) + COALESCE(q.queued_repair_time, 0)) / 1000, 1) AS start_s,
       ROUND(COALESCE(q.transaction_blocked_time, 0) / 1000, 1) AS blocked_s,
       ROUND(COALESCE(q.bytes_scanned, 0) / POWER(1024, 3), 2) AS scanned_gb,
       ROUND(100 * q.partitions_scanned / NULLIF(q.partitions_total, 0), 1) AS scan_pct,
       ROUND((COALESCE(q.bytes_spilled_to_local_storage, 0) + COALESCE(q.bytes_spilled_to_remote_storage, 0)) / POWER(1024, 3), 2) AS spilled_gb,
       q.rows_produced, qa.credits, qa.credits * __CREDIT_PRICE__ AS est_usd_list,
       IFF(__CREDIT_PRICE__ IS NULL, 'unpriced', 'priced') AS price_basis, 'OK' AS status
FROM q
LEFT JOIN wh ON wh.warehouse_id = q.warehouse_id
LEFT JOIN qa ON qa.query_id = q.query_id
QUALIFY ROW_NUMBER() OVER (ORDER BY q.s DESC, q.query_id) <= :row_cap
ORDER BY q.s DESC, q.query_id
