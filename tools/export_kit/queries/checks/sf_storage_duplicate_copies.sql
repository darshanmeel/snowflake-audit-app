-- query_id: sf_storage_duplicate_copies
-- title: Data stored twice: full copies of a table that a zero-copy clone could replace
-- domain: storage   tier: standard
-- entity: tables = table_id
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.TABLE_STORAGE_METRICS, SNOWFLAKE.ACCOUNT_USAGE.TABLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :min_gb (default 1) gb: least a copy needs before it is listed; :size_pct (default 10) pct: two
--   tables whose active bytes differ by more than this are not copies; :warn_usd (default 25) usd a month:
--   a copy whose storage costs this much reads WARN; :crit_usd (default 250) usd a month: CRITICAL
-- empty_if: no_activity, role_cannot_see
-- not_assessed_reasons: unpriced: no storage price, so the copy cannot be priced
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account. A copy is told by its name, row count and size, an estimate.
-- read_this: one row = one live table that looks like a full copy of an older one. A copy has the same name
--   and row count, active bytes within size_pct, sits in another schema or database, and is not a clone of
--   it (a clone shares its bytes and is not stored twice). copy_of names the oldest of the group, the one kept;
--   copies counts the others. est_storage_usd_month is the copy's own active storage a month, and
--   est_saving_usd_month what cloning it from copy_of would save while the two stay the same.
-- healthy: status = OK when the copy costs under warn_usd a month.
-- investigate_if: WARN at warn_usd a month or more; CRITICAL at crit_usd.
-- actions: 1) ask the owner why the copy is kept, e.g. a test or dev copy of production (free); 2) make it
--   with CREATE TABLE ... CLONE instead of CREATE TABLE AS SELECT or INSERT, so unchanged data is stored
--   once (config); 3) drop a copy nobody needs (free)
-- next: sf_storage_unused_tables
-- caveats: name, row count and size are a match, not proof: two tables can hold different rows of the same
--   count, and a copy that changed since is not listed. A clone's saving shrinks as either table changes,
--   since changed micro-partitions are stored again. Time Travel and Fail-safe of the copy are left out of
--   the saving. Storage is point in time; the role sees only the tables it can see.
WITH -- Live tables with their current storage split: TABLE_STORAGE_METRICS holds the bytes, TABLES the
-- settings. The YES/NO text flags are turned into booleans so every storage check reads them alike.
sf_storage_live_tables AS (
  SELECT m.id AS table_id, m.table_catalog AS database_name, m.table_catalog_id AS database_id,
         m.table_schema AS schema_name, m.table_schema_id AS schema_id, m.table_name,
         m.table_catalog || '.' || m.table_schema || '.' || m.table_name AS table_fqn,
         m.clone_group_id,
         COALESCE(m.active_bytes, 0) AS active_bytes,
         COALESCE(m.time_travel_bytes, 0) AS time_travel_bytes,
         COALESCE(m.failsafe_bytes, 0) AS failsafe_bytes,
         COALESCE(m.retained_for_clone_bytes, 0) AS retained_for_clone_bytes,
         COALESCE(m.active_bytes, 0) + COALESCE(m.time_travel_bytes, 0) + COALESCE(m.failsafe_bytes, 0)
           + COALESCE(m.retained_for_clone_bytes, 0) AS total_bytes,
         -- no TABLES row would make this NULL and drop the table from NOT is_transient filters
         COALESCE(m.is_transient = 'YES' OR t.is_transient = 'YES', m.is_transient = 'YES', FALSE) AS is_transient,
         COALESCE(t.table_type, 'BASE TABLE') AS table_type,
         t.retention_time, t.clustering_key,
         COALESCE(t.auto_clustering_on = 'YES', FALSE) AS auto_clustering_on,
         COALESCE(t.is_iceberg = 'YES', FALSE) AS is_iceberg,
         COALESCE(t.is_dynamic = 'YES', FALSE) AS is_dynamic,
         COALESCE(t.is_hybrid = 'YES', FALSE) AS is_hybrid,
         t.row_count, t.bytes AS table_bytes, t.table_owner, t.created, t.last_altered
  FROM SNOWFLAKE.ACCOUNT_USAGE.TABLE_STORAGE_METRICS m
  LEFT JOIN SNOWFLAKE.ACCOUNT_USAGE.TABLES t ON t.table_id = m.id AND t.deleted IS NULL
  -- Fail-safe rows have NULL names (and can carry deleted = FALSE): they are not live tables.
  WHERE NOT COALESCE(m.deleted, FALSE) AND m.table_dropped IS NULL
    AND m.schema_dropped IS NULL AND m.catalog_dropped IS NULL
    AND m.table_name IS NOT NULL AND m.table_entered_failsafe IS NULL
),
t AS (
  SELECT table_id, table_fqn, database_name, schema_name, table_name, table_owner, created, row_count,
         active_bytes, COALESCE(clone_group_id, table_id) AS clone_group
  FROM sf_storage_live_tables
  WHERE table_type = 'BASE TABLE' AND row_count > 0 AND active_bytes >= :min_gb * POWER(1024, 3)
),
pairs AS (
  -- every older table with the same name and rows and about the same size, in another schema, not a clone of it
  SELECT c.table_id, o.table_fqn AS orig_fqn, o.created AS orig_created
  FROM t c
  JOIN t o
    ON UPPER(o.table_name) = UPPER(c.table_name) AND o.row_count = c.row_count
   AND (o.database_name <> c.database_name OR o.schema_name <> c.schema_name)
   AND o.clone_group <> c.clone_group
   AND ABS(o.active_bytes - c.active_bytes) <= :size_pct / 100.0 * GREATEST(o.active_bytes, c.active_bytes)
   AND (o.created < c.created OR (o.created = c.created AND o.table_id < c.table_id))
),
g AS (
  SELECT table_id, MIN_BY(orig_fqn, orig_created) AS copy_of, COUNT(*) AS older_matches
  FROM pairs
  GROUP BY 1
),
s AS (
  SELECT t.*, g.copy_of, g.older_matches,
         t.active_bytes / POWER(1024, 3) AS active_gb,
         t.active_bytes / POWER(1024, 4) * __STORAGE_PRICE_TB_MONTH__ AS usd
  FROM t JOIN g ON g.table_id = t.table_id
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, table_fqn, table_id, database_name, schema_name, table_name,
       table_owner, created, row_count, active_gb, copy_of, older_matches,
       usd AS est_storage_usd_month, usd AS est_saving_usd_month,
       IFF(__STORAGE_PRICE_TB_MONTH__ IS NULL, 'unpriced', 'priced') AS price_basis,
       ROUND(active_gb, 1) || ' GB, the same rows as ' || copy_of AS waste_reason,
       CASE WHEN __STORAGE_PRICE_TB_MONTH__ IS NULL THEN 'unpriced' END AS not_assessed_reason,
       CASE
         WHEN __STORAGE_PRICE_TB_MONTH__ IS NULL THEN 'NOT_ASSESSED'
         WHEN usd >= :crit_usd THEN 'CRITICAL'
         WHEN usd >= :warn_usd THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM s
ORDER BY est_storage_usd_month DESC NULLS LAST, table_fqn
