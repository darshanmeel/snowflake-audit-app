-- query_id: sf_gov_unused_object_grants
-- title: Table grants that roles in use did not use
-- domain: governance_access   tier: deep
-- windowed: yes
-- entity: roles = role_name
-- reads: SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES, SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.ROLES, SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_USERS
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise Edition (Access History)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :min_grants (default 10) table grants a role must hold before it is judged; :warn_pct (default
--   50) percent of its grants unused at or above which the row reads WARN; :crit_write (default 25) unused
--   INSERT, UPDATE or DELETE grants at or above which it reads CRITICAL
-- empty_if: edition_too_low, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one role that ran queries in the window x one database it holds table grants in.
--   Only SELECT, INSERT, UPDATE and DELETE on tables and views granted before the window are counted, so
--   a new grant is never called unused. A grant is used when a query run under that role read or wrote the
--   object (ACCESS_HISTORY joined to QUERY_HISTORY's role). An object any query with secondary roles
--   touched counts as used for every role, because the view does not say which role gave the access.
--   unused_grants and unused_write_grants count the rest; unused_share_pct is unused of grants.
--   sample_unused names up to five unused objects. Roles nobody uses are sf_gov_role_hygiene's.
-- healthy: status = OK when the role uses most of what it is granted in this database.
-- investigate_if: WARN when a role with min_grants or more grants left warn_pct percent unused; CRITICAL
--   when crit_write or more unused grants let it change data.
-- actions: 1) revoke the unused write grants first, then the unused reads (free); 2) grant on a schema's
--   future objects only where the role really needs them all (free); 3) split a broad role into a read role
--   and a write role (free)
-- next: sf_gov_role_hygiene, access_broad_grants
-- caveats: heavy: reads ACCESS_HISTORY and QUERY_HISTORY for the window (period_days only), so a grant
--   used monthly or quarterly can read as unused; the window is the export's, not 90 days. Grants to
--   database roles are not checked. ACCESS_HISTORY lags up to 3 hours.
WITH -- Role hierarchy from live role-to-role grants: every role a role inherits (itself at depth 0), and
-- every role a user can use through a direct grant. A child role is NAME, its parent GRANTEE_NAME.
-- A database role is named DATABASE.ROLE, as in the Access Explorer, so it never clashes with an account role.
-- One row per (role, inherited role), never one per path: a recursive walk lists every path, and on a large
-- hierarchy (many roles under SYSADMIN, shared access roles) the paths multiply past any timeout. Instead the
-- reach is squared 5 times (paths of up to 2, 4, 8, 16, 32 roles), each step keeping one row per pair:
-- depth is the shortest chain, max_depth the longest (both capped at 20), path one shortest chain.
sf_sec_role_edges AS (
  SELECT DISTINCT
         IFF(granted_on = 'DATABASE_ROLE' AND NOT CONTAINS(name, '.'), table_catalog || '.' || name, name) AS child,
         IFF(granted_to = 'DATABASE_ROLE' AND NOT CONTAINS(grantee_name, '.'),
             table_catalog || '.' || grantee_name, grantee_name) AS parent
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES
  WHERE granted_on IN ('ROLE', 'DATABASE_ROLE') AND granted_to IN ('ROLE', 'ACCOUNT ROLE', 'DATABASE_ROLE')
    AND privilege = 'USAGE' AND deleted_on IS NULL
),
-- every role at depth 0 and every grant at depth 1; tail is the path after the first role
sf_sec_role_r0 AS (
  SELECT name AS top_role, name AS role_name, 0 AS depth, 0 AS max_depth, CAST('' AS VARCHAR) AS tail
  FROM SNOWFLAKE.ACCOUNT_USAGE.ROLES
  WHERE deleted_on IS NULL
  UNION
  SELECT parent, parent, 0, 0, '' FROM sf_sec_role_edges
  UNION
  SELECT child, child, 0, 0, '' FROM sf_sec_role_edges
  UNION
  SELECT parent, child, 1, 1, ' > ' || child FROM sf_sec_role_edges
),
sf_sec_role_r1 AS (
  SELECT a.top_role, b.role_name, a.depth + b.depth AS depth,
         LEAST(MAX(a.max_depth + b.max_depth) OVER (PARTITION BY a.top_role, b.role_name), 20) AS max_depth,
         a.tail || b.tail AS tail
  FROM sf_sec_role_r0 a
  JOIN sf_sec_role_r0 b ON b.top_role = a.role_name
  -- Snowflake forbids cycles; the cap only guards against a malformed history.
  WHERE a.depth + b.depth <= 20
  QUALIFY ROW_NUMBER() OVER (PARTITION BY a.top_role, b.role_name ORDER BY a.depth + b.depth, a.tail || b.tail) = 1
),
sf_sec_role_r2 AS (
  SELECT a.top_role, b.role_name, a.depth + b.depth AS depth,
         LEAST(MAX(a.max_depth + b.max_depth) OVER (PARTITION BY a.top_role, b.role_name), 20) AS max_depth,
         a.tail || b.tail AS tail
  FROM sf_sec_role_r1 a
  JOIN sf_sec_role_r1 b ON b.top_role = a.role_name
  -- Snowflake forbids cycles; the cap only guards against a malformed history.
  WHERE a.depth + b.depth <= 20
  QUALIFY ROW_NUMBER() OVER (PARTITION BY a.top_role, b.role_name ORDER BY a.depth + b.depth, a.tail || b.tail) = 1
),
sf_sec_role_r3 AS (
  SELECT a.top_role, b.role_name, a.depth + b.depth AS depth,
         LEAST(MAX(a.max_depth + b.max_depth) OVER (PARTITION BY a.top_role, b.role_name), 20) AS max_depth,
         a.tail || b.tail AS tail
  FROM sf_sec_role_r2 a
  JOIN sf_sec_role_r2 b ON b.top_role = a.role_name
  -- Snowflake forbids cycles; the cap only guards against a malformed history.
  WHERE a.depth + b.depth <= 20
  QUALIFY ROW_NUMBER() OVER (PARTITION BY a.top_role, b.role_name ORDER BY a.depth + b.depth, a.tail || b.tail) = 1
),
sf_sec_role_r4 AS (
  SELECT a.top_role, b.role_name, a.depth + b.depth AS depth,
         LEAST(MAX(a.max_depth + b.max_depth) OVER (PARTITION BY a.top_role, b.role_name), 20) AS max_depth,
         a.tail || b.tail AS tail
  FROM sf_sec_role_r3 a
  JOIN sf_sec_role_r3 b ON b.top_role = a.role_name
  -- Snowflake forbids cycles; the cap only guards against a malformed history.
  WHERE a.depth + b.depth <= 20
  QUALIFY ROW_NUMBER() OVER (PARTITION BY a.top_role, b.role_name ORDER BY a.depth + b.depth, a.tail || b.tail) = 1
),
sf_sec_role_r5 AS (
  SELECT a.top_role, b.role_name, a.depth + b.depth AS depth,
         LEAST(MAX(a.max_depth + b.max_depth) OVER (PARTITION BY a.top_role, b.role_name), 20) AS max_depth,
         a.tail || b.tail AS tail
  FROM sf_sec_role_r4 a
  JOIN sf_sec_role_r4 b ON b.top_role = a.role_name
  -- Snowflake forbids cycles; the cap only guards against a malformed history.
  WHERE a.depth + b.depth <= 20
  QUALIFY ROW_NUMBER() OVER (PARTITION BY a.top_role, b.role_name ORDER BY a.depth + b.depth, a.tail || b.tail) = 1
),
sf_sec_role_reach AS (
  SELECT r.top_role, r.role_name, r.depth, r.max_depth, r.top_role || r.tail AS path
  FROM sf_sec_role_r5 r
  WHERE r.top_role IN (SELECT name FROM SNOWFLAKE.ACCOUNT_USAGE.ROLES WHERE deleted_on IS NULL)
),
sf_sec_user_roles AS (
  SELECT gu.grantee_name AS user_name, gu.role AS granted_role, r.role_name, r.depth, r.path
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_USERS gu
  JOIN sf_sec_role_reach r ON r.top_role = gu.role
  WHERE gu.deleted_on IS NULL
),
qr AS (
  SELECT query_id, role_name, secondary_role_stats IS NOT NULL AS has_secondary
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND role_name IS NOT NULL
),
active AS (SELECT DISTINCT role_name FROM qr),
gr AS (
  SELECT g.grantee_name AS role_name, UPPER(g.table_catalog) AS database_name,
         UPPER(g.table_catalog || '.' || g.table_schema || '.' || g.name) AS object_fqn, UPPER(g.privilege) AS privilege
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES g
  JOIN active a ON a.role_name = g.grantee_name
  WHERE g.deleted_on IS NULL AND UPPER(g.granted_to) IN ('ROLE', 'ACCOUNT ROLE')
    AND UPPER(g.granted_on) IN ('TABLE', 'VIEW', 'MATERIALIZED_VIEW', 'MATERIALIZED VIEW', 'DYNAMIC_TABLE', 'EXTERNAL_TABLE')
    AND UPPER(g.privilege) IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
    AND g.created_on < DATEADD(day, -:period_days, __AS_OF_DATE__)
),
-- ACCESS_HISTORY read once for the three lists, and only the objects granted above: the rest can't change a row
ah AS (
  SELECT query_id, base_objects_accessed, direct_objects_accessed, objects_modified
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY
  WHERE query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND query_start_time < __AS_OF_DATE__
),
objs AS (
  SELECT * FROM (
    SELECT ah.query_id, REPLACE(UPPER(o.value:"objectName"::VARCHAR), '"', '') AS object_fqn
    FROM ah, LATERAL FLATTEN(input => ah.base_objects_accessed) o
    UNION
    SELECT ah.query_id, REPLACE(UPPER(o.value:"objectName"::VARCHAR), '"', '')
    FROM ah, LATERAL FLATTEN(input => ah.direct_objects_accessed) o
    UNION
    SELECT ah.query_id, REPLACE(UPPER(o.value:"objectName"::VARCHAR), '"', '')
    FROM ah, LATERAL FLATTEN(input => ah.objects_modified) o
  )
  WHERE object_fqn IN (SELECT object_fqn FROM gr)
),
-- a use counts for every role the query's role inherits, so a child role's grants used through a parent are
-- used; the uses are cut to one row per role and object before the walk
used AS (
  SELECT DISTINCT r.role_name, q.object_fqn
  FROM (SELECT DISTINCT qr.role_name, objs.object_fqn FROM objs JOIN qr ON qr.query_id = objs.query_id) q
  JOIN sf_sec_role_reach r ON r.top_role = q.role_name
  WHERE r.role_name IN (SELECT role_name FROM active)
),
used_any AS (
  -- touched by a query with secondary roles: not credited to one role, so never called unused
  SELECT DISTINCT objs.object_fqn FROM objs JOIN qr ON qr.query_id = objs.query_id WHERE qr.has_secondary
),
j AS (
  SELECT gr.*, u.object_fqn IS NOT NULL OR ua.object_fqn IS NOT NULL AS is_used
  FROM gr
  LEFT JOIN used u ON u.role_name = gr.role_name AND u.object_fqn = gr.object_fqn
  LEFT JOIN used_any ua ON ua.object_fqn = gr.object_fqn
),
a AS (
  SELECT role_name, database_name, COUNT(*) AS grants, COUNT_IF(NOT is_used) AS unused_grants,
         COUNT_IF(NOT is_used AND privilege <> 'SELECT') AS unused_write_grants,
         COUNT(DISTINCT object_fqn) AS objects, COUNT(DISTINCT IFF(NOT is_used, object_fqn, NULL)) AS unused_objects,
         ARRAY_TO_STRING(ARRAY_SLICE(ARRAY_AGG(DISTINCT IFF(NOT is_used, object_fqn, NULL)), 0, 5), ', ') AS sample_unused
  FROM j
  GROUP BY 1, 2
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, role_name, database_name, grants, unused_grants,
       unused_write_grants, objects, unused_objects, ROUND(100 * unused_grants / NULLIF(grants, 0), 1) AS unused_share_pct,
       NULLIF(sample_unused, '') AS sample_unused,
       IFF(grants >= :min_grants AND unused_grants > 0,
           unused_grants || ' of ' || grants || ' grants unused' || IFF(unused_write_grants > 0, ', ' || unused_write_grants || ' of them writes', ''),
           NULL) AS reasons,
       CAST(NULL AS VARCHAR) AS not_assessed_reason,
       CASE WHEN grants < :min_grants THEN 'OK'
            WHEN unused_write_grants >= :crit_write THEN 'CRITICAL'
            WHEN 100 * unused_grants / NULLIF(grants, 0) >= :warn_pct THEN 'WARN'
            ELSE 'OK' END AS status
FROM a
ORDER BY CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, unused_grants DESC, role_name, database_name
