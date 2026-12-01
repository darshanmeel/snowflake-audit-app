-- query_id: overview_daily_credits_trend
-- title: Daily net-credit trend by account
-- domain: cost   tier: standard
-- entity: days = usage_date
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.METERING_DAILY_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: One row = one account + day's total net credit usage. Use this as the detail behind
--   the daily spend trend chart.
-- healthy: n/a - inventory
-- investigate_if: n/a - inventory
-- actions: n/a - inventory, nothing to act on
-- next: none
-- caveats: Credits billed per day, after the cloud-services adjustment. Every day of the window has a row; a
--   day with no usage reads 0, and a window with none at all has no rows.
WITH days AS (
  SELECT DATEADD(day, -seq4() - 1, __AS_OF_DATE__) AS usage_date
  FROM TABLE(GENERATOR(ROWCOUNT => 400))
),
m AS (
  SELECT usage_date, SUM(credits_billed) AS net_credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.METERING_DAILY_HISTORY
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
