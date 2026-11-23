-- query_id: sf_acc_redundant_role_grants
-- title: Role grants a user or role already gets through another role
-- domain: governance_access   tier: deep
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ROLES, SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES,
--   SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_USERS
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: none
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one direct role grant (to a user or a role) that the grantee also gets through
--   another of its roles. through_roles lists those roles; example_path shows one way round, from the other role.
-- healthy: status = OK never appears; no rows means no role is granted twice.
-- investigate_if: WARN on every row: the direct grant adds nothing today and keeps the access when the
--   other role is taken away.
-- actions: 1) revoke the direct grant, unless the other path is about to go (free)
-- next: none
-- caveats: paths through the system roles (ACCOUNTADMIN, SECURITYADMIN, USERADMIN, SYSADMIN, ORGADMIN)
--   are left out, since those inherit custom roles by design, and so are grants to the system roles.
--   Lags up to 2 hours.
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
direct AS (
  SELECT 'USER' AS grantee_type, grantee_name AS grantee, role AS granted_role
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_USERS
  WHERE deleted_on IS NULL
  UNION ALL
  SELECT 'ROLE', grantee_name, name
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES
  WHERE deleted_on IS NULL AND granted_on = 'ROLE' AND granted_to IN ('ROLE', 'ACCOUNT ROLE') AND privilege = 'USAGE'
    AND grantee_name NOT IN ('ACCOUNTADMIN', 'SECURITYADMIN', 'USERADMIN', 'SYSADMIN', 'ORGADMIN', 'GLOBALORGADMIN')
),
twice AS (
  SELECT d.grantee_type, d.grantee, d.granted_role,
         LISTAGG(DISTINCT o.granted_role, ', ') WITHIN GROUP (ORDER BY o.granted_role) AS through_roles,
         COUNT(DISTINCT o.granted_role) AS through_count,
         MIN(r.path) AS example_path
  FROM direct d
  JOIN direct o ON o.grantee_type = d.grantee_type AND o.grantee = d.grantee AND o.granted_role <> d.granted_role
  JOIN sf_sec_role_reach r ON r.top_role = o.granted_role AND r.role_name = d.granted_role AND r.depth > 0
  WHERE o.granted_role NOT IN ('ACCOUNTADMIN', 'SECURITYADMIN', 'USERADMIN', 'SYSADMIN', 'ORGADMIN', 'GLOBALORGADMIN')
  GROUP BY 1, 2, 3
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, grantee_type, grantee, granted_role, through_roles,
       through_count, example_path,
       granted_role || ' is granted directly and also through ' || through_roles AS reasons,
       CAST(NULL AS VARCHAR) AS not_assessed_reason, 'WARN' AS status
FROM twice
ORDER BY grantee_type DESC, grantee, granted_role
