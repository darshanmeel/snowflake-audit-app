-- query_id: sf_task_tables
-- title: Which tables each task writes and reads, and who reads what it writes
-- domain: jobs_pipelines   tier: standard
-- entity: tasks = task_full_name
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.TASK_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.TASK_VERSIONS,
--   SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.USERS
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise Edition (ACCESS_HISTORY)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export date
-- empty_if: edition_too_low, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one table one task writes or reads (link_kind). runs = the task runs that touched it.
--   readers, people_readers and read_queries count who read a written table in the window, without SYSTEM.
-- healthy: n/a - inventory
-- investigate_if: n/a - inventory, read it beside the tasks that fail
-- actions: n/a - inventory, nothing to act on
-- next: none
-- caveats: ACCESS_HISTORY needs Enterprise Edition, lags up to 3 hours and does not record failed queries, so
--   a task whose every run fails shows what its good runs wrote. Statements of a procedure are tied to the task
--   by root_query_id. A task that only calls an external function has no row.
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
  SELECT query_id, database_name || '.' || schema_name || '.' || name AS task_full_name
  FROM SNOWFLAKE.ACCOUNT_USAGE.TASK_HISTORY
  WHERE scheduled_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND scheduled_time < __AS_OF_DATE__
    AND (__WITH_SNOWFLAKE_TASKS__ OR COALESCE(database_name, 'SNOWFLAKE') <> 'SNOWFLAKE')
    AND query_id IS NOT NULL
),
ah AS (
  SELECT query_id, COALESCE(root_query_id, query_id) AS task_query_id, query_start_time, user_name,
         base_objects_accessed, objects_modified
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY
  WHERE query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND query_start_time < __AS_OF_DATE__
),
-- what a procedure the task calls touches carries the task's query id as root_query_id
tah AS (
  SELECT r.task_full_name, a.query_id, a.task_query_id, a.query_start_time, a.base_objects_accessed, a.objects_modified
  FROM ah a JOIN runs r ON r.query_id = a.task_query_id
),
ev AS (
  SELECT t.task_full_name, 'writes' AS link_kind, UPPER(f.value:"objectName"::STRING) AS table_fqn, t.task_query_id, t.query_start_time
  FROM tah t, LATERAL FLATTEN(input => t.objects_modified) f
  WHERE UPPER(f.value:"objectDomain"::STRING) IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE')
  UNION ALL
  SELECT t.task_full_name, 'reads', UPPER(f.value:"objectName"::STRING), t.task_query_id, t.query_start_time
  FROM tah t, LATERAL FLATTEN(input => t.base_objects_accessed) f
  WHERE UPPER(f.value:"objectDomain"::STRING) IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE', 'EXTERNAL TABLE')
),
links AS (
  SELECT task_full_name, link_kind, table_fqn, COUNT(DISTINCT task_query_id) AS runs, MAX(query_start_time) AS last_at
  FROM ev
  WHERE table_fqn IS NOT NULL
  GROUP BY 1, 2, 3
),
utype AS (
  SELECT name AS user_name, MAX(UPPER(type)) AS user_type FROM SNOWFLAKE.ACCOUNT_USAGE.USERS WHERE deleted_on IS NULL GROUP BY name
),
rd AS (
  SELECT UPPER(f.value:"objectName"::STRING) AS table_fqn, a.user_name, COUNT(*) AS reads
  FROM ah a, LATERAL FLATTEN(input => a.base_objects_accessed) f
  WHERE a.user_name <> 'SYSTEM'
  GROUP BY 1, 2
),
readers AS (
  SELECT rd.table_fqn, COUNT(DISTINCT rd.user_name) AS readers,
         COUNT(DISTINCT IFF(u.user_type = 'PERSON', rd.user_name, NULL)) AS people_readers, SUM(rd.reads) AS reads
  FROM rd LEFT JOIN utype u ON u.user_name = rd.user_name
  WHERE rd.table_fqn IN (SELECT table_fqn FROM links WHERE link_kind = 'writes')
  GROUP BY rd.table_fqn
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, l.task_full_name,
       SPLIT_PART(l.task_full_name, '.', -1) AS task_name, d.task_id, d.root_task_full_name, l.link_kind, l.table_fqn,
       l.runs, l.last_at::TIMESTAMP_NTZ AS last_at,
       IFF(l.link_kind = 'writes', COALESCE(r.readers, 0), NULL) AS readers,
       IFF(l.link_kind = 'writes', COALESCE(r.people_readers, 0), NULL) AS people_readers,
       IFF(l.link_kind = 'writes', COALESCE(r.reads, 0), NULL) AS read_queries,
       'OK' AS status
FROM links l
LEFT JOIN readers r ON r.table_fqn = l.table_fqn
LEFT JOIN sf_task_dim d ON d.task_full_name = l.task_full_name
ORDER BY l.link_kind DESC, readers DESC NULLS LAST, l.task_full_name, l.table_fqn
