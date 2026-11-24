-- query_id: sf_query_io_by_shape
-- title: What each query pattern reads, writes and returns
-- domain: performance   tier: standard
-- entity: query shapes = query_parameterized_hash
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :top_shapes (default 2000) patterns that are listed, the most bytes read and written first;
--   :warn_gb_read (default 500) GB read in the window, least a pattern needs before it can flag;
--   :warn_gb_per_1k_rows (default 10) GB read per 1,000 rows written or returned, at or above this the
--   row reads WARN
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one query pattern on one warehouse. gb_read = bytes scanned; gb_written = bytes
--   written to tables; gb_result = bytes of the result; rows_out = rows written to tables or files, or
--   returned when it writes none; gb_read_per_1k_rows = GB read for each 1,000 of them, so a high value
--   reads much for little.
-- healthy: status = OK when the pattern reads little, or a lot for what it gives.
-- investigate_if: WARN when a pattern reads at least warn_gb_read in the window and at least
--   warn_gb_per_1k_rows for every 1,000 rows it gives. A pattern that gives one row (a total) can flag.
-- actions: 1) open the pattern and filter on the column the table is ordered by (free); 2) keep the
--   answer of a total that is asked often in a summary table (config); 3) read only new days in a load
--   (config).
-- next: none
-- caveats: failed queries are left out. Rows and bytes are what Snowflake counts for the statement, so
--   bytes written include micro-partitions rewritten by an update or a merge and a small change can
--   write much. Queries answered from the result cache read and write nothing. QUERY_HISTORY lags up to
--   45 minutes.
WITH q AS (
  SELECT query_parameterized_hash, warehouse_id, warehouse_name, query_type, user_name,
         COALESCE(bytes_scanned, 0) AS b_read, COALESCE(bytes_written, 0) AS b_written,
         COALESCE(bytes_written_to_result, 0) AS b_result, COALESCE(bytes_sent_over_the_network, 0) AS b_network,
         COALESCE(rows_inserted, 0) AS r_ins, COALESCE(rows_updated, 0) AS r_upd, COALESCE(rows_deleted, 0) AS r_del,
         COALESCE(rows_unloaded, 0) AS r_unl, COALESCE(rows_produced, 0) AS r_prod, start_time
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND warehouse_id IS NOT NULL AND execution_status = 'SUCCESS' AND query_parameterized_hash IS NOT NULL
),
a AS (
  SELECT query_parameterized_hash, warehouse_id, MAX(warehouse_name) AS warehouse_name, MAX(query_type) AS query_type,
         MAX(user_name) AS user_name, COUNT(DISTINCT user_name) AS users, COUNT(*) AS runs,
         SUM(b_read) / POWER(1024, 3) AS gb_read, SUM(b_written) / POWER(1024, 3) AS gb_written,
         SUM(b_result) / POWER(1024, 3) AS gb_result, SUM(b_network) / POWER(1024, 3) AS gb_network,
         SUM(r_ins) AS rows_inserted, SUM(r_upd) AS rows_updated, SUM(r_del) AS rows_deleted,
         SUM(r_unl) AS rows_unloaded, SUM(r_prod) AS rows_produced, MAX(start_time) AS last_seen
  FROM q
  GROUP BY query_parameterized_hash, warehouse_id
  QUALIFY ROW_NUMBER() OVER (ORDER BY SUM(b_read) + SUM(b_written) DESC, query_parameterized_hash) <= :top_shapes
),
o AS (
  SELECT a.*, IFF(rows_inserted + rows_updated + rows_deleted + rows_unloaded > 0,
                  rows_inserted + rows_updated + rows_deleted + rows_unloaded, rows_produced) AS rows_out
  FROM a
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, query_parameterized_hash, warehouse_name,
       TO_VARCHAR(warehouse_id) AS warehouse_id, query_type, user_name, users, runs, gb_read, gb_written, gb_result, gb_network,
       rows_inserted, rows_updated, rows_deleted, rows_unloaded, rows_produced, rows_out,
       gb_read / NULLIF(rows_out, 0) * 1000 AS gb_read_per_1k_rows, last_seen::TIMESTAMP_NTZ AS last_seen,
       CASE WHEN gb_read >= :warn_gb_read AND (rows_out = 0 OR gb_read / NULLIF(rows_out, 0) * 1000 >= :warn_gb_per_1k_rows)
            THEN 'WARN' ELSE 'OK' END AS status
FROM o
ORDER BY CASE status WHEN 'WARN' THEN 0 ELSE 1 END, gb_read + gb_written DESC
