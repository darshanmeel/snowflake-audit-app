-- query_id: sf_storage_external_requests
-- title: Storage requests from outside engines (Iceberg tables through Horizon Catalog), a day
-- domain: storage   tier: standard
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.STORAGE_REQUEST_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :warn_increase_pct (default 100) increase pct: a request type whose count this window grew this
--   much over the window before reads WARN; :min_requests (default 100000) requests: least a type needs in
--   the window before it can flag
-- empty_if: view_missing, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account. Built from the live column list.
-- read_this: one row = one request type on one day of the window. operation_type names it, such as
--   Class 1 for writes and lists and Class 2 for reads. requests is the count Snowflake billed that day; window_requests and
--   previous_requests compare the window with the one before for that type (the same on each of its rows).
-- healthy: status = OK when a request type is small or steady.
-- investigate_if: WARN on a type's rows when it made >= min_requests in the window and grew >=
--   warn_increase_pct, or is new.
-- actions: 1) find which outside engine (Spark, Trino, ...) reads the Iceberg tables through Horizon Catalog
--   and how often (free); 2) cache or batch its reads, and compact small files so fewer requests are made
--   (config); 3) move heavy outside reads to a Snowflake warehouse when cheaper (spend)
-- next: sf_obj_iceberg_tables
-- caveats: counts only, not priced: the per-request rate is in the contract, not in a view. Requests made
--   by Snowflake's own warehouses are not in this view. Times are in the view's own time zone.
WITH r AS (
  SELECT CAST(CONVERT_TIMEZONE('UTC', start_time) AS DATE) AS usage_date, operation_type, SUM(count) AS requests
  FROM SNOWFLAKE.ACCOUNT_USAGE.STORAGE_REQUEST_HISTORY
  WHERE start_time >= DATEADD(day, -2 * :period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
  GROUP BY 1, 2
),
w AS (
  SELECT operation_type,
         SUM(IFF(usage_date >= DATEADD(day, -:period_days, __AS_OF_DATE__), requests, 0)) AS window_requests,
         SUM(IFF(usage_date < DATEADD(day, -:period_days, __AS_OF_DATE__), requests, 0)) AS previous_requests
  FROM r
  GROUP BY 1
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, r.usage_date, r.operation_type, r.requests,
       w.window_requests, w.previous_requests,
       100 * (w.window_requests - w.previous_requests) / NULLIF(w.previous_requests, 0) AS change_pct,
       CAST(NULL AS VARCHAR) AS not_assessed_reason,
       CASE
         WHEN w.window_requests >= :min_requests
              AND (w.previous_requests = 0 OR 100 * (w.window_requests - w.previous_requests) / w.previous_requests >= :warn_increase_pct)
           THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM r JOIN w ON w.operation_type = r.operation_type
WHERE r.usage_date >= DATEADD(day, -:period_days, __AS_OF_DATE__)
ORDER BY r.usage_date, r.operation_type
