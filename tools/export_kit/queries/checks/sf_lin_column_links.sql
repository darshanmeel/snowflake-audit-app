-- query_id: sf_lin_column_links
-- title: Every column written from another column in the last year: which column came from which
-- domain: governance_access   tier: deep
-- entity: column links = target_fqn, target_column
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.TABLES, SNOWFLAKE.ACCOUNT_USAGE.VIEWS
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database (GOVERNANCE_VIEWER); Enterprise edition
-- params: :lookback_days (default 365) days of ACCESS_HISTORY it reads, counted back from the export date;
--   :row_cap (default 1000000) rows: the export keeps at most this many rows per window
-- empty_if: edition_too_low, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one column (target_fqn.target_column) a query wrote from another column in lookback_days.
--   is_direct means the query named the source (a view, when it read through one); is_base means the source
--   is the base column behind it. A column written from a view has both: the view's column and the table
--   column behind it. is_view_read: a query read one column of a view, and the base columns it read are that view
--   column's sources (a view is never written, so this is how its columns get any). source_kind and target_kind are the objects' types as ACCESS_HISTORY names them. queries
--   counts the writes, writers the users behind them. source_live and target_live are FALSE for a table or view since dropped. The Lineage page follows these hop by hop to each
--   column's first source and its last use.
-- healthy: n/a - inventory
-- investigate_if: n/a - inventory
-- actions: n/a - inventory, nothing to act on
-- next: sf_secx_sensitive_lineage_untagged
-- caveats: ACCESS_HISTORY needs Enterprise edition, lags up to 3 hours and keeps 365 days. With the export's
--   --access-history shared it reads the one saved read, not the view again. A column computed in the query
--   (a constant, CURRENT_TIMESTAMP) has no source and no row. A copy through a function, or through a
--   procedure that reads in one statement and writes in another, is not a link. Query text is never read. On a
--   very large account the export row cap can cut this list.
WITH sf_live_objects AS (
  -- every table and view not dropped, by full name: ACCOUNT_USAGE.TABLES (tables, and views too) and VIEWS, each with
  -- DELETED once dropped
  SELECT UPPER(table_catalog || '.' || table_schema || '.' || table_name) AS fqn
  FROM SNOWFLAKE.ACCOUNT_USAGE.TABLES WHERE deleted IS NULL
  UNION
  SELECT UPPER(table_catalog || '.' || table_schema || '.' || table_name)
  FROM SNOWFLAKE.ACCOUNT_USAGE.VIEWS WHERE deleted IS NULL
),
src AS (
  SELECT ah.query_id, ah.user_name, ah.query_start_time,
         UPPER(obj.value:objectName::VARCHAR) AS target_fqn, UPPER(obj.value:objectDomain::VARCHAR) AS target_kind,
         UPPER(col.value:columnName::VARCHAR) AS target_column, 'direct' AS how,
         UPPER(s.value:objectName::VARCHAR) AS source_fqn, UPPER(s.value:objectDomain::VARCHAR) AS source_kind,
         UPPER(s.value:columnName::VARCHAR) AS source_column
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(INPUT => ah.objects_modified) obj,
       LATERAL FLATTEN(INPUT => obj.value:columns) col,
       LATERAL FLATTEN(INPUT => col.value:directSources) s
  WHERE ah.query_start_time >= DATEADD(day, -:lookback_days, __AS_OF_DATE__) AND ah.query_start_time < __AS_OF_DATE__
  UNION ALL
  SELECT ah.query_id, ah.user_name, ah.query_start_time,
         UPPER(obj.value:objectName::VARCHAR), UPPER(obj.value:objectDomain::VARCHAR),
         UPPER(col.value:columnName::VARCHAR), 'base',
         UPPER(s.value:objectName::VARCHAR), UPPER(s.value:objectDomain::VARCHAR), UPPER(s.value:columnName::VARCHAR)
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(INPUT => ah.objects_modified) obj,
       LATERAL FLATTEN(INPUT => obj.value:columns) col,
       LATERAL FLATTEN(INPUT => col.value:baseSources) s
  WHERE ah.query_start_time >= DATEADD(day, -:lookback_days, __AS_OF_DATE__) AND ah.query_start_time < __AS_OF_DATE__
  UNION ALL
  -- a query that read one column of one view: the base columns it read are that view column's sources
  SELECT ah.query_id, ah.user_name, ah.query_start_time,
         UPPER(v.value:objectName::VARCHAR), UPPER(v.value:objectDomain::VARCHAR),
         UPPER(vc.value:columnName::VARCHAR), 'read',
         UPPER(b.value:objectName::VARCHAR), UPPER(b.value:objectDomain::VARCHAR), UPPER(bc.value:columnName::VARCHAR)
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(INPUT => ah.direct_objects_accessed) v,
       LATERAL FLATTEN(INPUT => v.value:columns) vc,
       LATERAL FLATTEN(INPUT => ah.base_objects_accessed) b,
       LATERAL FLATTEN(INPUT => b.value:columns) bc
  WHERE ah.query_start_time >= DATEADD(day, -:lookback_days, __AS_OF_DATE__) AND ah.query_start_time < __AS_OF_DATE__
    AND ARRAY_SIZE(ah.direct_objects_accessed) = 1 AND ARRAY_SIZE(v.value:columns) = 1
    AND UPPER(v.value:objectDomain::VARCHAR) LIKE '%VIEW%'
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, source_fqn, MAX(source_kind) AS source_kind, source_column,
       target_fqn, MAX(target_kind) AS target_kind, target_column,
       BOOLOR_AGG(how = 'direct') AS is_direct, BOOLOR_AGG(how = 'base') AS is_base, BOOLOR_AGG(how = 'read') AS is_view_read,
       COUNT(DISTINCT query_id) AS queries, COUNT(DISTINCT user_name) AS writers, MAX(query_start_time) AS last_written,
       IFF(UPPER(MAX(source_kind)) IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW', 'DYNAMIC TABLE', 'EXTERNAL TABLE', 'ICEBERG TABLE', 'SECURE VIEW')
         AND MAX(ls.fqn) IS NULL, FALSE, TRUE) AS source_live,
       IFF(UPPER(MAX(target_kind)) IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW', 'DYNAMIC TABLE', 'EXTERNAL TABLE', 'ICEBERG TABLE', 'SECURE VIEW')
         AND MAX(lt.fqn) IS NULL, FALSE, TRUE) AS target_live
FROM src
-- live or dropped by joining the live list: an IN subquery inside IFF fails on Snowflake (error 2031)
LEFT JOIN sf_live_objects ls ON ls.fqn = source_fqn
LEFT JOIN sf_live_objects lt ON lt.fqn = target_fqn
WHERE source_fqn IS NOT NULL AND source_column IS NOT NULL AND target_fqn IS NOT NULL AND target_column IS NOT NULL
  AND NOT (source_fqn = target_fqn AND source_column = target_column)
GROUP BY source_fqn, source_column, target_fqn, target_column
ORDER BY target_fqn, target_column, source_fqn, source_column
