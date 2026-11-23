-- query_id: sf_query_shape_objects
-- title: The table each query shape writes and reads most
-- domain: performance   tier: deep
-- entity: query shapes = query_parameterized_hash
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise Edition (ACCESS_HISTORY)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :row_cap (default 200000) rows: the export keeps at most this many rows per window
-- empty_if: edition_too_low, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one query shape (query_parameterized_hash). main_written_object is the table or
--   other object its runs changed most often, main_read_object the one they read most (base objects, so a
--   read through a view names the table under it); objects_written and objects_read count the distinct
--   ones. The app names a shape with no query tag or task after these: "MERGE into ORDERS".
-- healthy: n/a - inventory: names for the shapes other checks list, never a finding by itself.
-- investigate_if: n/a - inventory
-- actions: n/a - inventory, nothing to act on
-- next: sf_query_shape_names
-- not_assessed_reasons: no_access_history: ACCESS_HISTORY has no rows in the window, so shapes cannot be
--   linked to tables
-- caveats: The shape comes from QUERY_ATTRIBUTION_HISTORY, so queries under about 100 ms and queries on
--   adaptive warehouses are not linked. ACCESS_HISTORY needs Enterprise Edition and lags up to 3 hours.
WITH ah AS (
  SELECT query_id, base_objects_accessed, objects_modified
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY
  WHERE query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND query_start_time < __AS_OF_DATE__
),
qa AS (
  SELECT query_id, MAX(query_parameterized_hash) AS h
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND query_parameterized_hash IS NOT NULL
  GROUP BY query_id
),
ev AS (
  SELECT qa.h, 'write' AS kind, UPPER(f.value:"objectName"::STRING) AS object_name
  FROM ah JOIN qa ON qa.query_id = ah.query_id, LATERAL FLATTEN(input => ah.objects_modified) f
  UNION ALL
  SELECT qa.h, 'read', UPPER(f.value:"objectName"::STRING)
  FROM ah JOIN qa ON qa.query_id = ah.query_id, LATERAL FLATTEN(input => ah.base_objects_accessed) f
),
n AS (
  SELECT h, kind, object_name, COUNT(*) AS hits
  FROM ev
  WHERE object_name IS NOT NULL
  GROUP BY 1, 2, 3
),
top1 AS (
  SELECT h,
         MAX(IFF(kind = 'write' AND rk = 1, object_name, NULL)) AS main_written_object,
         MAX(IFF(kind = 'read' AND rk = 1, object_name, NULL)) AS main_read_object,
         COUNT_IF(kind = 'write') AS objects_written, COUNT_IF(kind = 'read') AS objects_read
  FROM (SELECT n.*, ROW_NUMBER() OVER (PARTITION BY h, kind ORDER BY hits DESC, object_name) AS rk FROM n)
  GROUP BY h
),
seen AS (
  SELECT COUNT(*) AS n FROM ah
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, t.h AS query_parameterized_hash,
       t.main_written_object, t.main_read_object, t.objects_written, t.objects_read,
       IFF(s.n = 0, 'no_access_history', NULL) AS not_assessed_reason,
       IFF(s.n = 0, 'NOT_ASSESSED', 'OK') AS status
FROM seen s
LEFT JOIN top1 t ON TRUE
ORDER BY t.objects_written DESC NULLS LAST, t.h
