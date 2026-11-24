-- query_id: sf_task_owner_missing
-- title: Tasks whose owner role is missing or not recorded, by name
-- domain: jobs_pipelines   tier: standard
-- entity: tasks = task_full_name
-- windowed: no
-- pre: SHOW TASKS IN ACCOUNT
-- reads: SHOW TASKS IN ACCOUNT, SNOWFLAKE.ACCOUNT_USAGE.ROLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: none
-- empty_if: role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one task whose owner role was dropped or is not recorded. sf_task_ownership_orphans
--   gives the count.
-- healthy: no row: every task the role sees is owned by a live role.
-- investigate_if: WARN when the task is started: nobody holds the role that runs it. A suspended task reads
--   OK.
-- actions: 1) GRANT OWNERSHIP ON TASK ... TO ROLE <a live role> (free); 2) DROP TASK the ones nobody needs
--   (free).
-- next: none
-- caveats: SHOW TASKS lists only tasks the audit role can see. ROLES lags up to 2 hours, so a role made just
--   now can read as missing. Database roles are not in ROLES.
WITH tasks AS (
  SELECT s."database_name" || '.' || s."schema_name" || '.' || s."name" AS task_full_name, s."name" AS task_name, s."id" AS task_id,
         s."state" AS state, s."schedule" AS schedule, s."warehouse" AS warehouse_name, NULLIF(TRIM(s."owner"), '') AS owner_role
  FROM TABLE(RESULT_SCAN(LAST_QUERY_ID())) s
),
live_roles AS (
  SELECT DISTINCT name FROM SNOWFLAKE.ACCOUNT_USAGE.ROLES WHERE deleted_on IS NULL
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, t.task_full_name, t.task_name, t.task_id, t.state, t.schedule, t.warehouse_name, t.owner_role,
       IFF(t.owner_role IS NULL, 'no owner recorded', 'owner role ' || t.owner_role || ' no longer exists') AS reasons,
       CASE WHEN LOWER(t.state) = 'started' THEN 'WARN' ELSE 'OK' END AS status
FROM tasks t
LEFT JOIN live_roles r ON r.name = t.owner_role
WHERE t.owner_role IS NULL OR r.name IS NULL
ORDER BY CASE status WHEN 'WARN' THEN 0 ELSE 1 END, t.task_full_name
