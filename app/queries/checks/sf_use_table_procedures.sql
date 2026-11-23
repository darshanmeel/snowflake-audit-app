-- query_id: sf_use_table_procedures
-- title: Tables that stored procedures read, write or truncate, and which procedures
-- domain: storage   tier: deep
-- entity: tables = table_id
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise Edition (ACCESS_HISTORY)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :row_cap (default 1000000) rows: the export keeps at most this many rows per window
-- empty_if: edition_too_low, view_missing, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one table and one stored procedure that touched it in the window. procedure_name is the
--   procedure whose statement read or wrote the table (the CALL its parent_query_id points to);
--   root_procedure_name is the outermost CALL when procedures call procedures. reads, writes and
--   ddl_statements count the procedure's statements on the table (a TRUNCATE, INSERT, MERGE or COPY is a
--   write); calls counts the distinct outer CALLs, users the users who ran them, last_at the newest.
--   statement_types lists the statements by type with their count, most first (e.g. INSERT 30, TRUNCATE_TABLE 30),
--   from QUERY_HISTORY.
--   A statement whose CALL is not in the window reads procedure_name '(call before the window)'.
-- healthy: n/a - inventory: which procedures load and read each table, never a finding by itself.
-- investigate_if: n/a - inventory. Use it to find what fills a table that nobody reads
--   (sf_storage_unread_table_writes) or what truncates a table before each load.
-- actions: n/a - inventory, nothing to act on
-- next: sf_storage_unread_table_writes
-- not_assessed_reasons: no_access_history: ACCESS_HISTORY has no rows in the window, so procedure statements
--   cannot be traced
-- caveats: ACCESS_HISTORY needs Enterprise Edition and lags up to 3 hours. It links a statement to its CALL
--   by parent_query_id and root_query_id only from January 2024. Statements inside a function are not
--   linked this way; a UDF's table reads are recorded on the query that called it. A Python or
--   JavaScript procedure is traced like a SQL one, as each statement it runs gets its own row.
WITH ah AS (
  SELECT query_id, query_start_time, user_name, parent_query_id, root_query_id,
         direct_objects_accessed, base_objects_accessed, objects_modified, object_modified_by_ddl
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY
  WHERE query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND query_start_time < __AS_OF_DATE__
),
-- every CALL in the window: the procedure it names, without its argument types
calls AS (
  SELECT a.query_id, UPPER(REGEXP_REPLACE(f.value:"objectName"::STRING, '[(].*$', '')) AS procedure_name
  FROM ah a, LATERAL FLATTEN(input => a.direct_objects_accessed) f
  WHERE UPPER(f.value:"objectDomain"::STRING) = 'PROCEDURE'
  QUALIFY ROW_NUMBER() OVER (PARTITION BY a.query_id ORDER BY procedure_name) = 1
),
-- statements run inside a procedure: a parent that is not the statement itself
child AS (
  SELECT * FROM ah WHERE parent_query_id IS NOT NULL AND parent_query_id <> query_id
),
ev AS (
  SELECT c.query_id, c.query_start_time, c.user_name, c.parent_query_id, c.root_query_id, 'read' AS kind,
         f.value:"objectId"::NUMBER AS table_id, UPPER(f.value:"objectName"::STRING) AS object_name
  FROM child c, LATERAL FLATTEN(input => c.base_objects_accessed) f
  WHERE UPPER(f.value:"objectDomain"::STRING) IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE', 'EXTERNAL TABLE')
  UNION ALL
  SELECT c.query_id, c.query_start_time, c.user_name, c.parent_query_id, c.root_query_id, 'write',
         f.value:"objectId"::NUMBER, UPPER(f.value:"objectName"::STRING)
  FROM child c, LATERAL FLATTEN(input => c.objects_modified) f
  WHERE UPPER(f.value:"objectDomain"::STRING) IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE', 'EXTERNAL TABLE')
  UNION ALL
  SELECT c.query_id, c.query_start_time, c.user_name, c.parent_query_id, c.root_query_id, 'ddl',
         c.object_modified_by_ddl:"objectId"::NUMBER, UPPER(c.object_modified_by_ddl:"objectName"::STRING)
  FROM child c
  WHERE c.object_modified_by_ddl IS NOT NULL
    AND UPPER(c.object_modified_by_ddl:"objectDomain"::STRING) IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE')
),
-- a statement that reads and writes one table counts as a write there
ev1 AS (
  SELECT query_id, MAX(query_start_time) AS query_start_time, MAX(user_name) AS user_name,
         MAX(parent_query_id) AS parent_query_id, MAX(root_query_id) AS root_query_id, table_id,
         MAX(object_name) AS object_name,
         CASE WHEN BOOLOR_AGG(kind = 'ddl') THEN 'ddl' WHEN BOOLOR_AGG(kind = 'write') THEN 'write' ELSE 'read' END AS kind
  FROM ev
  WHERE table_id IS NOT NULL
  GROUP BY query_id, table_id
),
-- each statement's type, for statement_types
qt AS (
  SELECT q.query_id, q.query_type
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY q
  WHERE q.start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND q.start_time < __AS_OF_DATE__
    AND q.query_id IN (SELECT query_id FROM child)
),
types AS (
  SELECT x.table_id, x.procedure_name, x.root_procedure_name,
         LISTAGG(x.query_type || ' ' || x.n, ', ') WITHIN GROUP (ORDER BY x.n DESC, x.query_type) AS statement_types
  FROM (
    SELECT e.table_id, COALESCE(p.procedure_name, '(call before the window)') AS procedure_name,
           COALESCE(r.procedure_name, p.procedure_name, '(call before the window)') AS root_procedure_name,
           COALESCE(q.query_type, 'UNKNOWN') AS query_type, COUNT(*) AS n
    FROM ev1 e
    LEFT JOIN calls p ON p.query_id = e.parent_query_id
    LEFT JOIN calls r ON r.query_id = e.root_query_id
    LEFT JOIN qt q ON q.query_id = e.query_id
    GROUP BY 1, 2, 3, 4
  ) x
  GROUP BY 1, 2, 3
),
tp AS (
  SELECT e.table_id, MAX(e.object_name) AS object_name,
         COALESCE(p.procedure_name, '(call before the window)') AS procedure_name,
         COALESCE(r.procedure_name, p.procedure_name, '(call before the window)') AS root_procedure_name,
         COUNT_IF(e.kind = 'read') AS reads, COUNT_IF(e.kind = 'write') AS writes, COUNT_IF(e.kind = 'ddl') AS ddl_statements,
         COUNT(DISTINCT e.root_query_id) AS calls, COUNT(DISTINCT e.user_name) AS users,
         MAX(e.user_name) AS sample_user_name, MAX(e.query_start_time) AS last_at
  FROM ev1 e
  LEFT JOIN calls p ON p.query_id = e.parent_query_id
  LEFT JOIN calls r ON r.query_id = e.root_query_id
  GROUP BY 1, 3, 4
),
seen AS (
  SELECT COUNT(*) AS n FROM ah
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, tp.table_id,
       SPLIT_PART(tp.object_name, '.', 1) AS database_name, SPLIT_PART(tp.object_name, '.', 2) AS schema_name,
       SPLIT_PART(tp.object_name, '.', 3) AS table_name, tp.object_name AS table_fqn,
       tp.procedure_name, tp.root_procedure_name, tp.reads, tp.writes, tp.ddl_statements, tp.calls, tp.users,
       tp.sample_user_name, tp.last_at, ty.statement_types,
       IFF(s.n = 0, 'no_access_history', NULL) AS not_assessed_reason,
       IFF(s.n = 0, 'NOT_ASSESSED', 'OK') AS status
FROM seen s
LEFT JOIN tp ON TRUE
LEFT JOIN types ty ON ty.table_id = tp.table_id AND ty.procedure_name = tp.procedure_name
                  AND ty.root_procedure_name = tp.root_procedure_name
ORDER BY tp.writes + tp.ddl_statements DESC NULLS LAST, tp.reads DESC NULLS LAST
