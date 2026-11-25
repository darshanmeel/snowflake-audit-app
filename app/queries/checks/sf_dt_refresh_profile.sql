-- query_id: sf_dt_refresh_profile
-- title: Dynamic tables: how often, how long and how much data
-- domain: jobs_pipelines   tier: standard
-- entity: dynamic tables = dt_full_name
-- windowed: yes
-- empty_if: no_activity
-- reads: SNOWFLAKE.ACCOUNT_USAGE.DYNAMIC_TABLE_REFRESH_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.TABLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one dynamic table that refreshed in the window. target_lag_seconds is how late the
--   table may be (empty for TARGET_LAG = DOWNSTREAM); refresh_every_s is the usual time between two
--   refreshes. data_refreshes changed the table, no_data_refreshes found nothing new and used no
--   warehouse. run_p50_s, run_p90_s and run_max_s are how long a refresh that changed data took, run_hours
--   their total; queued_s is the time they waited for the warehouse.
--   runs_5m, runs_15m, runs_30m and runs_60m count the runs of at least that many minutes (one of an hour is
--   in all four). rows_inserted, rows_deleted and
--   rows_copied add up the refresh statistics (an update counts as one inserted and one deleted row;
--   copied rows are rewritten unchanged); rows_changed_per_run and largest_run_rows are inserted plus
--   deleted. table_rows and table_gb are the size of the table now.
-- healthy: n/a - inventory: the shape of the refreshes, never a finding by itself.
-- investigate_if: n/a - inventory. A table that refreshes far more often than anyone reads it, or copies
--   many more rows than it changes, is worth a longer TARGET_LAG or a rewrite that clusters the changes.
-- actions: n/a - inventory, nothing to act on
-- next: sf_dt_cost, sf_dt_refresh_failures_and_lag, sf_dt_unread_refresh_cost
-- caveats: failed, canceled and skipped refreshes are left out of the run times and rows (they are in
--   sf_dt_refresh_failures_and_lag). A refresh whose statistics Snowflake did not record counts as a run
--   with no rows; runs_with_rows counts those that have them. The history lags up to 3 hours. The size is
--   the live table's of that name; a dropped table has none.
WITH size_now AS (
  SELECT table_catalog || '.' || table_schema || '.' || table_name AS dt_full_name,
         MAX(TO_VARCHAR(table_id)) AS dt_id, MAX(table_owner) AS owner,
         MAX(row_count) AS table_rows, MAX(bytes) AS table_bytes
  FROM SNOWFLAKE.ACCOUNT_USAGE.TABLES
  WHERE deleted IS NULL
  GROUP BY 1
),
r AS (
  SELECT database_name || '.' || schema_name || '.' || name AS dt_full_name,
         name AS dt_name, database_name, schema_name, refresh_action, target_lag_sec, refresh_start_time,
         refresh_action <> 'NO_DATA' AS has_data,
         DATEDIFF('millisecond', refresh_start_time, refresh_end_time) / 1000 AS run_s,
         statistics:numInsertedRows::NUMBER AS ins, statistics:numDeletedRows::NUMBER AS del,
         statistics:numCopiedRows::NUMBER AS cop, statistics:numAddedPartitions::NUMBER AS parts_added,
         statistics:numRemovedPartitions::NUMBER AS parts_removed, statistics:queuedTimeMs::NUMBER AS queued_ms,
         DATEDIFF('second', LAG(refresh_start_time) OVER (PARTITION BY database_name, schema_name, name
                                                          ORDER BY refresh_start_time), refresh_start_time) AS gap_s
  FROM SNOWFLAKE.ACCOUNT_USAGE.DYNAMIC_TABLE_REFRESH_HISTORY
  WHERE data_timestamp >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND data_timestamp < __AS_OF_DATE__
    AND state = 'SUCCEEDED'
),
t AS (
  SELECT dt_full_name, MAX(dt_name) AS dt_name, MAX(database_name) AS database_name, MAX(schema_name) AS schema_name,
         MAX_BY(target_lag_sec, refresh_start_time) AS target_lag_seconds,
         COUNT(*) AS refreshes,
         COUNT_IF(has_data) AS data_refreshes,
         COUNT_IF(NOT has_data) AS no_data_refreshes,
         COUNT_IF(refresh_action IN ('FULL', 'REINITIALIZE')) AS full_refreshes,
         MEDIAN(gap_s) AS refresh_every_s,
         MEDIAN(IFF(has_data, run_s, NULL)) AS run_p50_s,
         APPROX_PERCENTILE(IFF(has_data, run_s, NULL), 0.9) AS run_p90_s,
         MAX(IFF(has_data, run_s, NULL)) AS run_max_s,
         SUM(IFF(has_data, run_s, NULL)) / 3600 AS run_hours,
         COUNT_IF(has_data AND run_s >= 300) AS runs_5m, COUNT_IF(has_data AND run_s >= 900) AS runs_15m,
         COUNT_IF(has_data AND run_s >= 1800) AS runs_30m, COUNT_IF(has_data AND run_s >= 3600) AS runs_60m,
         SUM(IFF(has_data, queued_ms, NULL)) / 1000 AS queued_s,
         COUNT_IF(has_data AND ins IS NOT NULL) AS runs_with_rows,
         SUM(IFF(has_data, ins, NULL)) AS rows_inserted,
         SUM(IFF(has_data, del, NULL)) AS rows_deleted,
         SUM(IFF(has_data, cop, NULL)) AS rows_copied,
         MAX(IFF(has_data, ins + COALESCE(del, 0), NULL)) AS largest_run_rows,
         SUM(IFF(has_data, parts_added, NULL)) AS partitions_added,
         SUM(IFF(has_data, parts_removed, NULL)) AS partitions_removed,
         MAX(refresh_start_time) AS last_refresh_time
  FROM r
  GROUP BY dt_full_name
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id,
       t.dt_full_name, dt_name, s.dt_id, database_name, schema_name, s.owner,
       target_lag_seconds, refresh_every_s, refreshes, ROUND(refreshes / :period_days, 1) AS refreshes_per_day,
       data_refreshes, no_data_refreshes, full_refreshes,
       ROUND(100 * no_data_refreshes / NULLIF(refreshes, 0), 1) AS no_data_pct,
       ROUND(run_p50_s, 1) AS run_p50_s, ROUND(run_p90_s, 1) AS run_p90_s, ROUND(run_max_s, 1) AS run_max_s,
       ROUND(run_hours, 2) AS run_hours, ROUND(queued_s, 1) AS queued_s,
       runs_5m, runs_15m, runs_30m, runs_60m,
       runs_with_rows, rows_inserted, rows_deleted, rows_copied,
       ROUND((rows_inserted + COALESCE(rows_deleted, 0)) / NULLIF(runs_with_rows, 0)) AS rows_changed_per_run,
       largest_run_rows, partitions_added, partitions_removed,
       s.table_rows, ROUND(s.table_bytes / POWER(1024, 3), 3) AS table_gb,
       last_refresh_time, 'OK' AS status
FROM t
LEFT JOIN size_now s ON s.dt_full_name = t.dt_full_name
ORDER BY run_hours DESC NULLS LAST, t.dt_full_name
