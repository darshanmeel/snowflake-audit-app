-- query_id: sf_task_dbt_project_runs
-- title: Runs and failures of each dbt Projects on Snowflake project
-- domain: jobs_pipelines   tier: standard
-- entity: dbt projects = project_fqn
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.DBT_PROJECT_EXECUTION_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :warn_fail_pct (default 10) pct: a project whose runs fail this often reads WARN
-- empty_if: view_missing, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account. Built from the documented and live column lists.
-- read_this: one row = one dbt project object or workspace that ran in the window. runs counts its
--   executions and failed_runs those whose state is not SUCCESS (HANDLED_ERROR and the like); fail_pct is
--   their share. last_state, last_run_at and last_error_code are of its newest run, last_failed_at of its
--   newest failure. main_command is the commonest dbt command (build, run, test ...), users the distinct
--   users who ran it (SYSTEM for a scheduled run) and warehouse_name the warehouse it ran on most.
--   dbt_version is the newest dbt Core version it used. The error message is not kept.
-- healthy: status = OK when no run failed, or failures are rare and the last run worked.
-- investigate_if: WARN when fail_pct >= warn_fail_pct; CRITICAL when the newest run failed.
-- actions: 1) open the failed run by its query id in Snowsight and read its dbt log (free); 2) fix the model
--   or test that fails, or the grant or warehouse it needs (engineering); 3) add a task alert on failure so a
--   failed scheduled run is seen the same day (config)
-- next: sf_chg_dbt_models
-- caveats: covers dbt run inside Snowflake only (dbt project objects and workspaces); dbt Core or dbt Cloud
--   running elsewhere shows as plain queries. A scheduled run through a task is a task run too, but a
--   dbt failure can leave the task itself successful, which is why it is checked here. The view lags up to
--   2 hours and keeps 365 days.
WITH r AS (
  SELECT database_name || '.' || schema_name || '.' || object_name AS project_fqn, database_name, schema_name,
         object_name, object_type, query_id, query_start_time, query_end_time, user_name, warehouse_name,
         LOWER(SPLIT_PART(TRIM(command), ' ', 1)) AS command, error_code, UPPER(state) AS state, dbt_version
  FROM SNOWFLAKE.ACCOUNT_USAGE.DBT_PROJECT_EXECUTION_HISTORY
  WHERE query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND query_start_time < __AS_OF_DATE__
),
g AS (
  SELECT project_fqn, MAX(database_name) AS database_name, MAX(schema_name) AS schema_name,
         MAX(object_name) AS object_name, MAX(object_type) AS object_type,
         COUNT(*) AS runs, COUNT_IF(state <> 'SUCCESS') AS failed_runs,
         MAX(query_start_time) AS last_run_at, MAX(IFF(state <> 'SUCCESS', query_start_time, NULL)) AS last_failed_at,
         MAX_BY(state, query_start_time) AS last_state, MAX_BY(error_code, query_start_time) AS last_error_code,
         MAX_BY(query_id, query_start_time) AS last_query_id,
         MODE(command) AS main_command, COUNT(DISTINCT user_name) AS users, MODE(warehouse_name) AS warehouse_name,
         MAX_BY(dbt_version, query_start_time) AS dbt_version,
         AVG(DATEDIFF(second, query_start_time, query_end_time)) AS avg_run_s
  FROM r
  GROUP BY project_fqn
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, project_fqn, database_name, schema_name,
       object_name, object_type, runs, failed_runs, 100 * failed_runs / NULLIF(runs, 0) AS fail_pct,
       last_run_at, last_state, last_error_code, last_query_id, last_failed_at, main_command, users,
       warehouse_name, dbt_version, avg_run_s,
       CASE WHEN last_state <> 'SUCCESS' THEN 'last run failed'
            WHEN 100 * failed_runs / NULLIF(runs, 0) >= :warn_fail_pct THEN failed_runs || ' of ' || runs || ' runs failed' END AS reasons,
       CASE
         WHEN last_state <> 'SUCCESS' THEN 'CRITICAL'
         WHEN 100 * failed_runs / NULLIF(runs, 0) >= :warn_fail_pct THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM g
ORDER BY IFF(status = 'OK', 1, 0), failed_runs DESC, runs DESC
