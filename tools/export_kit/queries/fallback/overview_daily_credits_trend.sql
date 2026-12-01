-- query_id: overview_daily_credits_trend
-- shims: METERING_DAILY_HISTORY
-- reads: INFORMATION_SCHEMA table functions WAREHOUSE_METERING_HISTORY, AUTOMATIC_CLUSTERING_HISTORY, MATERIALIZED_VIEW_REFRESH_HISTORY, SEARCH_OPTIMIZATION_HISTORY, SERVERLESS_TASK_HISTORY, PIPE_USAGE_HISTORY, QUERY_ACCELERATION_HISTORY, REPLICATION_GROUP_USAGE_HISTORY, SERVERLESS_ALERT_HISTORY
-- fallback_note: warehouses and serverless features only (no AI, containers or other services); adaptive warehouses left out; pipes for the last 14 days; cloud services adjusted by the daily 10% rule
-- needs: MONITOR USAGE
WITH days AS (
  SELECT DATEADD(day, -seq4() - 1, __AS_OF_DATE__) AS usage_date
  FROM TABLE(GENERATOR(ROWCOUNT => 400))
),
m AS (
  SELECT usage_date, SUM(credits_billed) AS net_credits
  FROM __SHIM_METERING_DAILY_HISTORY__
  WHERE usage_date >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND usage_date < __AS_OF_DATE__
  GROUP BY usage_date
)
-- every day of the window: a day with no usage is 0, never a gap the chart joins over
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, d.usage_date, COALESCE(m.net_credits, 0) AS net_credits
FROM days d
LEFT JOIN m ON m.usage_date = d.usage_date
WHERE d.usage_date >= DATEADD(day, -:period_days, __AS_OF_DATE__)
  AND EXISTS (SELECT 1 FROM m)
ORDER BY d.usage_date
