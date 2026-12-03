-- query_id: sf_lin_declared_links
-- title: Every declared lineage link: which object is built on which
-- domain: governance_access   tier: deep
-- entity: lineage links = source_fqn, target_fqn
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.OBJECT_DEPENDENCIES, SNOWFLAKE.ACCOUNT_USAGE.TABLES, SNOWFLAKE.ACCOUNT_USAGE.VIEWS
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database (OBJECT_VIEWER)
-- params: :row_cap (default 1000000) rows: the export keeps at most this many rows per window
-- empty_if: role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one object (target_fqn) built on another (source_fqn), as Snowflake records it. The
--   Lineage explorer walks these links with sf_lin_copied_links to show everything upstream and downstream
--   of one table. source_live and target_live are FALSE for a table or view since dropped: OBJECT_DEPENDENCIES
--   keeps such rows, so the picture hides them unless asked.
-- healthy: n/a - inventory
-- investigate_if: n/a - inventory
-- actions: n/a - inventory, nothing to act on
-- next: sf_lin_copied_links
-- caveats: covers views, materialized views, dynamic tables and functions, not a table loaded by a task or
--   a tool; sf_lin_copied_links has those. Shows only objects the role can see and lags up to 3 hours. On a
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
deps AS (
  SELECT DISTINCT UPPER(referenced_database || '.' || referenced_schema || '.' || referenced_object_name) AS source_fqn,
         referenced_object_domain AS source_kind,
         UPPER(referencing_database || '.' || referencing_schema || '.' || referencing_object_name) AS target_fqn,
         referencing_object_domain AS target_kind
  FROM SNOWFLAKE.ACCOUNT_USAGE.OBJECT_DEPENDENCIES
  WHERE referenced_object_name IS NOT NULL AND referencing_object_name IS NOT NULL
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, source_fqn, source_kind, target_fqn, target_kind,
       IFF(UPPER(source_kind) IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW', 'DYNAMIC TABLE', 'EXTERNAL TABLE', 'ICEBERG TABLE', 'SECURE VIEW')
         AND ls.fqn IS NULL, FALSE, TRUE) AS source_live,
       IFF(UPPER(target_kind) IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW', 'DYNAMIC TABLE', 'EXTERNAL TABLE', 'ICEBERG TABLE', 'SECURE VIEW')
         AND lt.fqn IS NULL, FALSE, TRUE) AS target_live
FROM deps
-- live or dropped by joining the live list: an IN subquery inside IFF fails on Snowflake (error 2031)
LEFT JOIN sf_live_objects ls ON ls.fqn = source_fqn
LEFT JOIN sf_live_objects lt ON lt.fqn = target_fqn
ORDER BY source_fqn, target_fqn
