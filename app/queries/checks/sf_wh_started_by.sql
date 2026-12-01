-- query_id: sf_wh_started_by
-- title: Who and which query starts each warehouse
-- domain: compute   tier: standard
-- windowed: yes
-- entity: query patterns = warehouse_id, user_name, query_parameterized_hash, query_type, started_by
-- empty_if: role_cannot_see, no_activity
-- reads: SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_EVENTS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database (or USAGE_VIEWER and GOVERNANCE_VIEWER)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :row_cap (default 100000) rows: the export keeps at most this many, the most starts first;
--   :short_run_s (default 60) seconds: a run shorter than this is billed the 60-second minimum
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one warehouse, user and query pattern that started it. starts counts the resumes
--   whose event names a query of that pattern (WAREHOUSE_EVENTS_HISTORY.QUERY_ID, matched to QUERY_HISTORY);
--   start_share_pct is their share of all the warehouse's starts. started_by says whether a query woke it
--   (WAREHOUSE_AUTORESUME) or a person resumed it (WAREHOUSE_RESUME). short_runs are the starts after which
--   the warehouse stopped again within :short_run_s seconds; up_minutes is how long it stayed up after these
--   starts, whoever used it then. wait_p50_s is how long the waking query waited. who_known is FALSE when
--   neither the event nor query history names a user: those starts are counted, never dropped.
-- healthy: n/a - inventory: who wakes a warehouse, never a finding by itself.
-- investigate_if: n/a - inventory. One pattern that starts a warehouse hundreds of times is the one to batch,
--   move to another warehouse or run on a schedule.
-- actions: n/a - inventory, nothing to act on
-- next: sf_wh_starts_resumes, sf_wh_auto_suspend_tuning, sf_wh_keepalive_pollers
-- caveats: the query named is the one whose submission triggered the resume; queries that arrived with it are
--   not named, and what keeps a warehouse up afterwards is in sf_wh_keepalive_pollers. A person's resume shows
--   the ALTER WAREHOUSE statement. Repeated rows of one resume count once. Adaptive warehouses may log no
--   resume events. Events lag up to 3 hours and QUERY_HISTORY up to 45 minutes. No query text is read.
WITH ev AS (
  SELECT warehouse_id, warehouse_name, timestamp, event_reason, query_id, user_name,
         IFF(event_name = 'RESUME_WAREHOUSE', 'R', 'S') AS kind,
         IFF(COALESCE(event_state, 'COMPLETED') = 'STARTED', 0, 1) AS state_order
  FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_EVENTS_HISTORY
  WHERE timestamp >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND timestamp < __AS_OF_DATE__
    AND event_name IN ('RESUME_WAREHOUSE', 'SUSPEND_WAREHOUSE')
),
seq AS (
  SELECT ev.*, LAG(kind) OVER (PARTITION BY warehouse_id ORDER BY timestamp, state_order) AS prev_kind
  FROM ev
),
-- the first row of each run of the same kind: a resume, then the suspend that ends it
edges AS (
  SELECT * FROM seq WHERE prev_kind IS NULL OR prev_kind <> kind
),
runs AS (
  SELECT warehouse_id, kind, timestamp, event_reason, query_id, user_name,
         DATEDIFF(second, timestamp, LEAD(timestamp) OVER (PARTITION BY warehouse_id ORDER BY timestamp, state_order)) AS up_s
  FROM edges
),
names AS (
  SELECT warehouse_id, MAX_BY(warehouse_name, timestamp) AS warehouse_name FROM ev GROUP BY warehouse_id
),
q AS (
  SELECT query_id, user_name, query_parameterized_hash, query_type, queued_provisioning_time
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  -- a query can wait for hours before the resume it triggers is logged
  WHERE start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
),
started AS (
  SELECT r.warehouse_id, r.timestamp, r.event_reason AS started_by, r.up_s, r.query_id,
         COALESCE(q.user_name, r.user_name) AS user_name, q.query_parameterized_hash, q.query_type,
         q.queued_provisioning_time / 1000 AS wait_s, COALESCE(q.user_name, r.user_name) IS NOT NULL AS found
  FROM runs r
  LEFT JOIN q ON q.query_id = r.query_id
  WHERE r.kind = 'R'
),
g AS (
  SELECT warehouse_id, user_name, query_parameterized_hash, query_type, started_by, found,
         COUNT(*) AS starts, COUNT(DISTINCT DATE(timestamp)) AS active_days,
         COUNT_IF(up_s < :short_run_s) AS short_runs, SUM(up_s) / 60 AS up_minutes,
         MEDIAN(wait_s) AS wait_p50_s, MAX(timestamp) AS last_start,
         MAX_BY(query_id, timestamp) AS sample_statement_id
  FROM started
  GROUP BY 1, 2, 3, 4, 5, 6
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, TO_VARCHAR(g.warehouse_id) AS warehouse_id,
       n.warehouse_name, g.user_name, g.query_parameterized_hash, g.query_type, g.started_by, g.found AS who_known,
       g.starts, SUM(g.starts) OVER (PARTITION BY g.warehouse_id) AS warehouse_starts,
       ROUND(100 * g.starts / SUM(g.starts) OVER (PARTITION BY g.warehouse_id), 1) AS start_share_pct,
       ROUND(g.starts / :period_days, 1) AS starts_per_day, g.active_days, g.short_runs,
       ROUND(g.up_minutes, 1) AS up_minutes, ROUND(g.wait_p50_s, 1) AS wait_p50_s, g.last_start,
       g.sample_statement_id, 'OK' AS status
FROM g
LEFT JOIN names n ON n.warehouse_id = g.warehouse_id
QUALIFY ROW_NUMBER() OVER (ORDER BY g.starts DESC, g.warehouse_id, g.user_name, g.query_parameterized_hash) <= :row_cap
ORDER BY g.starts DESC, n.warehouse_name, g.user_name
