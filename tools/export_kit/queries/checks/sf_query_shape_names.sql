-- query_id: sf_query_shape_names
-- title: What each query shape is: its query tag, the task that runs it, its type, warehouse and user
-- domain: performance   tier: deep
-- entity: query shapes = query_parameterized_hash
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.TASK_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :top_n (default 100000) shapes kept, costliest first then most runs; :row_cap (default 100000)
--   rows: the export keeps at most this many rows per window
-- empty_if: role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one query shape (query_parameterized_hash: the same statement with other literal
--   values). It names the shape without its SQL text: main_query_tag is the QUERY_TAG most of its runs
--   carried and tagged_runs how many carried one; task_full_name is the task whose runs had this shape
--   most often (task_runs of them); query_type, warehouse_name and user_name are the most common of each.
--   runs counts every run in QUERY_HISTORY; credits are QUERY_ATTRIBUTION_HISTORY compute plus query
--   acceleration, est_usd_list the same at the list price. The app reads a name from the tag first, then
--   the task, then the table it writes or reads (sf_query_shape_objects), else a description.
-- healthy: n/a - inventory: names for the shapes other checks list, never a finding by itself.
-- investigate_if: n/a - inventory. Many costly shapes with no tag and no task are hard to charge back.
-- actions: 1) set QUERY_TAG in dbt (query_tag) and in each BI connection, so every shape names its job
--   (config)
-- next: sf_query_shape_objects
-- caveats: Attribution leaves out idle time and queries under about 100 ms, is empty on adaptive warehouses
--   and lags up to 8 hours, so credits can be 0 for a shape that ran. A task's statements inside a
--   stored procedure have their own shapes; only the task's top statement carries its name here.
WITH q AS (
  SELECT query_parameterized_hash AS h, UPPER(query_type) AS query_type, TO_VARCHAR(warehouse_id) AS warehouse_id,
         UPPER(warehouse_name) AS warehouse_name, user_name, NULLIF(TRIM(query_tag), '') AS query_tag, start_time
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND query_parameterized_hash IS NOT NULL
),
qs AS (
  SELECT h, COUNT(*) AS runs, MODE(query_type) AS query_type, MODE(warehouse_id) AS warehouse_id,
         MODE(warehouse_name) AS warehouse_name, MODE(user_name) AS user_name, MODE(query_tag) AS main_query_tag,
         COUNT(query_tag) AS tagged_runs, COUNT(DISTINCT user_name) AS users,
         MIN(start_time) AS first_seen, MAX(start_time) AS last_seen
  FROM q
  GROUP BY h
),
attr AS (
  SELECT query_parameterized_hash AS h,
         SUM(credits_attributed_compute + COALESCE(credits_used_query_acceleration, 0)) AS credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND query_parameterized_hash IS NOT NULL
  GROUP BY 1
),
tk AS (
  SELECT query_parameterized_hash AS h, database_name || '.' || schema_name || '.' || name AS task_full_name,
         COUNT(*) AS task_runs
  FROM SNOWFLAKE.ACCOUNT_USAGE.TASK_HISTORY
  WHERE scheduled_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND scheduled_time < __AS_OF_DATE__
    AND query_parameterized_hash IS NOT NULL
  GROUP BY 1, 2
  QUALIFY ROW_NUMBER() OVER (PARTITION BY query_parameterized_hash ORDER BY COUNT(*) DESC, task_full_name) = 1
),
j AS (
  SELECT qs.*, COALESCE(a.credits, 0) AS credits, tk.task_full_name, COALESCE(tk.task_runs, 0) AS task_runs
  FROM qs
  LEFT JOIN attr a ON a.h = qs.h
  LEFT JOIN tk ON tk.h = qs.h
  QUALIFY ROW_NUMBER() OVER (ORDER BY COALESCE(a.credits, 0) DESC, qs.runs DESC, qs.h) <= :top_n
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, h AS query_parameterized_hash, query_type,
       warehouse_id, warehouse_name, user_name, users, runs, ROUND(credits, 4) AS credits,
       ROUND(credits * __CREDIT_PRICE__, 2) AS est_usd_list, main_query_tag, tagged_runs, task_full_name, task_runs,
       first_seen, last_seen, 'OK' AS status
FROM j
ORDER BY credits DESC, runs DESC, query_parameterized_hash
