-- query_id: sf_acc_future_grants
-- title: Future grants: rights every new object gets by itself
-- domain: governance_access   tier: standard
-- entity: future grants = future_objects, privilege, role_name
-- windowed: no
-- pre: SHOW FUTURE GRANTS IN ACCOUNT
-- reads: SHOW FUTURE GRANTS
-- requires: MANAGE GRANTS, or ownership of the databases and schemas (SHOW lists only what the role may see)
-- params: none
-- empty_if: role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one right that every new object of a kind in a database or schema gets by itself.
--   Revoking a right on today's objects does not stop it on new ones.
-- healthy: status = OK: the right does not go to PUBLIC and may not be passed on.
-- investigate_if: WARN when PUBLIC gets it or it may be passed on; CRITICAL when PUBLIC gets more than
--   reading.
-- actions: 1) REVOKE ... ON FUTURE <kind> IN SCHEMA ... FROM ROLE ... (config); 2) give it to a named role
--   instead (config).
-- next: none
-- caveats: Snowflake has no account-wide command: the export runs one SHOW per database and then per schema,
--   at most 500 in all, so on a very large account the list is a part. An empty list can also mean the role may
--   not see them.
WITH f AS (
  SELECT s."created_on" AS created_on, UPPER(s."privilege") AS privilege, UPPER(s."grant_on") AS grant_on, s."name" AS name,
         UPPER(s."grant_to") AS grantee_type, s."grantee_name" AS role_name,
         COALESCE(TRY_TO_BOOLEAN(TO_VARCHAR(s."grant_option")), FALSE) AS grant_option
  FROM TABLE(RESULT_SCAN(LAST_QUERY_ID())) s
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, SPLIT_PART(name, '.', 1) AS database_name,
       IFF(REGEXP_COUNT(name, '\\.') >= 2, SPLIT_PART(name, '.', 2), NULL) AS schema_name, name AS future_objects,
       grant_on AS object_type, privilege, role_name, grantee_type, grant_option, created_on,
       ARRAY_TO_STRING(ARRAY_CONSTRUCT_COMPACT(
         IFF(role_name = 'PUBLIC', 'every user gets it on every new object', NULL),
         IFF(privilege = 'OWNERSHIP', 'new objects belong to this role', NULL),
         IFF(grant_option, 'may be passed on', NULL)), '; ') AS reasons,
       CASE WHEN role_name = 'PUBLIC' AND privilege NOT IN ('SELECT', 'REFERENCES', 'USAGE', 'READ', 'MONITOR') THEN 'CRITICAL'
            WHEN role_name = 'PUBLIC' OR grant_option THEN 'WARN'
            ELSE 'OK' END AS status
FROM f
ORDER BY CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, name, role_name, privilege
