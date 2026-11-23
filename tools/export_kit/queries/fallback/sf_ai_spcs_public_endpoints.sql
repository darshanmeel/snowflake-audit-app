-- query_id: sf_ai_spcs_public_endpoints
-- shims: GRANTS_TO_ROLES, ROLES, GRANTS_TO_USERS, SERVICES
-- reads: INFORMATION_SCHEMA table functions SHOW GRANTS TO ROLE and SHOW GRANTS TO DATABASE ROLE (per role), SHOW ROLES, SHOW GRANTS OF ROLE (per role), SHOW SERVICES
-- fallback_note: current grants to account and database roles; no inherited or future grants; account roles only (no database or instance roles); the name stands in for the role id; current role grants to users; live services only; the name stands in for ids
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
  FROM __SHIM_GRANTS_TO_ROLES__
  WHERE granted_on IN ('ROLE', 'DATABASE_ROLE') AND granted_to IN ('ROLE', 'ACCOUNT ROLE', 'DATABASE_ROLE')
    AND privilege = 'USAGE' AND deleted_on IS NULL
),
-- every role at depth 0 and every grant at depth 1; tail is the path after the first role
sf_sec_role_r0 AS (
  SELECT name AS top_role, name AS role_name, 0 AS depth, 0 AS max_depth, CAST('' AS VARCHAR) AS tail
  FROM __SHIM_ROLES__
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
  WHERE r.top_role IN (SELECT name FROM __SHIM_ROLES__ WHERE deleted_on IS NULL)
),
sf_sec_user_roles AS (
  SELECT gu.grantee_name AS user_name, gu.role AS granted_role, r.role_name, r.depth, r.path
  FROM __SHIM_GRANTS_TO_USERS__ gu
  JOIN sf_sec_role_reach r ON r.top_role = gu.role
  WHERE gu.deleted_on IS NULL
),
b AS (
  SELECT grantee_name, granted_to, created_on, deleted_on
  FROM __SHIM_GRANTS_TO_ROLES__
  WHERE granted_on = 'ACCOUNT' AND privilege = 'BIND SERVICE ENDPOINT'
),
bacct AS (
  SELECT COUNT(*) AS grant_rows,
         COUNT_IF(grantee_name = 'PUBLIC' AND deleted_on IS NULL) > 0 AS public_holds,
         MAX(IFF(grantee_name = 'PUBLIC' AND deleted_on IS NULL, created_on, NULL)) AS public_granted_on,
         MAX(IFF(grantee_name = 'PUBLIC', deleted_on, NULL)) AS public_revoked_on,
         COUNT(DISTINCT IFF(grantee_name <> 'PUBLIC' AND deleted_on IS NULL, grantee_name, NULL)) AS other_roles
  FROM b
),
-- a role can bind when it, or a role it inherits, holds the privilege (ACCOUNTADMIN holds it by default)
binders AS (
  SELECT DISTINCT r.top_role AS role_name
  FROM sf_sec_role_reach r
  JOIN b ON b.grantee_name = r.role_name AND b.deleted_on IS NULL AND b.granted_to IN ('ROLE', 'ACCOUNT ROLE')
  UNION
  SELECT 'ACCOUNTADMIN'
),
svc AS (
  SELECT service_id, service_catalog || '.' || service_schema || '.' || service_name AS service_full_name,
         service_name, service_owner, service_owner_role_type, compute_pool_id, compute_pool_name, auto_resume,
         created, last_resumed, last_suspended
  FROM __SHIM_SERVICES__
  WHERE deleted IS NULL AND NOT COALESCE(is_job, FALSE)
  QUALIFY ROW_NUMBER() OVER (PARTITION BY service_id ORDER BY last_altered DESC NULLS LAST) = 1
),
s AS (
  SELECT svc.*,
         last_suspended IS NULL OR last_resumed > last_suspended AS is_running,
         (last_suspended IS NULL OR last_resumed > last_suspended) OR COALESCE(auto_resume, FALSE) AS reachable,
         CASE WHEN COALESCE(service_owner_role_type, 'ROLE') NOT IN ('ROLE', 'ACCOUNT ROLE') THEN NULL
              WHEN service_owner IN (SELECT role_name FROM binders) THEN TRUE
              WHEN (SELECT public_holds FROM bacct) THEN TRUE
              WHEN (SELECT grant_rows FROM bacct) = 0 THEN NULL
              ELSE FALSE END AS owner_can_bind,
         CASE WHEN COALESCE(service_owner_role_type, 'ROLE') NOT IN ('ROLE', 'ACCOUNT ROLE') THEN NULL
              WHEN service_owner = 'ACCOUNTADMIN' THEN 'ACCOUNTADMIN'
              WHEN service_owner IN (SELECT role_name FROM binders) THEN 'owner role'
              WHEN (SELECT public_holds FROM bacct) THEN 'PUBLIC' END AS bind_via
  FROM svc
),
acct AS (
  SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, 'account' AS row_kind,
         '(account) BIND SERVICE ENDPOINT on PUBLIC' AS service_full_name, CAST(NULL AS NUMBER) AS service_id,
         CAST(NULL AS VARCHAR) AS service_owner, CAST(NULL AS VARCHAR) AS compute_pool_name,
         CAST(NULL AS BOOLEAN) AS is_running, CAST(NULL AS BOOLEAN) AS reachable,
         IFF(grant_rows = 0, NULL, public_holds) AS owner_can_bind, IFF(public_holds, 'PUBLIC', NULL) AS bind_via,
         public_granted_on, public_revoked_on, other_roles,
         CASE WHEN grant_rows = 0 THEN 'privilege_not_listed' END AS not_assessed_reason,
         CASE WHEN grant_rows = 0 THEN 'NOT_ASSESSED' WHEN public_holds THEN 'WARN' ELSE 'OK' END AS status
  FROM bacct
),
rows_ AS (
  SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, 'service' AS row_kind,
         service_full_name || ' (' || service_id || ')' AS service_full_name, service_id, service_owner,
         compute_pool_name || ' (' || compute_pool_id || ')' AS compute_pool_name, is_running, reachable,
         owner_can_bind, bind_via, CAST(NULL AS TIMESTAMP_LTZ) AS public_granted_on,
         CAST(NULL AS TIMESTAMP_LTZ) AS public_revoked_on, CAST(NULL AS NUMBER) AS other_roles,
         CASE WHEN owner_can_bind IS NULL AND COALESCE(service_owner_role_type, 'ROLE') NOT IN ('ROLE', 'ACCOUNT ROLE')
                THEN 'owner_not_resolved'
              WHEN owner_can_bind IS NULL THEN 'privilege_not_listed' END AS not_assessed_reason,
         CASE WHEN owner_can_bind IS NULL THEN 'NOT_ASSESSED'
              WHEN owner_can_bind AND reachable THEN 'WARN'
              ELSE 'OK' END AS status
  FROM s
)
SELECT * FROM (
  SELECT * FROM acct
  UNION ALL
  SELECT * FROM rows_
)
ORDER BY CASE row_kind WHEN 'account' THEN 0 ELSE 1 END,
         CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 WHEN 'NOT_ASSESSED' THEN 2 ELSE 3 END, service_full_name
