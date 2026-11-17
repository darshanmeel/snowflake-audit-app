-- query_id: sf_gov_public_role_grants
-- title: Privileges granted to PUBLIC
-- domain: governance_access   tier: standard
-- entity: objects = object_fqn
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: none
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one live privilege held by the PUBLIC role, which every user and role in the
--   account has. object_fqn is the object; object_type is what GRANTED_ON reports (TABLE, VIEW,
--   DATABASE, WAREHOUSE, INTEGRATION, ROLE ...). can_write_or_own marks write, create, apply, manage
--   and ownership privileges; is_snowflake_default marks a grant with no granting role (Snowflake's own).
-- healthy: status = OK for USAGE on functions, procedures and file formats, and on the Snowflake sample
--   data.
-- investigate_if: WARN for USAGE on databases, schemas, warehouses and stages, read access to data
--   (SELECT, READ) that is not sample data, or USE AI FUNCTIONS on the account (Snowflake's default
--   grant); CRITICAL when PUBLIC can write or own anything (can_write_or_own), holds a role, an
--   integration or another account-level privilege.
-- actions: 1) REVOKE the privilege from PUBLIC and grant it to a functional role instead (free); 2)
--   check future grants on schemas for PUBLIC (SHOW FUTURE GRANTS IN SCHEMA) so it does not come back
--   (free)
-- next: none
-- caveats: future grants are not in ACCOUNT_USAGE, so only existing objects are seen. Lags up to 2
--   hours.
WITH g AS (
  SELECT privilege, granted_on AS object_type, name AS object_name, table_catalog, table_schema,
         COALESCE(table_catalog || '.', '') || COALESCE(table_schema || '.', '') || name AS object_fqn,
         LOWER(TO_VARCHAR(grant_option)) = 'true' AS grant_option, granted_by, created_on,
         -- what a grant to PUBLIC can change or own, not only read or use
         (privilege = 'OWNERSHIP' OR privilege IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'WRITE', 'MODIFY', 'REBUILD')
          OR privilege LIKE 'CREATE %' OR privilege LIKE 'APPLY%' OR privilege LIKE 'MANAGE %') AS can_write_or_own,
         -- Snowflake's own grants (USE AI FUNCTIONS on a new account) carry no granting role
         COALESCE(NULLIF(granted_by, ''), 'SNOWFLAKE') = 'SNOWFLAKE' AS is_snowflake_default
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_ROLES
  WHERE grantee_name = 'PUBLIC' AND granted_to IN ('ROLE', 'ACCOUNT ROLE') AND deleted_on IS NULL
),
k AS (
  SELECT g.*,
         (COALESCE(table_catalog, object_name) IN ('SNOWFLAKE_SAMPLE_DATA', 'SNOWFLAKE')) AS is_sample_or_system,
         CASE
           -- Snowflake grants this to PUBLIC by default; sf_ai_access_open_to_all rates it the same way
           WHEN object_type = 'ACCOUNT' AND privilege = 'USE AI FUNCTIONS' AND NOT grant_option THEN 'WARN'
           WHEN can_write_or_own OR object_type IN ('ROLE', 'ACCOUNT', 'INTEGRATION', 'USER')
                OR grant_option THEN 'CRITICAL'
           WHEN object_type IN ('FUNCTION', 'PROCEDURE', 'FILE_FORMAT', 'SEQUENCE') THEN 'OK'
           ELSE 'WARN'
         END AS base_status
  FROM g
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, privilege, object_type, object_fqn, object_name,
       table_catalog AS database_name, table_schema AS schema_name, grant_option, granted_by AS granted_by_role,
       created_on AS granted_on_time, is_sample_or_system, can_write_or_own, is_snowflake_default,
       'PUBLIC has ' || privilege || ' on ' || object_type || ' ' || object_fqn
         || IFF(grant_option, ' with grant option', '')
         || IFF(is_snowflake_default, ' (Snowflake default grant)', '') AS reasons,
       CAST(NULL AS VARCHAR) AS not_assessed_reason,
       CASE WHEN is_sample_or_system AND base_status = 'WARN' THEN 'OK' ELSE base_status END AS status
FROM k
ORDER BY CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, object_type, object_fqn
