-- query_id: sf_task_run_errors
-- title: Error codes of failed task runs, counted per task
-- domain: jobs_pipelines   tier: standard
-- entity: tasks and errors = task_full_name, error_code
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.TASK_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.TASK_VERSIONS
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export date;
--   :warn_runs (default 3) failed runs with one error code that flag WARN; :crit_runs (default 3) failed runs
--   with one error code, still the latest result of the task, that flag CRITICAL
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one error code of one task. error_runs = failed runs with that code;
--   share_of_failures_pct = its part of the failed runs of the task; still_failing = its last failure came after
--   the last good run.
-- healthy: status = OK when the error came only a few times and the task has run well since.
-- investigate_if: WARN when the error is still the latest result, or at least warn_runs runs had it; CRITICAL
--   when it is the latest result and at least crit_runs runs had it.
-- actions: 1) look up the code and fix the cause with the most runs first (free); 2) set ERROR_INTEGRATION on
--   the root task (config).
-- next: none
-- caveats: TASK_HISTORY lags up to 45 minutes. The error message is never read, only the code. A timed-out
--   task reads FAILED.
WITH -- Latest known definition of every task, keyed by full name (database.schema.task), because
-- TASK_HISTORY carries names while SERVERLESS_TASK_HISTORY and SHOW TASKS carry the id.
-- warehouse_name is NULL for a serverless task. Dropped tasks stay, so history still resolves.
sf_task_dim AS (
  SELECT x.*, r.root_name AS root_task_full_name
  FROM (
    SELECT database_name || '.' || schema_name || '.' || name AS task_full_name,
           MAX_BY(TO_VARCHAR(id), last_committed_on) AS task_id,
           MAX_BY(TO_VARCHAR(root_task_id), last_committed_on) AS root_task_id,
           MAX_BY(warehouse_name, last_committed_on) AS task_warehouse_name,
           MAX_BY(schedule, last_committed_on) AS task_schedule,
           MAX(last_committed_on) AS last_committed_on
    FROM SNOWFLAKE.ACCOUNT_USAGE.TASK_VERSIONS
    GROUP BY 1
  ) x
  -- the root task's own full name, so a graph reads as name (id), never a bare id
  LEFT JOIN (
    SELECT TO_VARCHAR(id) AS task_id,
           MAX_BY(database_name || '.' || schema_name || '.' || name, last_committed_on) AS root_name
    FROM SNOWFLAKE.ACCOUNT_USAGE.TASK_VERSIONS
    GROUP BY 1
  ) r ON r.task_id = x.root_task_id
),
runs AS (
  SELECT database_name || '.' || schema_name || '.' || name AS task_full_name, state, error_code, scheduled_time
  FROM SNOWFLAKE.ACCOUNT_USAGE.TASK_HISTORY
  WHERE scheduled_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND scheduled_time < __AS_OF_DATE__
    AND (__WITH_SNOWFLAKE_TASKS__ OR COALESCE(database_name, 'SNOWFLAKE') <> 'SNOWFLAKE')
    AND state IN ('SUCCEEDED', 'FAILED', 'CANCELLED')
),
t AS (
  SELECT task_full_name, COUNT(*) AS runs, COUNT_IF(state = 'FAILED') AS failed_runs,
         MAX(IFF(state = 'SUCCEEDED', scheduled_time, NULL)) AS last_success_time
  FROM runs GROUP BY 1
),
e AS (
  SELECT task_full_name, COALESCE(NULLIF(error_code, ''), 'not recorded') AS error_code, COUNT(*) AS error_runs,
         COUNT(DISTINCT DATE(scheduled_time)) AS days_seen, MIN(scheduled_time) AS first_seen, MAX(scheduled_time) AS last_seen
  FROM runs WHERE state = 'FAILED'
  GROUP BY 1, 2
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, e.task_full_name,
       SPLIT_PART(e.task_full_name, '.', -1) AS task_name, d.task_id, e.error_code, e.error_runs, t.failed_runs, t.runs,
       100 * e.error_runs / NULLIF(t.failed_runs, 0) AS share_of_failures_pct, e.days_seen,
       e.first_seen::TIMESTAMP_NTZ AS first_seen, e.last_seen::TIMESTAMP_NTZ AS last_seen,
       COALESCE(e.last_seen > t.last_success_time, TRUE) AS still_failing,
       CASE WHEN COALESCE(e.last_seen > t.last_success_time, TRUE) AND e.error_runs >= :crit_runs THEN 'CRITICAL'
            WHEN COALESCE(e.last_seen > t.last_success_time, TRUE) OR e.error_runs >= :warn_runs THEN 'WARN' ELSE 'OK' END AS status
FROM e
JOIN t ON t.task_full_name = e.task_full_name
LEFT JOIN sf_task_dim d ON d.task_full_name = e.task_full_name
ORDER BY CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, e.error_runs DESC, e.task_full_name, e.error_code
