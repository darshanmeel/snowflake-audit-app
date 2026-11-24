-- query_id: sf_acc_object_grant_log
-- title: Grants and revokes on each object, with the date and the role that gave them
-- domain: governance_access   tier: standard
-- entity: objects = object_fqn
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export date
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one right given to or taken from one role on one object, with its last date.
--   granted_by_role is the role Snowflake records, which is not always the person who ran the statement.
-- healthy: status = OK: the right did not go to PUBLIC and may not be passed on.
-- investigate_if: WARN when the right went to PUBLIC or may be passed on (grant option); CRITICAL when PUBLIC
--   got the right to change data.
-- actions: 1) ask the owner of the object whether the right is needed (free); 2) REVOKE it from PUBLIC or
--   without its grant option (config).
-- next: none
-- caveats: GRANTS_TO_ROLES lags up to 2 hours, holds no grants on dropped objects and covers a subset of
--   object kinds. With MANAGE GRANTS the recorded grantor is the object owner. The user who ran the grant is not
--   recorded there. OWNERSHIP is left out.
WITH g AS (
  SELECT 'GRANT' AS change_kind, created_on AS changed_at, privilege, granted_on, name, table_catalog, table_schema,
         grantee_name, granted_to, granted_by, grant_option
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES
  WHERE created_on >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND created_on < __AS_OF_DATE__
  UNION ALL
  SELECT 'REVOKE', deleted_on, privilege, granted_on, name, table_catalog, table_schema, grantee_name, granted_to, granted_by, grant_option
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES
  WHERE deleted_on >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND deleted_on < __AS_OF_DATE__
),
n AS (
  SELECT g.*,
         CASE WHEN STARTSWITH(name, table_catalog || '.') THEN name
              WHEN granted_on = 'DATABASE' OR table_catalog IS NULL THEN name
              WHEN granted_on = 'SCHEMA' OR table_schema IS NULL THEN IFF(CONTAINS(name, '.'), name, table_catalog || '.' || name)
              ELSE IFF(CONTAINS(table_schema, '.'), table_schema, table_catalog || '.' || table_schema) || '.' || name END AS object_fqn
  FROM g
  -- roles and warehouses are in sf_sec_privileged_grant_changes; a schema owner's own OWNERSHIP at creation is noise
  WHERE granted_on NOT IN ('ROLE', 'ACCOUNT', 'DATABASE_ROLE', 'USER') AND privilege <> 'OWNERSHIP'
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, UPPER(object_fqn) AS object_fqn, granted_on AS object_type, change_kind,
       privilege, grantee_name AS role_name, granted_to AS grantee_type, COALESCE(NULLIF(granted_by, ''), '(Snowflake)') AS granted_by_role,
       COALESCE(grant_option, FALSE) AS grant_option, MAX(changed_at)::TIMESTAMP_NTZ AS changed_at, COUNT(*) AS changes,
       CASE WHEN change_kind = 'GRANT' AND grantee_name = 'PUBLIC'
                 AND privilege IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'ALL', 'ALL PRIVILEGES') THEN 'CRITICAL'
            WHEN change_kind = 'GRANT' AND (grantee_name = 'PUBLIC' OR grant_option) THEN 'WARN'
            ELSE 'OK' END AS status
FROM n
GROUP BY object_fqn, granted_on, change_kind, privilege, grantee_name, granted_to, granted_by, grant_option
ORDER BY CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, changed_at DESC
