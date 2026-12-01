-- query_id: sf_cost_postgres_daily
-- title: Snowflake Postgres: compute and storage a day
-- domain: cost   tier: standard
-- money: est_compute_usd_list
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.POSTGRES_COMPUTE_USAGE_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.POSTGRES_STORAGE_USAGE_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.POSTGRES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :warn_increase_pct (default 50) increase pct: a window whose compute grew this much reads WARN;
--   :min_spend_usd (default 25) spend usd: least the window needs before it can flag
-- empty_if: view_missing, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account. Built from the live column lists.
-- read_this: one row = one day of the window, every day listed (0 when nothing ran). compute_credits are the
--   Postgres instances' credits that day and est_compute_usd_list prices them; storage_gb_months_standard
--   and _ha are the storage billed (high availability kept apart), in GB-months, not priced here. instances
--   is how many Postgres instances exist now, and window_compute_credits / previous_compute_credits compare
--   the window with the one before (the same on every row).
-- healthy: status = OK when Postgres compute did not grow much, or is small.
-- investigate_if: WARN on every row when the window's compute spend is >= min_spend_usd and grew >=
--   warn_increase_pct against the window before, or is new.
-- actions: 1) list the instances (SHOW POSTGRES INSTANCES) and ask each owner whether it is still used (free);
--   2) move an idle or test instance to a smaller compute family, or turn off high availability (config);
--   3) drop instances nobody uses (spend)
-- next: sf_cost_serverless_features
-- not_assessed_reasons: unpriced: no credit price is available, so the compute cannot be priced
-- caveats: the usage views have no instance column, so spend is for all instances together. Storage
--   is shown in GB-months and not priced, as Postgres storage has its own rate. ACCOUNT_USAGE lags up to
--   3 hours.
WITH days AS (
  SELECT DATEADD(day, -seq4() - 1, __AS_OF_DATE__) AS d
  FROM TABLE(GENERATOR(ROWCOUNT => 400))
),
c AS (
  SELECT DATE(start_time) AS usage_date, SUM(credits_used) AS credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.POSTGRES_COMPUTE_USAGE_HISTORY
  WHERE start_time >= DATEADD(day, -2 * :period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
  GROUP BY 1
),
st AS (
  SELECT DATE(start_time) AS usage_date,
         SUM(total_byte_months_standard) / POWER(1024, 3) AS gb_months_standard,
         SUM(total_byte_months_ha) / POWER(1024, 3) AS gb_months_ha
  FROM SNOWFLAKE.ACCOUNT_USAGE.POSTGRES_STORAGE_USAGE_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
  GROUP BY 1
),
inst AS (
  SELECT COUNT(*) AS instances FROM SNOWFLAKE.ACCOUNT_USAGE.POSTGRES WHERE deleted IS NULL
),
w AS (
  SELECT SUM(IFF(usage_date >= DATEADD(day, -:period_days, __AS_OF_DATE__), credits, 0)) AS window_credits,
         SUM(IFF(usage_date < DATEADD(day, -:period_days, __AS_OF_DATE__), credits, 0)) AS previous_credits
  FROM c
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, dd.d AS usage_date,
       COALESCE(c.credits, 0) AS compute_credits, COALESCE(c.credits, 0) * __CREDIT_PRICE__ AS est_compute_usd_list,
       COALESCE(st.gb_months_standard, 0) AS storage_gb_months_standard, COALESCE(st.gb_months_ha, 0) AS storage_gb_months_ha,
       inst.instances, w.window_credits AS window_compute_credits, w.previous_credits AS previous_compute_credits,
       IFF(__CREDIT_PRICE__ IS NULL, 'unpriced', 'priced') AS price_basis,
       CASE WHEN __CREDIT_PRICE__ IS NULL THEN 'unpriced' END AS not_assessed_reason,
       CASE
         WHEN __CREDIT_PRICE__ IS NULL THEN 'NOT_ASSESSED'
         WHEN w.window_credits * __CREDIT_PRICE__ >= :min_spend_usd
              AND (w.previous_credits = 0 OR 100 * (w.window_credits - w.previous_credits) / w.previous_credits >= :warn_increase_pct)
           THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM days dd
LEFT JOIN c ON c.usage_date = dd.d
LEFT JOIN st ON st.usage_date = dd.d
CROSS JOIN inst
CROSS JOIN w
WHERE dd.d >= DATEADD(day, -:period_days, __AS_OF_DATE__)
  AND (w.window_credits > 0 OR w.previous_credits > 0 OR inst.instances > 0)
ORDER BY usage_date
