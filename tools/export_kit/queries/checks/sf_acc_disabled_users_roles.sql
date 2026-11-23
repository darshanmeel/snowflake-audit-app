-- query_id: sf_acc_disabled_users_roles
-- title: Disabled users that still hold roles
-- domain: governance_access   tier: deep
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.USERS, SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_USERS,
--   SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES, SNOWFLAKE.ACCOUNT_USAGE.ROLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: none
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one disabled user that has not been dropped. direct_roles counts roles granted to
--   the user; admin_roles lists the admin roles the user could use again.
-- healthy: status = OK when the user holds no roles.
-- investigate_if: WARN when the user still holds roles: enabling the user again brings all access back
--   at once; CRITICAL when one of them leads to an admin role.
-- actions: 1) revoke the roles, or drop the user when the person has left (free)
-- next: none
-- caveats: every user also holds PUBLIC, which is not counted. Lags up to 2 hours.
WITH -- Live users with the auth flags normalised: DISABLED and EXT_AUTHN_DUO can come back as VARIANT
-- text, and a NULL TYPE behaves as PERSON.
sf_sec_users AS (
  SELECT TO_VARCHAR(user_id) AS user_id, name AS user_name, email, created_on,
         COALESCE(UPPER(type), 'PERSON') AS user_type,
         COALESCE(TRY_TO_BOOLEAN(TO_VARCHAR(disabled)), FALSE) AS is_disabled,
         COALESCE(has_password, FALSE) AS has_password,
         COALESCE(has_mfa, FALSE) AS has_mfa,
         COALESCE(TRY_TO_BOOLEAN(TO_VARCHAR(ext_authn_duo)), FALSE) AS has_duo,
         COALESCE(has_rsa_public_key, FALSE) AS has_rsa_key,
         UPPER(default_role) AS default_role, UPPER(default_secondary_role) AS default_secondary_role,
         last_success_login, password_last_set_time, locked_until_time, owner
  FROM SNOWFLAKE.ACCOUNT_USAGE.USERS
  -- Snowflake-managed users (SNOWFLAKE, WORKSHEETS_APP_USER) are not the customer's to change.
  WHERE deleted_on IS NULL AND COALESCE(UPPER(type), '') <> 'SNOWFLAKE_SERVICE'
    AND UPPER(name) NOT IN ('SNOWFLAKE', 'WORKSHEETS_APP_USER')
),
-- Role hierarchy from live role-to-role grants: every role a role inherits (itself at depth 0), and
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
held AS (
  SELECT user_name, COUNT(DISTINCT granted_role) AS direct_roles,
         LISTAGG(DISTINCT granted_role, ', ') WITHIN GROUP (ORDER BY granted_role) AS role_list,
         COUNT(DISTINCT role_name) AS reachable_roles,
         LISTAGG(DISTINCT IFF(role_name IN ('ACCOUNTADMIN', 'SECURITYADMIN', 'ORGADMIN', 'USERADMIN', 'SYSADMIN'),
                              role_name, NULL), ', ') AS admin_roles
  FROM sf_sec_user_roles
  GROUP BY user_name
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, u.user_id, u.user_name, u.user_type, u.default_role,
       u.last_success_login, COALESCE(h.direct_roles, 0) AS direct_roles, h.role_list,
       COALESCE(h.reachable_roles, 0) AS reachable_roles, NULLIF(h.admin_roles, '') AS admin_roles,
       ARRAY_TO_STRING(ARRAY_CONSTRUCT_COMPACT(
         IFF(COALESCE(h.direct_roles, 0) > 0, 'disabled but holds ' || h.role_list, NULL),
         IFF(NULLIF(h.admin_roles, '') IS NOT NULL, 'could use ' || h.admin_roles || ' again', NULL)), '; ') AS reasons,
       CAST(NULL AS VARCHAR) AS not_assessed_reason,
       CASE
         WHEN NULLIF(h.admin_roles, '') IS NOT NULL THEN 'CRITICAL'
         WHEN COALESCE(h.direct_roles, 0) > 0 THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM sf_sec_users u
LEFT JOIN held h ON h.user_name = u.user_name
WHERE u.is_disabled
ORDER BY CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, direct_roles DESC, u.user_name
