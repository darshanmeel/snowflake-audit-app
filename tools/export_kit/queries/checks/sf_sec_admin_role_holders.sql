-- query_id: sf_sec_admin_role_holders
-- title: Who holds ACCOUNTADMIN, SECURITYADMIN and ORGADMIN
-- domain: governance_access   tier: standard
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.USERS, SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_USERS,
--   SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES, SNOWFLAKE.ACCOUNT_USAGE.ROLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :max_accountadmins (default 5) accountadmins: limit above which the row flags; :stale_days
--   (default 90) stale days: value this check uses
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one live user x admin role (ACCOUNTADMIN, SECURITYADMIN, ORGADMIN, USERADMIN)
--   the user can use, directly or through a custom role (grant_path shows the chain); roles implied by
--   a higher system admin role the user holds are folded into that row. default_role_is_admin is TRUE
--   when the user starts every session in an admin role. accountadmin_holders is the account-wide count
--   of enabled users that can use ACCOUNTADMIN.
-- healthy: status = OK when the holder is an enabled person with MFA (or no password, i.e. SSO), signs
--   in regularly and does not default to the admin role; 2 to :max_accountadmins ACCOUNTADMIN holders.
-- investigate_if: WARN when the default role is an admin role, the holder is idle :stale_days+ days, is
--   a service user, the role comes through a custom role (inherited_depth > 0), or ACCOUNTADMIN holders
--   are under 2 or over :max_accountadmins; CRITICAL when an enabled holder has a password and no MFA.
-- actions: 1) set a non-admin DEFAULT_ROLE and use USE ROLE only when needed (free); 2) revoke admin
--   roles from idle, service and inherited holders; grant them to named people only (free); 3) enforce
--   MFA with an authentication policy on admin users (config)
-- next: none
-- caveats: MFA via an external IdP is not visible, so an SSO user with no password counts as covered;
--   a passkey or TOTP enrolled in CREDENTIALS is not read here (the INFORMATION_SCHEMA fallback has no
--   stand-in for it), so such a holder can read "password without MFA";
--   disabled holders are listed as OK for completeness. Lags up to 2 hours.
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
-- Every user who can use an admin role, at any depth: the walk starts at the 5 admin roles and goes up
-- to the roles that hold them, so it reads only their ancestors, not every role in the account.
-- Same columns as sf_sec_user_roles, admin rows only. A child role is NAME, its parent GRANTEE_NAME;
-- a database role is named DATABASE.ROLE, as in the Access Explorer.
sf_sec_admin_edges AS (
  SELECT IFF(granted_on = 'DATABASE_ROLE' AND NOT CONTAINS(name, '.'), table_catalog || '.' || name, name) AS child,
         IFF(granted_to = 'DATABASE_ROLE' AND NOT CONTAINS(grantee_name, '.'),
             table_catalog || '.' || grantee_name, grantee_name) AS parent
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES
  WHERE granted_on IN ('ROLE', 'DATABASE_ROLE') AND granted_to IN ('ROLE', 'ACCOUNT ROLE', 'DATABASE_ROLE')
    AND privilege = 'USAGE' AND deleted_on IS NULL
),
sf_sec_admin_reach AS (
  SELECT name AS top_role, name AS role_name, 0 AS depth, CAST(name AS VARCHAR) AS path
  FROM SNOWFLAKE.ACCOUNT_USAGE.ROLES
  WHERE deleted_on IS NULL AND name IN ('ACCOUNTADMIN', 'SECURITYADMIN', 'ORGADMIN', 'USERADMIN', 'SYSADMIN')
  UNION ALL
  SELECT e.parent, r.role_name, r.depth + 1, e.parent || ' > ' || r.path
  FROM sf_sec_admin_reach r
  JOIN sf_sec_admin_edges e ON e.child = r.top_role
  -- Snowflake forbids cycles; the cap only guards against a malformed history.
  WHERE r.depth < 20
),
sf_sec_admin_user_roles AS (
  SELECT gu.grantee_name AS user_name, gu.role AS granted_role, r.role_name, r.depth, r.path
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_USERS gu
  JOIN sf_sec_admin_reach r ON r.top_role = gu.role
  WHERE gu.deleted_on IS NULL
),
-- The shortest path per user and admin role; on a tie, through a system admin role, then by name, so a rerun
-- picks the same path.
best AS (
  SELECT user_name, role_name AS admin_role, depth, path AS grant_path, granted_role
  FROM sf_sec_admin_user_roles
  WHERE role_name IN ('ACCOUNTADMIN', 'SECURITYADMIN', 'ORGADMIN', 'USERADMIN')
  QUALIFY ROW_NUMBER() OVER (PARTITION BY user_name, role_name
                             ORDER BY depth, IFF(granted_role IN ('ACCOUNTADMIN', 'SECURITYADMIN', 'ORGADMIN', 'USERADMIN'), 0, 1), granted_role, path) = 1
),
-- A role implied by a higher system admin role (ACCOUNTADMIN > SECURITYADMIN > USERADMIN) is not a new fact.
held AS (
  SELECT * FROM best WHERE NOT (depth > 0 AND granted_role IN ('ACCOUNTADMIN', 'SECURITYADMIN', 'ORGADMIN', 'USERADMIN'))
),
j AS (
  SELECT h.*, u.user_id, u.email, u.user_type, u.is_disabled, u.has_password, u.has_mfa, u.has_duo, u.has_rsa_key,
         u.default_role, u.default_secondary_role, u.last_success_login,
         DATEDIFF(day, u.last_success_login, __AS_OF_DATE__) AS days_since_login,
         u.default_role IN ('ACCOUNTADMIN', 'SECURITYADMIN', 'ORGADMIN', 'USERADMIN') AS default_role_is_admin,
         (u.has_password AND NOT u.has_mfa AND NOT u.has_duo) AS password_without_mfa,
         COUNT(DISTINCT IFF(h.admin_role = 'ACCOUNTADMIN' AND NOT u.is_disabled, h.user_name, NULL)) OVER () AS accountadmin_holders
  FROM held h
  JOIN sf_sec_users u ON u.user_name = h.user_name
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, user_id, user_name, email, user_type, admin_role,
       granted_role, depth AS inherited_depth, grant_path, is_disabled, default_role, default_role_is_admin,
       default_secondary_role, has_password, has_mfa, has_duo, has_rsa_key, password_without_mfa,
       last_success_login, days_since_login, accountadmin_holders,
       ARRAY_TO_STRING(ARRAY_CONSTRUCT_COMPACT(
         IFF(password_without_mfa, 'password without MFA', NULL),
         IFF(default_role_is_admin, 'default role is ' || default_role, NULL),
         IFF(COALESCE(days_since_login, 99999) >= :stale_days, 'no sign-in for ' || COALESCE(TO_VARCHAR(days_since_login), 'ever'), NULL),
         IFF(user_type <> 'PERSON', user_type || ' user holds an admin role', NULL),
         IFF(depth > 0, 'inherited via ' || grant_path, NULL),
         IFF(admin_role = 'ACCOUNTADMIN' AND accountadmin_holders < 2, 'only one ACCOUNTADMIN holder', NULL),
         IFF(admin_role = 'ACCOUNTADMIN' AND accountadmin_holders > :max_accountadmins,
             accountadmin_holders || ' ACCOUNTADMIN holders', NULL)), '; ') AS reasons,
       CAST(NULL AS VARCHAR) AS not_assessed_reason,
       CASE
         WHEN is_disabled THEN 'OK'
         WHEN password_without_mfa THEN 'CRITICAL'
         WHEN default_role_is_admin OR COALESCE(days_since_login, 99999) >= :stale_days OR user_type <> 'PERSON'
              OR depth > 0
              OR (admin_role = 'ACCOUNTADMIN' AND (accountadmin_holders < 2 OR accountadmin_holders > :max_accountadmins))
           THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM j
ORDER BY CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, admin_role, user_name
