-- query_id: sf_obj_iceberg_tables
-- reads: SNOWFLAKE.ACCOUNT_USAGE.TABLES, SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY
-- fallback_note: from ACCOUNT_USAGE.TABLES, as SHOW ICEBERG TABLES failed for this role: catalog, external volume and auto-refresh are not known, so only unread tables can flag
-- Same columns as checks/sf_obj_iceberg_tables.sql. Every live Iceberg table TABLES lists, whatever the
-- role holds on it; the columns only SHOW has are NULL.
WITH i AS (
  SELECT table_catalog AS database_name, table_schema AS schema_name, table_name,
         table_catalog || '.' || table_schema || '.' || table_name AS table_fqn,
         MAX(table_owner) AS table_owner, MAX(table_id) AS table_id, MAX(row_count) AS row_count,
         MAX(bytes) AS bytes, MAX(last_altered) AS last_altered, MIN(created) AS created_on
  FROM SNOWFLAKE.ACCOUNT_USAGE.TABLES
  WHERE deleted IS NULL AND is_iceberg = 'YES'
  GROUP BY 1, 2, 3, 4
),
ah AS (
  SELECT ah.query_id, ah.query_start_time, f.value:"objectId"::NUMBER AS table_id,
         UPPER(f.value:"objectName"::STRING) AS name_key
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(input => ARRAY_CAT(COALESCE(ah.direct_objects_accessed, ARRAY_CONSTRUCT()),
                                          COALESCE(ah.base_objects_accessed, ARRAY_CONSTRUCT()))) f
  WHERE ah.query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__)
    AND ah.query_start_time < __AS_OF_DATE__
),
reads AS (
  SELECT table_id, COUNT(DISTINCT query_id) AS read_queries, MAX(query_start_time) AS last_read_at
  FROM ah WHERE table_id IS NOT NULL GROUP BY 1
),
reads_by_name AS (
  SELECT name_key, COUNT(DISTINCT query_id) AS read_queries, MAX(query_start_time) AS last_read_at
  FROM ah GROUP BY 1
),
seen AS (
  SELECT COUNT(*) AS access_rows FROM ah
),
j AS (
  SELECT i.*,
         DATEDIFF(day, COALESCE(i.last_altered, i.created_on), LEAST(CURRENT_TIMESTAMP(), CAST(__AS_OF_DATE__ AS TIMESTAMP))) AS days_since_change,
         COALESCE(r.read_queries, rn.read_queries, 0) AS read_queries,
         COALESCE(r.last_read_at, rn.last_read_at) AS last_read_at, seen.access_rows,
         (seen.access_rows > 0 AND r.table_id IS NULL AND rn.name_key IS NULL
          AND i.created_on < DATEADD(day, -:period_days, __AS_OF_DATE__)) AS unread
  FROM i
  LEFT JOIN reads r ON r.table_id = i.table_id
  LEFT JOIN reads_by_name rn ON r.table_id IS NULL AND rn.name_key = UPPER(i.table_fqn)
  CROSS JOIN seen
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id,
       table_fqn, table_id, table_name, database_name, schema_name, table_owner,
       CAST(NULL AS VARCHAR) AS catalog_name, CAST(NULL AS VARCHAR) AS iceberg_table_type,
       CAST(NULL AS BOOLEAN) AS externally_managed, CAST(NULL AS VARCHAR) AS catalog_namespace,
       CAST(NULL AS VARCHAR) AS catalog_table_name, CAST(NULL AS VARCHAR) AS external_volume_name,
       CAST(NULL AS VARCHAR) AS base_location, CAST(NULL AS BOOLEAN) AS auto_refresh,
       CAST(NULL AS VARCHAR) AS refresh_state, created_on,
       last_altered, days_since_change, row_count, bytes / POWER(1024, 3) AS gb, read_queries, last_read_at,
       IFF(unread, 'not read in ' || :period_days || ' days', '') AS reasons,
       CASE WHEN access_rows = 0 THEN 'no_access_history' END AS not_assessed_reason,
       CASE
         WHEN unread THEN 'WARN'
         WHEN access_rows = 0 THEN 'NOT_ASSESSED'
         ELSE 'OK'
       END AS status
FROM j
ORDER BY CASE status WHEN 'WARN' THEN 0 ELSE 1 END, table_fqn
