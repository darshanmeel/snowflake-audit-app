-- query_id: sf_acc_roles_held_unused
-- title: Roles a user holds and did not use
-- domain: governance_access   tier: deep
-- entity: users and roles = user_name, role_name
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_USERS, SNOWFLAKE.ACCOUNT_USAGE.USERS,
--   SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export date
-- not_assessed_reasons: held_under_a_window: the role was given inside the window, too short to call it
--   unused; secondary_roles_used: the user worked with secondary roles on, so any of their roles may have done
--   it
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one role granted directly to one user. role_queries = the queries the user ran with
--   that role as the main role; user_queries = all their queries. held_since = when it was given.
-- healthy: status = OK when the role was used, or the user ran nothing at all (see the idle users check).
-- investigate_if: WARN when the user worked and never with this role, or is disabled and still holds it;
--   CRITICAL when the unused role is an admin role.
-- actions: 1) ask the user whether the role is needed (free); 2) REVOKE ROLE ... FROM USER ... (config).
-- next: none
-- caveats: a role used only through another role counts as that other role. A role may be held for
--   emergencies: check before revoking. QUERY_HISTORY lags up to 45 minutes; work through drivers that keep a
--   session role is counted by the role of each query.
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
held AS (
  SELECT grantee_name AS user_name, role AS role_name, MIN(created_on) AS held_since
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_USERS
  WHERE deleted_on IS NULL
  GROUP BY 1, 2
),
used AS (
  SELECT user_name, role_name, COUNT(*) AS queries, MAX(start_time) AS last_used
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__ AND role_name IS NOT NULL
  GROUP BY 1, 2
),
-- with secondary roles on, any role of the user may have done the work: none of them is called unused
sec AS (
  SELECT user_name, COUNT(*) AS secondary_queries
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__ AND secondary_role_stats IS NOT NULL
  GROUP BY 1
),
act AS (SELECT user_name, SUM(queries) AS queries FROM used GROUP BY 1),
j AS (
  SELECT h.user_name, u.user_type, u.is_disabled, h.role_name, h.held_since, COALESCE(x.queries, 0) AS role_queries, x.last_used,
         COALESCE(a.queries, 0) AS user_queries, COALESCE(s.secondary_queries, 0) AS secondary_queries,
         h.role_name IN ('ACCOUNTADMIN', 'SECURITYADMIN', 'SYSADMIN', 'USERADMIN', 'ORGADMIN') AS is_admin_role,
         h.held_since >= DATEADD(day, -:period_days, __AS_OF_DATE__) AS is_new
  FROM held h
  JOIN sf_sec_users u ON u.user_name = h.user_name
  LEFT JOIN used x ON x.user_name = h.user_name AND x.role_name = h.role_name
  LEFT JOIN act a ON a.user_name = h.user_name
  LEFT JOIN sec s ON s.user_name = h.user_name
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, user_name, user_type, role_name, is_admin_role,
       held_since::TIMESTAMP_NTZ AS held_since, role_queries, last_used::TIMESTAMP_NTZ AS last_used, user_queries,
       ARRAY_TO_STRING(ARRAY_CONSTRUCT_COMPACT(
         IFF(role_queries = 0 AND user_queries > 0, 'the user worked, never with this role', NULL),
         IFF(role_queries = 0 AND user_queries = 0, 'the user ran no query', NULL),
         IFF(is_admin_role AND role_queries = 0, 'an admin role', NULL),
         IFF(is_disabled, 'the user is disabled', NULL)), '; ') AS reasons,
       CASE WHEN role_queries = 0 AND is_new THEN 'held_under_a_window'
            WHEN role_queries = 0 AND secondary_queries > 0 THEN 'secondary_roles_used' END AS not_assessed_reason,
       CASE WHEN role_queries > 0 THEN 'OK'
            WHEN is_new OR secondary_queries > 0 THEN 'NOT_ASSESSED'
            WHEN is_admin_role THEN 'CRITICAL'
            WHEN user_queries > 0 OR is_disabled THEN 'WARN'
            ELSE 'OK' END AS status
FROM j
ORDER BY CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 WHEN 'OK' THEN 2 ELSE 3 END, user_queries DESC, user_name, role_name
