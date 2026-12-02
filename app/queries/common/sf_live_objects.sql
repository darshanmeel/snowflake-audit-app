sf_live_objects AS (
  -- every table and view not dropped, by full name: ACCOUNT_USAGE.TABLES (tables, and views too) and VIEWS, each with
  -- DELETED once dropped
  SELECT UPPER(table_catalog || '.' || table_schema || '.' || table_name) AS fqn
  FROM SNOWFLAKE.ACCOUNT_USAGE.TABLES WHERE deleted IS NULL
  UNION
  SELECT UPPER(table_catalog || '.' || table_schema || '.' || table_name)
  FROM SNOWFLAKE.ACCOUNT_USAGE.VIEWS WHERE deleted IS NULL
)
