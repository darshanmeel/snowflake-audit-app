-- query_id: sf_lin_copied_links
-- title: Every copy between objects in the last year: which object was written from which
-- domain: governance_access   tier: deep
-- entity: lineage links = source_fqn, target_fqn
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.TABLES, SNOWFLAKE.ACCOUNT_USAGE.VIEWS
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database (GOVERNANCE_VIEWER); Enterprise edition
-- params: :lookback_days (default 365) days of ACCESS_HISTORY it reads, counted back from the export date;
--   :row_cap (default 1000000) rows: the export keeps at most this many rows per window
-- empty_if: edition_too_low, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one object (target_fqn) that a query wrote from another (source_fqn) in lookback_days.
--   The page's period does not shorten it, so a table refilled every few months still links.
--   source_kind and target_kind are the objects' types as ACCESS_HISTORY names them (TABLE, VIEW, STAGE,
--   EXTERNAL TABLE ...). how is columns when the write recorded which column came from which, objects when it did
--   not (a COPY INTO from a stage, a write without column detail): then every object the query read directly is a
--   source, stages too; joined when no written column ever came from it, only joined or filtered on (a lookup
--   table). source_live and target_live are FALSE for a table or view dropped since (ACCOUNT_USAGE.TABLES
--   has no live row of that name); other kinds read TRUE. columns counts the target columns written, queries the
--   writes and writers the users behind them. The Lineage explorer walks these links with sf_lin_declared_links.
-- healthy: n/a - inventory
-- investigate_if: n/a - inventory
-- actions: n/a - inventory, nothing to act on
-- next: sf_lin_table_flows
-- caveats: ACCESS_HISTORY needs Enterprise edition, lags up to 3 hours and keeps 365 days; a year of it is
--   the heaviest read of the lineage checks, so a smaller lookback_days speeds a large account up. Only column
--   lineage of writes is read, and a write without it links every object it read; a copy by an external tool is not a link here. A query that
--   writes a table from itself is left out. Query text is never read. On a very large account the export
--   row cap can cut this list.
WITH sf_live_objects AS (
  -- every table and view not dropped, by full name: ACCOUNT_USAGE.TABLES (tables, and views too) and VIEWS, each with
  -- DELETED once dropped
  SELECT UPPER(table_catalog || '.' || table_schema || '.' || table_name) AS fqn
  FROM SNOWFLAKE.ACCOUNT_USAGE.TABLES WHERE deleted IS NULL
  UNION
  SELECT UPPER(table_catalog || '.' || table_schema || '.' || table_name)
  FROM SNOWFLAKE.ACCOUNT_USAGE.VIEWS WHERE deleted IS NULL
),
edges AS (
  SELECT ah.query_id, ah.user_name, ah.query_start_time,
         UPPER(obj.value:objectName::VARCHAR) AS target_fqn, UPPER(obj.value:objectDomain::VARCHAR) AS target_kind,
         UPPER(col.value:columnName::VARCHAR) AS target_column,
         UPPER(src.value:objectName::VARCHAR) AS source_fqn, UPPER(src.value:objectDomain::VARCHAR) AS source_kind,
         UPPER(src.value:columnName::VARCHAR) AS source_column
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(INPUT => ah.objects_modified, OUTER => TRUE) obj,
       LATERAL FLATTEN(INPUT => obj.value:columns, OUTER => TRUE) col,
       -- the object a written column was copied from as the query named it (a view stays a view); base when only that is kept
       LATERAL FLATTEN(INPUT => IFF(ARRAY_SIZE(col.value:directSources) > 0, col.value:directSources, col.value:baseSources), OUTER => TRUE) src
  WHERE ah.query_start_time >= DATEADD(day, -:lookback_days, __AS_OF_DATE__) AND ah.query_start_time < __AS_OF_DATE__
),
-- every object a write read directly that no written column names as its source: all of them when the write recorded
-- no column source (COPY INTO from a stage, ...), else the ones only joined or filtered on
moved AS (
  SELECT ah.query_id, ah.user_name, ah.query_start_time,
         IFF(CONTAINS(COALESCE(TO_VARCHAR(obj.value:columns), ''), 'Sources":[{'), 'joined', 'objects') AS how,
         UPPER(obj.value:objectName::VARCHAR) AS target_fqn, UPPER(obj.value:objectDomain::VARCHAR) AS target_kind,
         UPPER(src.value:objectName::VARCHAR) AS source_fqn, UPPER(src.value:objectDomain::VARCHAR) AS source_kind
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(INPUT => ah.objects_modified) obj,
       LATERAL FLATTEN(INPUT => ah.direct_objects_accessed) src
  WHERE ah.query_start_time >= DATEADD(day, -:lookback_days, __AS_OF_DATE__) AND ah.query_start_time < __AS_OF_DATE__
    AND NOT CONTAINS(COALESCE(TO_VARCHAR(obj.value:columns), ''), '"objectName":"' || src.value:objectName::VARCHAR || '"')
),
links AS (
  SELECT source_fqn, MAX(source_kind) AS source_kind, target_fqn, MAX(target_kind) AS target_kind, 'columns' AS how,
         COUNT(DISTINCT target_column) AS columns, COUNT(DISTINCT query_id) AS queries,
         COUNT(DISTINCT user_name) AS writers, MAX(query_start_time) AS last_written
  FROM edges
  WHERE source_fqn IS NOT NULL AND target_fqn IS NOT NULL AND source_column IS NOT NULL AND source_fqn <> target_fqn
  GROUP BY source_fqn, target_fqn
  UNION ALL
  SELECT source_fqn, MAX(source_kind), target_fqn, MAX(target_kind), how, 0, COUNT(DISTINCT query_id),
         COUNT(DISTINCT user_name), MAX(query_start_time)
  FROM moved
  WHERE source_fqn IS NOT NULL AND target_fqn IS NOT NULL AND source_fqn <> target_fqn
  GROUP BY source_fqn, target_fqn, how
)
-- one row a pair: copied with column detail first, then copied without it, joined only when it never was copied
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, source_fqn, source_kind, target_fqn, target_kind,
       how, columns, queries, writers, last_written,
       IFF(UPPER(source_kind) IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW', 'DYNAMIC TABLE', 'EXTERNAL TABLE', 'ICEBERG TABLE', 'SECURE VIEW')
         AND ls.fqn IS NULL, FALSE, TRUE) AS source_live,
       IFF(UPPER(target_kind) IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW', 'DYNAMIC TABLE', 'EXTERNAL TABLE', 'ICEBERG TABLE', 'SECURE VIEW')
         AND lt.fqn IS NULL, FALSE, TRUE) AS target_live
FROM links
-- live or dropped by joining the live list: an IN subquery inside IFF fails on Snowflake (error 2031)
LEFT JOIN sf_live_objects ls ON ls.fqn = source_fqn
LEFT JOIN sf_live_objects lt ON lt.fqn = target_fqn
QUALIFY ROW_NUMBER() OVER (PARTITION BY source_fqn, target_fqn ORDER BY DECODE(how, 'columns', 0, 'objects', 1, 2)) = 1
ORDER BY source_fqn, target_fqn
