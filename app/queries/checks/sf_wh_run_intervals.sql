-- query_id: sf_wh_run_intervals
-- title: When each warehouse ran: every start and stop in the window
-- domain: compute   tier: deep
-- entity: warehouses = warehouse_id
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_EVENTS_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database (or USAGE_VIEWER)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :row_cap (default 500000) rows: the export keeps at most this many rows per window
-- empty_if: role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one run of one warehouse: started_at is its resume, stopped_at the suspend that
--   ended it, minutes the time between. started_by and stopped_by are the event reasons (auto-resume, a
--   person's resume, auto-suspend, a person's suspend, a resource monitor). A run still going at the end of
--   the window has stopped_at NULL and still_running TRUE; one that started before the window shows from its
--   first stop with started_at NULL. Clusters of a multi-cluster warehouse are not split out.
-- healthy: n/a - inventory: the timeline behind sf_wh_starts_resumes, never a finding by itself.
-- investigate_if: n/a - inventory. Many short runs mean something wakes the warehouse often; one long run
--   through the night means something kept it awake.
-- actions: n/a - inventory, nothing to act on
-- next: sf_wh_starts_resumes, sf_wh_idle_minutes
-- caveats: The view logs a STARTED row then a later row for the same event, and repeats are collapsed, so a
--   run's start is its first resume row. Events lag up to 3 hours, so the last hours can show a warehouse
--   still running that has since stopped. Adaptive warehouses may log no resume events.
WITH ev AS (
  SELECT warehouse_id, warehouse_name, timestamp, event_reason,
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
paired AS (
  SELECT warehouse_id, warehouse_name, kind, timestamp, event_reason,
         LEAD(timestamp) OVER (PARTITION BY warehouse_id ORDER BY timestamp, state_order) AS next_at,
         LEAD(event_reason) OVER (PARTITION BY warehouse_id ORDER BY timestamp, state_order) AS next_reason,
         ROW_NUMBER() OVER (PARTITION BY warehouse_id ORDER BY timestamp, state_order) AS rn
  FROM edges
),
-- one row per resume, plus a first stop when the warehouse was already running as the window opened;
-- one SELECT, so both times keep the view's own type
runs AS (
  SELECT warehouse_id, IFF(kind = 'R', timestamp, NULL) AS started_at, IFF(kind = 'R', next_at, timestamp) AS stopped_at,
         IFF(kind = 'R', event_reason, NULL) AS started_by, IFF(kind = 'R', next_reason, event_reason) AS stopped_by
  FROM paired
  WHERE kind = 'R' OR rn = 1
),
names AS (
  SELECT warehouse_id, MAX_BY(warehouse_name, timestamp) AS warehouse_name FROM ev GROUP BY warehouse_id
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, TO_VARCHAR(r.warehouse_id) AS warehouse_id,
       n.warehouse_name, r.started_at, r.stopped_at,
       ROUND(DATEDIFF(second, COALESCE(r.started_at, DATEADD(day, -:period_days, __AS_OF_DATE__)),
                      COALESCE(r.stopped_at, __AS_OF_DATE__)) / 60, 1) AS minutes,
       r.started_by, r.stopped_by, r.stopped_at IS NULL AS still_running, 'OK' AS status
FROM runs r
LEFT JOIN names n ON n.warehouse_id = r.warehouse_id
ORDER BY n.warehouse_name, COALESCE(r.started_at, r.stopped_at)
