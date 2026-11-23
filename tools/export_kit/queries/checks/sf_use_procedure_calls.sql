-- query_id: sf_use_procedure_calls
-- title: Every stored procedure call: who ran it, when, how long and what it cost
-- domain: performance   tier: deep
-- entity: calls = query_id
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise Edition (ACCESS_HISTORY)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :row_cap (default 200000) rows: the export keeps at most this many per window, newest calls first
-- empty_if: edition_too_low, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one CALL of a stored procedure. credits are query-attributed compute plus query
--   acceleration. cost_basis whole_call = a top-level CALL: every statement it ran, nested procedures
--   included (root_query_id). cost_basis own_statements = a CALL made inside another statement: only itself
--   and the statements it ran directly; they are already inside the outer call's cost, so never add the two.
--   called_from names the outer procedure when there is one. credits are NULL when nothing was attributed.
-- healthy: n/a - inventory: a log of calls, never a finding by itself.
-- investigate_if: NOT_ASSESSED when ACCESS_HISTORY has no rows in the window.
-- actions: n/a - inventory, nothing to act on
-- next: sf_use_table_procedures
-- not_assessed_reasons: no_access_history: ACCESS_HISTORY has no rows in the window, so a CALL cannot be
--   tied to the procedure it ran
-- caveats: ACCESS_HISTORY leaves out failed queries, so failed calls are not here, and lags up to 3 hours.
--   Attribution leaves out idle time and queries under about 100 ms, is empty on adaptive warehouses and
--   serverless tasks, and lags up to 8 hours, so the newest calls read unpriced. Procedure overloads are merged.
WITH ah AS (
  SELECT query_id, query_start_time, user_name, parent_query_id, root_query_id, direct_objects_accessed
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY
  WHERE query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND query_start_time < __AS_OF_DATE__
),
-- every CALL in the window: the procedure it names, without its argument types
calls AS (
  SELECT a.query_id, a.query_start_time, a.user_name, a.root_query_id,
         COALESCE(a.root_query_id, a.query_id) <> a.query_id AS is_nested,
         UPPER(REGEXP_REPLACE(f.value:"objectName"::STRING, '[(].*$', '')) AS procedure_name
  FROM ah a, LATERAL FLATTEN(input => a.direct_objects_accessed) f
  WHERE UPPER(f.value:"objectDomain"::STRING) = 'PROCEDURE'
  QUALIFY ROW_NUMBER() OVER (PARTITION BY a.query_id ORDER BY procedure_name) = 1
),
qah AS (
  SELECT query_id, parent_query_id, root_query_id,
         credits_attributed_compute + COALESCE(credits_used_query_acceleration, 0) AS credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
  -- a call's last statements can start after the window's end
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < DATEADD(day, 1, __AS_OF_DATE__)
),
whole AS (
  SELECT COALESCE(root_query_id, query_id) AS call_id, SUM(credits) AS credits, COUNT(*) AS statements
  FROM qah
  GROUP BY 1
),
own AS (
  SELECT x.call_id, SUM(x.credits) AS credits, COUNT(*) AS statements
  FROM (
    SELECT query_id AS call_id, credits FROM qah
    UNION ALL
    SELECT parent_query_id, credits FROM qah WHERE parent_query_id IS NOT NULL AND parent_query_id <> query_id
  ) x
  GROUP BY 1
),
qh AS (
  SELECT query_id, MAX(role_name) AS role_name, MAX(warehouse_name) AS warehouse_name,
         MAX(total_elapsed_time) AS elapsed_ms
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -(:period_days + 1), __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND query_id IN (SELECT query_id FROM calls)
  GROUP BY query_id
),
-- each total has one row per call, so the joins never repeat a call
priced AS (
  SELECT c.query_id, c.query_start_time, c.user_name, c.procedure_name, c.is_nested, r.procedure_name AS called_from,
         IFF(c.is_nested, 'own_statements', 'whole_call') AS cost_basis,
         IFF(c.is_nested, o.credits, w.credits) AS credits,
         IFF(c.is_nested, o.statements, w.statements) AS priced_statements
  FROM calls c
  LEFT JOIN calls r ON r.query_id = c.root_query_id AND c.is_nested
  LEFT JOIN whole w ON w.call_id = c.query_id
  LEFT JOIN own o ON o.call_id = c.query_id
),
seen AS (
  SELECT COUNT(*) AS n FROM ah
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, p.procedure_name, p.query_id,
       p.query_start_time::TIMESTAMP_NTZ AS started_at, p.user_name, q.role_name, q.warehouse_name,
       ROUND(q.elapsed_ms / 1000, 1) AS elapsed_s, p.is_nested, p.called_from, p.cost_basis,
       p.priced_statements, ROUND(p.credits, 6) AS credits,
       ROUND(p.credits * __CREDIT_PRICE__, 4) AS est_usd_list,
       IFF(s.n = 0, 'no_access_history', NULL) AS not_assessed_reason,
       IFF(s.n = 0, 'NOT_ASSESSED', 'OK') AS status
FROM seen s
LEFT JOIN priced p ON TRUE
LEFT JOIN qh q ON q.query_id = p.query_id
-- no call in the window: no row, unless the view itself was empty
WHERE p.query_id IS NOT NULL OR s.n = 0
ORDER BY started_at DESC NULLS LAST
