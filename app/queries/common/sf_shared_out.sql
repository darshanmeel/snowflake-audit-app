-- What other accounts read outside ACCESS_HISTORY: an object granted to a share (a listing is a share too),
-- every object of a database whose database role is in a share, and every object of a database that
-- replicated in the view's year of history. One row per object, or per database when schema_name and
-- object_name are NULL; how says which.
sf_shared_out AS (
  SELECT UPPER(object_database) AS database_name, UPPER(object_schema) AS schema_name,
         UPPER(SPLIT_PART(object_name, '.', -1)) AS object_name, 'share' AS how
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_SHARES
  WHERE deleted_on IS NULL AND UPPER(privilege) = 'SELECT' AND object_schema IS NOT NULL
  UNION
  -- what a database role holds is not listed here, so the whole database counts as shared
  SELECT UPPER(object_database), NULL, NULL, 'share'
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_SHARES
  WHERE deleted_on IS NULL AND REPLACE(UPPER(granted_on), ' ', '_') = 'DATABASE_ROLE'
  UNION
  SELECT UPPER(database_name), NULL, NULL, 'replication'
  FROM SNOWFLAKE.ACCOUNT_USAGE.DATABASE_REPLICATION_USAGE_HISTORY
  WHERE start_time < __AS_OF_DATE__
)
