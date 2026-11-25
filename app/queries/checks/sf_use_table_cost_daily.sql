-- query_id: sf_use_table_cost_daily
-- title: What each table costs a day, and how fast it is read and written
-- domain: storage   tier: deep
-- money: est_compute_usd_list
-- entity: tables = table_fqn, usage_date
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.TABLE_STORAGE_METRICS,
--   SNOWFLAKE.ACCOUNT_USAGE.TABLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise Edition (ACCESS_HISTORY)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :row_cap (default 1000000) rows: the export keeps at most this many, the costliest first
-- empty_if: edition_too_low, view_missing, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account. A statement that touches several tables has its credits split
--   evenly between them, an estimate.
-- read_this: one row = one table on one UTC day it was read or written. est_read_usd_list and
--   est_write_usd_list are the warehouse compute of the statements that read or wrote it that day, each
--   statement split evenly over the tables it touched, the same rule as sf_storage_table_compute_cost, so the
--   days add up to that check. read_p50_s and read_p90_s are how long those reading statements took from
--   submit to end, write_p50_s and write_p90_s the writing ones; a join's time is the whole statement's.
-- healthy: n/a - inventory: the daily cost and speed of each table, never a finding by itself.
-- investigate_if: n/a - inventory. A day whose cost or p90 stands out against its neighbours is worth opening
--   in sf_use_top_query_shapes.
-- actions: n/a - inventory, nothing to act on
-- next: sf_storage_table_compute_cost, sf_use_table_daily
-- caveats: ACCESS_HISTORY needs Enterprise Edition, lags up to 3 hours and does not record every statement.
--   Credits leave out idle warehouse time and statements under about 100 ms, lag up to 8 hours and are missing
--   on adaptive warehouses; a statement with none adds nothing, and unattributed_queries counts them. Serverless credits are not in them. Days with
--   no use have no row. A statement counts on the day it started.
WITH __INCLUDE_sf_storage_live_tables__,
acc AS (
  SELECT ah.query_id, DATE(ah.query_start_time) AS usage_date, f.value:objectId::NUMBER AS table_id,
         f.value:objectName::STRING AS object_name, FALSE AS is_write
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(input => ah.base_objects_accessed) f
  WHERE ah.query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND ah.query_start_time < __AS_OF_DATE__
    AND UPPER(f.value:objectDomain::STRING) IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE')
  UNION ALL
  SELECT ah.query_id, DATE(ah.query_start_time), f.value:objectId::NUMBER, f.value:objectName::STRING, TRUE
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
       LATERAL FLATTEN(input => ah.objects_modified) f
  WHERE ah.query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND ah.query_start_time < __AS_OF_DATE__
    AND UPPER(f.value:objectDomain::STRING) IN ('TABLE', 'DYNAMIC TABLE', 'ICEBERG TABLE')
),
-- one row per statement and table: a write wins when the statement also read it
qt AS (
  SELECT query_id, table_id, MIN(usage_date) AS usage_date, MAX(object_name) AS object_name, BOOLOR_AGG(is_write) AS is_write
  FROM acc WHERE table_id IS NOT NULL GROUP BY 1, 2
),
qa AS (
  SELECT query_id, SUM(credits_attributed_compute + COALESCE(credits_used_query_acceleration, 0)) AS credits
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_ATTRIBUTION_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
  GROUP BY 1
),
qh AS (
  SELECT query_id, total_elapsed_time / 1000 AS s
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days - 1, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
),
shares AS (
  SELECT qt.*, qa.credits IS NULL AS unattributed, qh.s,
         COALESCE(qa.credits, 0) / COUNT(*) OVER (PARTITION BY qt.query_id) AS credits_share
  FROM qt
  LEFT JOIN qa ON qa.query_id = qt.query_id
  LEFT JOIN qh ON qh.query_id = qt.query_id
),
d AS (
  SELECT table_id, usage_date, MAX(object_name) AS object_name,
         COUNT_IF(NOT is_write) AS read_queries, COUNT_IF(is_write) AS write_queries,
         SUM(IFF(NOT is_write, credits_share, 0)) AS read_credits, SUM(IFF(is_write, credits_share, 0)) AS write_credits,
         COUNT_IF(unattributed) AS unattributed_queries,
         MEDIAN(IFF(is_write, NULL, s)) AS read_p50_s, APPROX_PERCENTILE(IFF(is_write, NULL, s), 0.9) AS read_p90_s,
         MEDIAN(IFF(is_write, s, NULL)) AS write_p50_s, APPROX_PERCENTILE(IFF(is_write, s, NULL), 0.9) AS write_p90_s
  FROM shares GROUP BY 1, 2
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, d.usage_date,
       COALESCE(l.database_name || '.' || l.schema_name || '.' || l.table_name, d.object_name) AS table_fqn, d.table_id,
       d.read_queries, d.write_queries, d.read_credits, d.write_credits,
       d.read_credits * __CREDIT_PRICE__ AS est_read_usd_list,
       d.write_credits * __CREDIT_PRICE__ AS est_write_usd_list,
       (d.read_credits + d.write_credits) * __CREDIT_PRICE__ AS est_compute_usd_list,
       d.unattributed_queries,
       ROUND(d.read_p50_s, 2) AS read_p50_s, ROUND(d.read_p90_s, 2) AS read_p90_s,
       ROUND(d.write_p50_s, 2) AS write_p50_s, ROUND(d.write_p90_s, 2) AS write_p90_s,
       IFF(__CREDIT_PRICE__ IS NULL, 'unpriced', 'priced') AS price_basis,
       'OK' AS status
FROM d
LEFT JOIN sf_storage_live_tables l ON l.table_id = d.table_id
QUALIFY ROW_NUMBER() OVER (ORDER BY d.read_credits + d.write_credits DESC, d.table_id, d.usage_date) <= :row_cap
ORDER BY est_compute_usd_list DESC NULLS LAST
