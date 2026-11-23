-- query_id: sf_use_related_tables
-- title: Tables read together in the same query, and how often
-- domain: governance_access   tier: deep
-- entity: tables = table_fqn
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise Edition (ACCESS_HISTORY)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :max_tables_per_query (default 12) tables: a query reading more tables than this adds no pairs, so
--   one wide report query does not make every table look related; :top_n (default 50) related tables kept per
--   table, most shared queries first; :row_cap (default 1000000) rows: the export keeps at most this many rows
--   per window
-- empty_if: edition_too_low, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one table and one other table that queries read together in the window (a join, a
--   UNION, a subquery or a view over both). shared_queries counts the queries that read both, users the users
--   who ran them, last_at the newest; share_of_reads is shared_queries over all queries that read table_fqn.
--   Each pair is listed from both sides, so the profile of either table shows it. Reads through a view count
--   as reads of the tables under it.
-- healthy: n/a - inventory: which tables are used together, never a finding by itself.
-- investigate_if: n/a - inventory. Tables always read together are candidates for one clustering plan, or a
--   join that could be precomputed when the pair is read often.
-- actions: n/a - inventory, nothing to act on
-- next: sf_use_table_columns
-- not_assessed_reasons: no_access_history: ACCESS_HISTORY has no rows in the window, so reads cannot be paired
-- caveats: ACCESS_HISTORY records which tables a query read, not how they were joined: two tables read in
--   one query may sit in a UNION, not a JOIN. The join columns per table are in sf_use_table_columns.
--   ACCESS_HISTORY needs Enterprise Edition and lags up to 3 hours.
WITH ah AS (
  SELECT query_id, query_start_time, user_name, base_objects_accessed
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY
  WHERE query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND query_start_time < __AS_OF_DATE__
),
r AS (
  SELECT DISTINCT a.query_id, a.query_start_time, a.user_name, UPPER(f.value:"objectName"::STRING) AS table_fqn
  FROM ah a, LATERAL FLATTEN(input => a.base_objects_accessed) f
  WHERE UPPER(f.value:"objectDomain"::STRING) IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE', 'EXTERNAL TABLE', 'MATERIALIZED VIEW')
    AND f.value:"objectName" IS NOT NULL
),
n AS (
  SELECT query_id, COUNT(*) AS tables FROM r GROUP BY query_id
),
reads AS (
  SELECT table_fqn, COUNT(DISTINCT query_id) AS read_queries FROM r GROUP BY table_fqn
),
pairs AS (
  SELECT a.table_fqn, b.table_fqn AS related_fqn, COUNT(DISTINCT a.query_id) AS shared_queries,
         COUNT(DISTINCT a.user_name) AS users, MAX(a.query_start_time) AS last_at
  FROM r a
  JOIN r b ON b.query_id = a.query_id AND b.table_fqn <> a.table_fqn
  JOIN n ON n.query_id = a.query_id AND n.tables <= :max_tables_per_query
  GROUP BY 1, 2
  QUALIFY ROW_NUMBER() OVER (PARTITION BY a.table_fqn ORDER BY COUNT(DISTINCT a.query_id) DESC, related_fqn) <= :top_n
),
seen AS (
  SELECT COUNT(*) AS n FROM ah
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, p.table_fqn,
       SPLIT_PART(p.table_fqn, '.', 1) AS database_name, SPLIT_PART(p.table_fqn, '.', 2) AS schema_name,
       SPLIT_PART(p.table_fqn, '.', 3) AS table_name, p.related_fqn, p.shared_queries, p.users, p.last_at,
       ROUND(p.shared_queries / NULLIF(rd.read_queries, 0), 3) AS share_of_reads,
       IFF(s.n = 0, 'no_access_history', NULL) AS not_assessed_reason,
       IFF(s.n = 0, 'NOT_ASSESSED', 'OK') AS status
FROM seen s
LEFT JOIN pairs p ON TRUE
LEFT JOIN reads rd ON rd.table_fqn = p.table_fqn
ORDER BY p.shared_queries DESC NULLS LAST, p.table_fqn, p.related_fqn
