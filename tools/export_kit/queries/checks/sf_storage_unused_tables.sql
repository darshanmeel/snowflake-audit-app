-- query_id: sf_storage_unused_tables
-- title: Tables nobody has read: what they cost to store and to keep writing
-- domain: storage   tier: standard
-- entity: tables = table_id
-- windowed: no
-- fix_sql: ALTER TABLE {database_name|ident}.{schema_name|ident}.{table_name|ident} RENAME TO {database_name|ident}.{schema_name|ident}.{table_name|ident:_UNUSED};
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.TABLE_STORAGE_METRICS,
--   SNOWFLAKE.ACCOUNT_USAGE.TABLES, SNOWFLAKE.ACCOUNT_USAGE.TABLE_DML_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.TASK_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.GRANTS_TO_SHARES,
--   SNOWFLAKE.ACCOUNT_USAGE.DATABASE_REPLICATION_USAGE_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise Edition (ACCESS_HISTORY)
-- params: :idle_days (default 90) idle days: no read in this many days makes a table unread;
--   :write_days (default 30) days: the writes, rows changed and writing compute are of this many last days;
--   :min_gb (default 1) gb: least an old unread table needs before it is listed (written ones always are);
--   :warn_usd (default 50) usd a month: storage at or above this reads WARN; :crit_usd (default 500) usd a
--   month: storage at or above this reads CRITICAL; :warn_write_usd (default 10) usd: writing compute in
--   write_days at or above this reads WARN; :crit_write_usd (default 200) usd: at or above this, CRITICAL
-- empty_if: edition_too_low, view_missing, role_cannot_see
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account. A statement that writes several tables has its credits split
--   evenly between them, an estimate.
-- read_this: one row = a live table no query read in the last idle_days. It is either older than idle_days
--   and at least min_gb, or written in the last write_days. A statement that also writes the table (MERGE,
--   INSERT ... SELECT from itself) is not a read. still_written = TRUE when it changed inside idle_days.
--   est_storage_usd_month is its active, Time Travel and Fail-safe storage a month; history_usd_month the Time
--   Travel and Fail-safe part alone. writes, rows_changed, main_writer (the task, or the user that wrote it
--   most), main_query_type and write_credits are of the last write_days; est_write_usd_list prices the
--   writing compute, a spend kept apart from the storage. shared_out says when other accounts get the table
--   (share, listing or replication): they read it where ACCESS_HISTORY can't see, so its row reads OK and
--   est_saving_usd_month, what dropping it saves a month, is 0.
-- healthy: status = OK when the table costs less than warn_usd a month to store and less than
--   warn_write_usd to write, or when it is shared out.
-- investigate_if: WARN when storage reaches warn_usd a month or writing reaches warn_write_usd; CRITICAL at
--   crit_usd or crit_write_usd. NOT_ASSESSED when ACCESS_HISTORY has no rows at all (edition or privilege).
-- actions: 1) ask the owner (table_owner) or the owner of main_writer whether anything still needs the table,
--   and check tools that read it through extracts (free); 2) stop the task or load that writes it, then rename
--   or revoke access for a grace period and drop it (config); 3) for data kept for compliance, unload it to
--   cheaper external storage and drop the table (engineering).
-- next: sf_use_table_churn
-- not_assessed_reasons: no_access_history: ACCESS_HISTORY has no rows in the window, so reads cannot be told;
--   unpriced: no storage price, so the row cannot be weighed
-- caveats: ACCESS_HISTORY needs Enterprise Edition, keeps 365 days, lags up to 3 hours and leaves out some
--   writes (Snowpipe loads among them); last_altered covers those. Reads by share consumers and replicas are
--   not in it, which is why shared_out keeps those tables out of the saving; a share's database role is taken
--   to cover its whole database. Clones are left out (their home is sf_use_unused_clones); a source table
--   shares bytes with its clones, so dropping it may free less than shown. Credits leave out idle warehouse
--   time and statements under about 100 ms, lag up to 8 hours and are missing on adaptive warehouses;
--   serverless task and pipe credits are not in them. TABLE_DML_HISTORY lags up to 6 hours and leaves out
--   hybrid tables. Storage is a monthly figure, writing a spend: neither is added to the other.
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
),
acc AS (
  SELECT query_id, COALESCE(root_query_id, query_id) AS root_id, query_start_time, user_name,
         base_objects_accessed, objects_modified
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY
  WHERE query_start_time >= DATEADD(day, -:idle_days, __AS_OF_DATE__) AND query_start_time < __AS_OF_DATE__
),
seen AS (
  SELECT COUNT(*) AS access_rows FROM acc
),
wr AS (
  SELECT a.query_id, a.root_id, a.query_start_time, a.user_name, f.value:objectId::NUMBER AS table_id,
         COUNT(*) OVER (PARTITION BY a.query_id) AS tables_written
  FROM acc a, LATERAL FLATTEN(input => a.objects_modified) f
  -- base tables only; the docs spell the domain in mixed case
  WHERE UPPER(f.value:"objectDomain"::STRING) IN ('TABLE', 'ICEBERG TABLE')
),
rd_all AS (
  SELECT a.query_id, a.query_start_time, f.value:objectId::NUMBER AS table_id
  FROM acc a, LATERAL FLATTEN(input => a.base_objects_accessed) f
),
-- a read by a statement that also writes the table is not a read
reads AS (
  SELECT r.table_id, MAX(r.query_start_time) AS last_read_at
  FROM rd_all r
  LEFT JOIN wr ON wr.query_id = r.query_id AND wr.table_id = r.table_id
  WHERE wr.query_id IS NULL
  GROUP BY 1
),
lw AS (
  SELECT table_id, MAX(query_start_time) AS last_write_at FROM wr GROUP BY 1
),
qh AS (
  SELECT query_id, query_type, warehouse_id, warehouse_name
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:write_days - 1, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
),
qa AS (
  SELECT query_id, SUM(credits_attributed_compute + COALESCE(credits_used_query_acceleration, 0)) AS credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
  WHERE start_time >= DATEADD(day, -:write_days - 1, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
  GROUP BY 1
),
-- a task run's statements share its query id as their root
tk AS (
  SELECT query_id, MAX(database_name || '.' || schema_name || '.' || name) AS task_full_name
  FROM SNOWFLAKE.ACCOUNT_USAGE.TASK_HISTORY
  WHERE scheduled_time >= DATEADD(day, -:write_days - 1, __AS_OF_DATE__) AND scheduled_time < __AS_OF_DATE__
    AND query_id IS NOT NULL
  GROUP BY 1
),
w AS (
  SELECT wr.*, q.query_type, q.warehouse_id, q.warehouse_name, t.task_full_name,
         COALESCE(t.task_full_name, wr.user_name) AS writer,
         COALESCE(a.credits, 0) / wr.tables_written AS credits_share
  FROM wr
  LEFT JOIN qh q ON q.query_id = wr.query_id
  LEFT JOIN qa a ON a.query_id = wr.query_id
  LEFT JOIN tk t ON t.query_id = wr.root_id
  WHERE wr.query_start_time >= DATEADD(day, -:write_days, __AS_OF_DATE__)
),
g AS (
  SELECT table_id, COUNT(DISTINCT query_id) AS writes, COUNT(DISTINCT DATE(query_start_time)) AS write_days,
         MODE(writer) AS main_writer,
         -- tasks run as SYSTEM: a SYSTEM write with no task matched is still a task's
         MAX(IFF(task_full_name IS NOT NULL OR user_name = 'SYSTEM', 1, 0)) = 1 AS written_by_task,
         COUNT(DISTINCT writer) AS writers, MODE(query_type) AS main_query_type,
         MODE(warehouse_name) AS warehouse_name, MODE(warehouse_id) AS warehouse_id,
         SUM(credits_share) AS write_credits
  FROM w
  GROUP BY table_id
),
d AS (
  SELECT table_id, SUM(COALESCE(rows_added, 0) + COALESCE(rows_removed, 0) + COALESCE(rows_updated, 0)) AS rows_changed
  FROM SNOWFLAKE.ACCOUNT_USAGE.TABLE_DML_HISTORY
  WHERE start_time >= DATEADD(day, -:write_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
  GROUP BY table_id
),
sh AS (
  SELECT lt.table_id, LISTAGG(DISTINCT so.how, ', ') AS shared_out
  FROM sf_storage_live_tables lt
  JOIN sf_shared_out so
    ON so.database_name = UPPER(lt.database_name)
   AND (so.schema_name IS NULL OR so.schema_name = UPPER(lt.schema_name))
   AND (so.object_name IS NULL OR so.object_name = UPPER(lt.table_name))
  GROUP BY 1
),
t AS (
  SELECT lt.*, sh.shared_out,
         lt.total_bytes / POWER(1024, 3) AS total_gb,
         (lt.active_bytes + lt.time_travel_bytes + lt.failsafe_bytes) / POWER(1024, 4)
           * __STORAGE_PRICE_TB_MONTH__ AS usd,
         (lt.time_travel_bytes + lt.failsafe_bytes) / POWER(1024, 4) * __STORAGE_PRICE_TB_MONTH__ AS history_usd,
         lt.last_altered >= DATEADD(day, -:idle_days, __AS_OF_DATE__) AS still_written,
         DATEDIFF(day, lt.created, __AS_OF_DATE__) AS age_days,
         lw.last_write_at, COALESCE(g.writes, 0) AS writes, COALESCE(g.write_days, 0) AS write_days,
         g.main_writer, g.written_by_task, g.writers, g.main_query_type, g.warehouse_name, g.warehouse_id,
         g.write_credits, g.write_credits * __CREDIT_PRICE__ AS write_usd, d.rows_changed
  FROM sf_storage_live_tables lt
  LEFT JOIN reads r ON r.table_id = lt.table_id
  LEFT JOIN lw ON lw.table_id = lt.table_id
  LEFT JOIN g ON g.table_id = lt.table_id
  LEFT JOIN d ON d.table_id = lt.table_id
  LEFT JOIN sh ON sh.table_id = lt.table_id
  WHERE r.table_id IS NULL
    AND lt.table_type = 'BASE TABLE'
    -- a clone is judged in sf_use_unused_clones, so its saving is not counted twice
    AND (lt.clone_group_id IS NULL OR lt.clone_group_id = lt.table_id)
    AND ((lt.total_bytes >= :min_gb * POWER(1024, 3)
          AND COALESCE(lt.created, '1970-01-01'::TIMESTAMP_LTZ) < DATEADD(day, -:idle_days, __AS_OF_DATE__))
         OR g.writes > 0 OR d.rows_changed > 0)
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id,
       table_fqn, table_id, database_name, schema_name, table_name, table_owner, is_transient, retention_time,
       row_count, created, age_days, last_altered, still_written, :idle_days AS idle_days, :write_days AS write_days_of,
       CAST(NULL AS TIMESTAMP_LTZ) AS last_read_at, last_write_at,
       -- NULL when neither source can say (no ACCESS_HISTORY write and no TABLES row), never a false FALSE
       CASE WHEN last_write_at IS NOT NULL OR still_written THEN TRUE
            WHEN still_written IS NULL THEN NULL ELSE FALSE END AS written_in_window,
       writes, write_days, rows_changed, main_writer, written_by_task, writers, main_query_type,
       warehouse_name, warehouse_id, write_credits, write_usd AS est_write_usd_list,
       active_bytes, time_travel_bytes, failsafe_bytes, total_gb,
       usd AS est_storage_usd_month, history_usd AS history_usd_month, shared_out,
       IFF(shared_out IS NULL, usd, 0) AS est_saving_usd_month,
       IFF(__STORAGE_PRICE_TB_MONTH__ IS NULL, 'unpriced', 'priced') AS price_basis,
       CASE WHEN shared_out IS NOT NULL THEN NULL
            ELSE ROUND(total_gb, 1) || ' GB not read in ' || :idle_days || ' days'
                 || IFF(writes > 0, ', written ' || writes || ' times in ' || :write_days || ' days',
                        IFF(still_written, ' but still loaded', '')) END AS waste_reason,
       CASE WHEN s.access_rows = 0 THEN 'no_access_history'
            WHEN __STORAGE_PRICE_TB_MONTH__ IS NULL THEN 'unpriced' END AS not_assessed_reason,
       CASE
         WHEN s.access_rows = 0 OR __STORAGE_PRICE_TB_MONTH__ IS NULL THEN 'NOT_ASSESSED'
         WHEN shared_out IS NOT NULL THEN 'OK'
         WHEN usd >= :crit_usd OR write_usd >= :crit_write_usd THEN 'CRITICAL'
         WHEN usd >= :warn_usd OR write_usd >= :warn_write_usd THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM t CROSS JOIN seen s
ORDER BY IFF(status IN ('WARN', 'CRITICAL'), 0, 1), est_storage_usd_month DESC NULLS LAST, est_write_usd_list DESC NULLS LAST
