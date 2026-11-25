-- query_id: sf_dt_daily
-- title: Dynamic tables, day by day: refreshes, time, rows and cost
-- domain: jobs_pipelines   tier: standard
-- money: est_dt_usd_list
-- entity: dynamic tables = dt_full_name, usage_date
-- windowed: yes
-- empty_if: no_activity
-- reads: SNOWFLAKE.ACCOUNT_USAGE.DYNAMIC_TABLE_REFRESH_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one dynamic table on one UTC day it refreshed. refreshes counts every finished attempt,
--   data_refreshes those that changed data, failed_refreshes those that failed, were canceled or whose input
--   failed. run_p50_s and run_max_s are how long the ones that changed data took. rows_changed is inserted
--   plus deleted rows. est_dt_usd_list is the compute Snowflake attributed to the day's refreshes, the same
--   rule as sf_dt_cost, so the days add up to it.
-- healthy: n/a - reference feed for the table's own page, every row reads OK.
-- investigate_if: n/a - reference feed. A day whose cost or run time stands out is worth a look at what
--   changed upstream.
-- actions: n/a - reference feed, nothing to act on
-- next: sf_dt_cost, sf_dt_refresh_profile
-- caveats: the cost leaves out warehouse idle time and refreshes under about 100 ms, and is empty on a day whose
--   refreshes did work but have no attribution. A refresh that found no new data uses no warehouse. The history
--   lags up to 3 hours, attribution up to 8. Days with no refresh have no row.
WITH r AS (
  SELECT database_name || '.' || schema_name || '.' || name AS dt_full_name, DATE(data_timestamp) AS usage_date,
         query_id, state, refresh_action <> 'NO_DATA' AS has_data,
         DATEDIFF('millisecond', refresh_start_time, refresh_end_time) / 1000 AS run_s,
         statistics:numInsertedRows::NUMBER AS ins, statistics:numDeletedRows::NUMBER AS del
  FROM SNOWFLAKE.ACCOUNT_USAGE.DYNAMIC_TABLE_REFRESH_HISTORY
  WHERE data_timestamp >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND data_timestamp < __AS_OF_DATE__
    AND state NOT IN ('SCHEDULED', 'EXECUTING')
),
attr AS (
  SELECT COALESCE(root_query_id, query_id) AS refresh_query_id,
         SUM(credits_attributed_compute + COALESCE(credits_used_query_acceleration, 0)) AS credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND start_time < DATEADD(day, 1, __AS_OF_DATE__)
  GROUP BY 1
),
d AS (
  SELECT r.dt_full_name, r.usage_date,
         COUNT(*) AS refreshes,
         COUNT_IF(r.state = 'SUCCEEDED' AND r.has_data) AS data_refreshes,
         COUNT_IF(r.state IN ('FAILED', 'UPSTREAM_FAILED', 'CANCELLED')) AS failed_refreshes,
         MEDIAN(IFF(r.state = 'SUCCEEDED' AND r.has_data, r.run_s, NULL)) AS run_p50_s,
         MAX(IFF(r.state = 'SUCCEEDED' AND r.has_data, r.run_s, NULL)) AS run_max_s,
         SUM(IFF(r.state = 'SUCCEEDED' AND r.has_data, r.run_s, NULL)) / 3600 AS run_hours,
         SUM(IFF(r.state = 'SUCCEEDED' AND r.has_data, r.ins + COALESCE(r.del, 0), NULL)) AS rows_changed,
         SUM(a.credits) AS credits,
         COUNT_IF(a.refresh_query_id IS NOT NULL) AS attributed_refreshes
  FROM r LEFT JOIN attr a ON a.refresh_query_id = r.query_id
  GROUP BY 1, 2
),
priced AS (
  SELECT d.*, IFF(attributed_refreshes = 0 AND data_refreshes > 0, NULL, COALESCE(credits, 0)) AS day_credits FROM d
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, usage_date, dt_full_name,
       refreshes, data_refreshes, failed_refreshes, ROUND(run_p50_s, 1) AS run_p50_s, ROUND(run_max_s, 1) AS run_max_s,
       ROUND(run_hours, 3) AS run_hours, rows_changed, day_credits AS credits,
       day_credits * __CREDIT_PRICE__ AS est_dt_usd_list,
       IFF(__CREDIT_PRICE__ IS NULL, 'unpriced', 'priced') AS price_basis, 'OK' AS status
FROM priced
ORDER BY dt_full_name, usage_date
