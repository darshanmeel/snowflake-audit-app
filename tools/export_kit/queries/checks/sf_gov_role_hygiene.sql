-- query_id: sf_gov_role_hygiene
-- title: Unused, empty, deep and over-powered custom roles
-- domain: governance_access   tier: deep
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ROLES, SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES,
--   SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_USERS
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :max_depth (default 5) depth: limit above which the row flags
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one live custom account role. effective_users counts users who can use it
--   directly or through the hierarchy; privileges counts grants on objects (not role grants);
--   child_roles / parent_roles are direct role grants; depth_below is the longest chain of roles it
--   inherits; under_sysadmin is TRUE when SYSADMIN (or ACCOUNTADMIN) inherits it, as Snowflake
--   recommends.
-- healthy: status = OK when the role is used, holds privileges or roles, rolls up to SYSADMIN and is
--   shallow.
-- investigate_if: WARN when no user can use the role, it holds nothing, depth_below is over :max_depth,
--   or it does not roll up to SYSADMIN; CRITICAL when a custom role inherits ACCOUNTADMIN,
--   SECURITYADMIN, USERADMIN or ORGADMIN (admin power hidden behind another name).
-- actions: 1) drop roles with no users and no privileges after checking ownership (free); 2) grant
--   custom roles to SYSADMIN so admins can manage what they own (free); 3) revoke admin roles from
--   custom roles; grant them to named people only (free); 4) flatten deep chains into functional +
--   access roles (free)
-- next: none
-- caveats: database roles and application roles are not listed; a role used only by a service through
--   EXECUTE AS OWNER shows as having no users. Lags up to 2 hours.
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
roles AS (
  SELECT o:NAME::VARCHAR AS role_name, o:ROLE_ID::VARCHAR AS role_id, o:OWNER::VARCHAR AS owner_role,
         TRY_TO_TIMESTAMP_LTZ(TO_VARCHAR(o:CREATED_ON)) AS created_on, o:COMMENT::VARCHAR AS role_comment
  FROM (SELECT OBJECT_CONSTRUCT(*) AS o FROM SNOWFLAKE.ACCOUNT_USAGE.ROLES)
  WHERE o:DELETED_ON IS NULL AND COALESCE(o:ROLE_TYPE::VARCHAR, 'ROLE') = 'ROLE'
    AND o:NAME::VARCHAR NOT IN ('ACCOUNTADMIN', 'SECURITYADMIN', 'USERADMIN', 'SYSADMIN', 'ORGADMIN', 'PUBLIC',
                                'GLOBALORGADMIN')
),
eff_users AS (
  SELECT role_name, COUNT(DISTINCT user_name) AS effective_users,
         COUNT(DISTINCT IFF(depth = 0, user_name, NULL)) AS direct_users
  FROM sf_sec_user_roles GROUP BY role_name
),
grants AS (
  SELECT grantee_name AS role_name,
         COUNT_IF(granted_on <> 'ROLE') AS privileges,
         COUNT_IF(granted_on = 'ROLE' AND privilege = 'USAGE') AS child_roles
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES
  WHERE granted_to IN ('ROLE', 'ACCOUNT ROLE') AND deleted_on IS NULL
  GROUP BY grantee_name
),
parents AS (
  SELECT name AS role_name, COUNT(DISTINCT grantee_name) AS parent_roles
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES
  WHERE granted_on = 'ROLE' AND privilege = 'USAGE' AND granted_to IN ('ROLE', 'ACCOUNT ROLE') AND deleted_on IS NULL
  GROUP BY name
),
below AS (
  SELECT top_role, MAX(max_depth) AS depth_below,
         LISTAGG(DISTINCT IFF(depth > 0 AND role_name IN ('ACCOUNTADMIN', 'SECURITYADMIN', 'USERADMIN', 'ORGADMIN'),
                              role_name, NULL), ', ') AS inherited_admin_roles
  FROM sf_sec_role_reach GROUP BY top_role
),
above AS (
  SELECT role_name, TRUE AS under_sysadmin
  FROM sf_sec_role_reach
  WHERE top_role IN ('SYSADMIN', 'ACCOUNTADMIN') AND depth > 0
  GROUP BY role_name
),
j AS (
  SELECT r.*, COALESCE(e.effective_users, 0) AS effective_users, COALESCE(e.direct_users, 0) AS direct_users,
         COALESCE(g.privileges, 0) AS privileges, COALESCE(g.child_roles, 0) AS child_roles,
         COALESCE(p.parent_roles, 0) AS parent_roles, COALESCE(b.depth_below, 0) AS depth_below,
         NULLIF(b.inherited_admin_roles, '') AS inherited_admin_roles, COALESCE(a.under_sysadmin, FALSE) AS under_sysadmin,
         COUNT(*) OVER () AS custom_roles_total
  FROM roles r
  LEFT JOIN eff_users e ON e.role_name = r.role_name
  LEFT JOIN grants g ON g.role_name = r.role_name
  LEFT JOIN parents p ON p.role_name = r.role_name
  LEFT JOIN below b ON b.top_role = r.role_name
  LEFT JOIN above a ON a.role_name = r.role_name
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, role_id, role_name, owner_role, created_on, role_comment,
       effective_users, direct_users, privileges, child_roles, parent_roles, depth_below, under_sysadmin,
       inherited_admin_roles, custom_roles_total,
       ARRAY_TO_STRING(ARRAY_CONSTRUCT_COMPACT(
         IFF(inherited_admin_roles IS NOT NULL, 'inherits ' || inherited_admin_roles, NULL),
         IFF(effective_users = 0, 'no user can use it', NULL),
         IFF(privileges = 0 AND child_roles = 0, 'holds no privileges or roles', NULL),
         IFF(depth_below > :max_depth, depth_below || ' levels of inherited roles', NULL),
         IFF(NOT under_sysadmin, 'does not roll up to SYSADMIN', NULL)), '; ') AS reasons,
       CAST(NULL AS VARCHAR) AS not_assessed_reason,
       CASE
         WHEN inherited_admin_roles IS NOT NULL THEN 'CRITICAL'
         WHEN effective_users = 0 OR (privileges = 0 AND child_roles = 0) OR depth_below > :max_depth
              OR NOT under_sysadmin THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM j
ORDER BY CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, role_name
