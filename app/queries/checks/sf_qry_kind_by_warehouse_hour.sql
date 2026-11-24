-- query_id: sf_qry_kind_by_warehouse_hour
-- title: What each warehouse runs at each hour of the day: reads, writes, DDL
-- domain: performance   tier: standard
-- entity: warehouses = warehouse_id
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export date
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one kind of statement on one warehouse at one hour of the day (UTC), over the whole
--   window. active_days = days with at least one.
-- healthy: n/a - inventory
-- investigate_if: n/a - inventory
-- actions: n/a - inventory, nothing to act on
-- next: none
-- caveats: UTC hours. At most 24 x 6 rows per warehouse. Statements that use no warehouse are left out.
--   QUERY_HISTORY lags up to 45 minutes.
WITH q AS (
  SELECT warehouse_id, warehouse_name, HOUR(start_time) AS hour_of_day, DATE(start_time) AS d, total_elapsed_time, bytes_scanned,
         -- the same kinds as query_workload_mix_hours
         CASE
           WHEN query_type = 'SELECT' THEN 'read'
           WHEN query_type IN ('SHOW', 'DESCRIBE', 'DESCRIBE_QUERY', 'USE', 'SET', 'UNSET', 'ALTER_SESSION',
                               'LIST_FILES', 'EXPLAIN', 'COMMIT', 'ROLLBACK', 'BEGIN_TRANSACTION')
             OR query_type LIKE 'SHOW%' OR query_type LIKE 'DESC%' THEN 'metadata'
           WHEN query_type IN ('INSERT', 'UPDATE', 'DELETE', 'MERGE', 'MULTI_TABLE_INSERT', 'COPY', 'UNLOAD',
                               'CREATE_TABLE_AS_SELECT', 'TRUNCATE_TABLE', 'PUT_FILES', 'GET_FILES', 'REMOVE_FILES') THEN 'dml'
           WHEN query_type LIKE 'CREATE%' OR query_type LIKE 'ALTER%' OR query_type LIKE 'DROP%'
             OR query_type LIKE 'UNDROP%' OR query_type LIKE 'RENAME%' OR query_type IN ('GRANT', 'REVOKE') THEN 'ddl'
           WHEN query_type IN ('CALL', 'EXECUTE_STREAMLIT', 'EXECUTE_TASK') OR query_type LIKE 'EXECUTE%' THEN 'procedural'
           ELSE 'other'
         END AS statement_kind
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND warehouse_id IS NOT NULL
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, MAX(warehouse_name) AS warehouse_name, TO_VARCHAR(warehouse_id) AS warehouse_id,
       hour_of_day, statement_kind, COUNT(*) AS queries, COUNT(DISTINCT d) AS active_days,
       SUM(total_elapsed_time) / 3600000 AS elapsed_hours, SUM(bytes_scanned) AS bytes_scanned, 'OK' AS status
FROM q
GROUP BY warehouse_id, hour_of_day, statement_kind
ORDER BY queries DESC
