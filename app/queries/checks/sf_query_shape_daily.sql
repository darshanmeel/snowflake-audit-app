-- query_id: sf_query_shape_daily
-- title: Spend and runs per day for the costliest query shapes
-- domain: performance   tier: deep
-- entity: query shapes = query_parameterized_hash
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :top_n (default 500) shapes kept, by credits over the window; :row_cap (default 200000) rows:
--   the export keeps at most this many rows per window
-- empty_if: role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one query shape on one day and warehouse, for the top_n shapes by credits in the
--   window. runs are the attributed runs that day; credits are compute plus query acceleration, est_usd_list
--   the same at the list price. Days with no run have no row. The profile page of a shape draws its
--   spend per day from it.
-- healthy: n/a - inventory: a daily series for the shape profile, never a finding by itself.
-- investigate_if: n/a - inventory
-- actions: n/a - inventory, nothing to act on
-- next: sf_query_shape_names
-- caveats: Attribution leaves out idle time and queries under about 100 ms, is empty on adaptive warehouses
--   and lags up to 8 hours, so the last hours read low.
WITH a AS (
  SELECT query_parameterized_hash AS h, DATE(start_time) AS usage_date, TO_VARCHAR(warehouse_id) AS warehouse_id,
         MAX(UPPER(warehouse_name)) AS warehouse_name, COUNT(*) AS runs,
         SUM(credits_attributed_compute + COALESCE(credits_used_query_acceleration, 0)) AS credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND query_parameterized_hash IS NOT NULL
  GROUP BY 1, 2, 3
),
top AS (
  SELECT h FROM a GROUP BY h
  QUALIFY ROW_NUMBER() OVER (ORDER BY SUM(credits) DESC, h) <= :top_n
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, a.h AS query_parameterized_hash, a.usage_date,
       a.warehouse_id, a.warehouse_name, a.runs, ROUND(a.credits, 4) AS credits,
       ROUND(a.credits * __CREDIT_PRICE__, 2) AS est_usd_list, 'OK' AS status
FROM a
JOIN top ON top.h = a.h
ORDER BY a.h, a.usage_date
