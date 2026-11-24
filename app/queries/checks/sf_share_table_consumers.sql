-- query_id: sf_share_table_consumers
-- title: Which table or view goes to which outside account
-- domain: governance_access   tier: standard
-- entity: tables = table_fqn
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_SHARES, SNOWFLAKE.ACCOUNT_USAGE.SHARES,
--   SNOWFLAKE.DATA_SHARING_USAGE.LISTING_ACCESS_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export date
-- empty_if: role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one table or view in one outbound share, with the accounts that get the share.
--   listing_queries and last_listing_access are of the whole share, and only when it is a listing: Snowflake
--   does not record reads of a direct share.
-- healthy: status = OK when the share has a consumer.
-- investigate_if: WARN when a share carries the object and no account gets it: an open door nobody uses.
-- actions: 1) ask the share owner whether the object still has to be in the share (free); 2) REVOKE SELECT ON
--   ... FROM SHARE ... (config).
-- next: none
-- caveats: GRANTS_TO_SHARES lags up to 3 hours. A share given through a listing can show no target account
--   here. When an outside account last read one table is not recorded.
WITH g AS (
  SELECT share_name, UPPER(granted_on) AS object_type,
         UPPER(object_database) AS database_name, UPPER(object_schema) AS schema_name, UPPER(SPLIT_PART(object_name, '.', -1)) AS object_name,
         MIN(created_on) AS shared_since
  FROM SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_SHARES
  WHERE deleted_on IS NULL AND UPPER(privilege) = 'SELECT'
  GROUP BY 1, 2, 3, 4, 5
),
sh AS (
  SELECT UPPER(name) AS share_key, MAX(NULLIF(TRIM(target_accounts), '')) AS target_accounts,
         MAX(IFF(NULLIF(TRIM(target_accounts), '') IS NULL, 0, ARRAY_SIZE(SPLIT(target_accounts, ',')))) AS consumer_count
  FROM SNOWFLAKE.ACCOUNT_USAGE.SHARES
  WHERE deleted_on IS NULL
  GROUP BY 1
),
lah AS (
  SELECT UPPER(o:SHARE_NAME::VARCHAR) AS share_key, SUM(COALESCE(TRY_TO_NUMBER(TO_VARCHAR(o:QUERY_COUNT)), 1)) AS listing_queries,
         MAX(TRY_TO_DATE(TO_VARCHAR(o:QUERY_DATE))) AS last_listing_access
  FROM (SELECT OBJECT_CONSTRUCT(*) AS o FROM SNOWFLAKE.DATA_SHARING_USAGE.LISTING_ACCESS_HISTORY)
  WHERE TRY_TO_DATE(TO_VARCHAR(o:QUERY_DATE)) >= DATEADD(day, -:period_days, __AS_OF_DATE__)
    AND TRY_TO_DATE(TO_VARCHAR(o:QUERY_DATE)) < __AS_OF_DATE__
  GROUP BY 1
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, g.share_name, g.object_type,
       g.database_name || '.' || g.schema_name || '.' || g.object_name AS table_fqn, g.database_name, g.shared_since::TIMESTAMP_NTZ AS shared_since,
       COALESCE(sh.consumer_count, 0) AS consumer_count, sh.target_accounts AS consumer_accounts,
       l.listing_queries, l.last_listing_access,
       CASE WHEN COALESCE(sh.consumer_count, 0) = 0 THEN 'WARN' ELSE 'OK' END AS status
FROM g
LEFT JOIN sh ON sh.share_key = UPPER(SPLIT_PART(g.share_name, '.', -1))
LEFT JOIN lah l ON l.share_key = UPPER(SPLIT_PART(g.share_name, '.', -1))
ORDER BY consumer_count DESC, g.share_name, table_fqn
