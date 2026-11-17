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
)
