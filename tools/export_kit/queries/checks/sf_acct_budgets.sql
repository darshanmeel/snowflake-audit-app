-- query_id: sf_acct_budgets
-- title: Budgets covering serverless and non-warehouse spend
-- domain: cost   tier: standard
-- entity: budgets = database_name, schema_name, budget_name
-- windowed: yes
-- pre: SHOW SNOWFLAKE.CORE.BUDGET INSTANCES IN ACCOUNT
-- reads: SHOW SNOWFLAKE.CORE.BUDGET INSTANCES IN ACCOUNT, SNOWFLAKE.ACCOUNT_USAGE.METERING_DAILY_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.STORAGE_USAGE, SNOWFLAKE.ACCOUNT_USAGE.DATA_TRANSFER_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; the SNOWFLAKE.BUDGET_VIEWER application role
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :warn_usd (default 500) usd: at or above this the row reads WARN; :crit_usd (default 5000)
--   usd: at or above this the row reads CRITICAL
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one ACCOUNT row plus one row per custom budget. Resource monitors only cap warehouses;
--   budgets are Snowflake's only guard that also notifies on serverless spend (tasks, Snowpipe,
--   clustering, Cortex, replication, ...). serverless_credits is the account's non-warehouse credits billed
--   in the window (METERING_DAILY_HISTORY, service types other than WAREHOUSE_METERING*), each priced at
--   its service's rate as on the Cost pages (AI credits at the AI price). custom_budgets counts
--   budget instances besides the account root budget.
-- healthy: status = OK when at least one custom budget exists, or serverless spend is under warn_usd.
-- investigate_if: WARN when there is no custom budget and serverless spend >= warn_usd; CRITICAL when
--   there is none and it is >= crit_usd.
-- actions: 1) activate the account budget and set a monthly limit and email notification (config); 2)
--   create custom budgets per team or product holding their databases, warehouses and serverless
--   objects (config); 3) review each budget's limit against the month-end forecast (free).
-- next: none
-- caveats: SHOW ... BUDGET INSTANCES needs a role granted the budget viewer application roles or
--   ACCOUNTADMIN; if it fails the check fails and is reported by the exporter. Whether the account root
--   budget is activated and each budget's spending limit are only readable with CALL, which this
--   read-only audit does not run, so budget_limit is not shown.
WITH -- Shared by every Snowflake money check, so their totals always agree.
-- One row per day x service type (credits billed, after the cloud-services adjustment) plus one
-- row per day of storage (TB-days). period: current | previous | older, relative to the window.
cost_lines AS (
  SELECT usage_date, sku_name, billing_origin_product, usage_type, usage_unit, qty, rate,
         qty * rate AS usd,
         CASE WHEN usage_date >= DATEADD(day, -:period_days, __AS_OF_DATE__) THEN 'current'
              WHEN usage_date >= DATEADD(day, -2 * :period_days, __AS_OF_DATE__) THEN 'previous'
              ELSE 'older' END AS period
  FROM (
    -- Live accounts bill AI as AI_INFERENCE, the docs say AI_SERVICES: the larger per day, as the AI checks
    -- do, so a day under both is not counted twice.
    SELECT usage_date, MAX_BY(service_type, credits) AS sku_name, MAX_BY(service_type, credits) AS billing_origin_product,
           'COMPUTE_TIME' AS usage_type, 'CREDITS' AS usage_unit,
           MAX(credits) AS qty,
           -- AI credits (Cortex, Copilot) have their own price
           IFF(REGEXP_LIKE(MAX(service_type), '(^|.*_)(AI|CORTEX|COCO|COWORK)(_.*|$)'),
               __AI_CREDIT_PRICE__, __CREDIT_PRICE__) AS rate
    FROM (SELECT usage_date, service_type, SUM(credits_billed) AS credits
          FROM SNOWFLAKE.ACCOUNT_USAGE.METERING_DAILY_HISTORY
          WHERE usage_date >= DATEADD(day, -400, __AS_OF_DATE__) AND usage_date < __AS_OF_DATE__
          GROUP BY usage_date, service_type)
    GROUP BY usage_date, IFF(service_type IN ('AI_SERVICES', 'AI_INFERENCE'), 'AI_SERVICES', service_type)
    UNION ALL
    SELECT usage_date, 'STORAGE', 'STORAGE', 'STORAGE_SPACE', 'TB_DAYS',
           (COALESCE(storage_bytes, 0) + COALESCE(stage_bytes, 0) + COALESCE(failsafe_bytes, 0)
            + COALESCE(hybrid_table_storage_bytes, 0)) / POWER(1024, 4),
           __STORAGE_PRICE_TB_MONTH__ / 30.4
    FROM SNOWFLAKE.ACCOUNT_USAGE.STORAGE_USAGE
    WHERE usage_date >= DATEADD(day, -400, __AS_OF_DATE__) AND usage_date < __AS_OF_DATE__
    UNION ALL
    -- Archive tiers have their own rate that the app does not know: NULL rate = unpriced, never $0.
    SELECT usage_date, 'STORAGE_ARCHIVE', 'STORAGE_ARCHIVE', 'STORAGE_SPACE', 'TB_DAYS',
           (COALESCE(archive_storage_cool_bytes, 0) + COALESCE(archive_storage_cold_bytes, 0)) / POWER(1024, 4),
           CAST(NULL AS DOUBLE)
    FROM SNOWFLAKE.ACCOUNT_USAGE.STORAGE_USAGE
    WHERE usage_date >= DATEADD(day, -400, __AS_OF_DATE__) AND usage_date < __AS_OF_DATE__
      AND COALESCE(archive_storage_cool_bytes, 0) + COALESCE(archive_storage_cold_bytes, 0) > 0
    UNION ALL
    -- Estimated like sf_cost_data_transfer_egress, at its per-TB rates (config/thresholds.yml). The view lists only transfer out of
    -- the region (same-region transfer is free and has no row): another region of the same cloud, or another cloud.
    SELECT CAST(start_time AS DATE), 'DATA_TRANSFER', 'DATA_TRANSFER', 'DATA_TRANSFER', 'TB',
           SUM(TRY_TO_DOUBLE(TO_VARCHAR(bytes_transferred))) / POWER(1024, 4),
           IFF(COALESCE(UPPER(target_cloud) = UPPER(source_cloud), FALSE),
               __TRANSFER_SAME_CLOUD_USD_TB__, __TRANSFER_OTHER_CLOUD_USD_TB__)
    FROM SNOWFLAKE.ACCOUNT_USAGE.DATA_TRANSFER_HISTORY
    WHERE start_time >= DATEADD(day, -400, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    GROUP BY CAST(start_time AS DATE), COALESCE(UPPER(target_cloud) = UPPER(source_cloud), FALSE)
  ) x
),
b AS (
  SELECT "name" AS budget_name, "database_name" AS database_name, "schema_name" AS schema_name,
         "owner" AS budget_owner, CAST("created_on" AS TIMESTAMP_LTZ) AS created_on, "comment" AS comment,
         UPPER("name") = 'ACCOUNT_ROOT_BUDGET' AS is_root
  FROM TABLE(RESULT_SCAN(LAST_QUERY_ID()))
),
m AS (
  -- rounded so a different float summation order gives the same row
  SELECT ROUND(SUM(qty), 6) AS total_credits,
         ROUND(SUM(IFF(sku_name NOT LIKE 'WAREHOUSE_METERING%', qty, 0)), 6) AS serverless_credits,
         ROUND(SUM(IFF(sku_name NOT LIKE 'WAREHOUSE_METERING%', usd, 0)), 6) AS serverless_usd,
         -- a service with no price (AI with no AI price) leaves the $ unassessed, never low
         SUM(IFF(sku_name NOT LIKE 'WAREHOUSE_METERING%' AND rate IS NULL, qty, 0)) AS unpriced_credits,
         LISTAGG(DISTINCT IFF(sku_name NOT LIKE 'WAREHOUSE_METERING%', sku_name, NULL), ', ')
           WITHIN GROUP (ORDER BY IFF(sku_name NOT LIKE 'WAREHOUSE_METERING%', sku_name, NULL))
           AS serverless_services
  FROM cost_lines
  WHERE period = 'current' AND usage_unit = 'CREDITS'
),
c AS (
  SELECT COUNT_IF(NOT is_root) AS custom_budgets, COUNT_IF(is_root) > 0 AS root_listed FROM b
),
acct AS (
  SELECT 'ACCOUNT' AS row_type, CAST(NULL AS VARCHAR) AS budget_name, CAST(NULL AS VARCHAR) AS database_name,
         CAST(NULL AS VARCHAR) AS schema_name, CAST(NULL AS VARCHAR) AS budget_owner,
         CAST(NULL AS TIMESTAMP_LTZ) AS created_on, CAST(NULL AS VARCHAR) AS comment,
         c.custom_budgets, c.root_listed, m.total_credits, m.serverless_credits, m.serverless_services,
         IFF(m.unpriced_credits > 0, NULL, COALESCE(m.serverless_usd, 0)) AS usd
  FROM c CROSS JOIN m
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id,
       row_type, budget_name, database_name, schema_name, budget_owner, created_on, comment,
       custom_budgets, root_listed, total_credits, serverless_credits, serverless_services,
       usd AS est_serverless_usd_list,
       IFF(usd IS NULL, 'unpriced', 'priced') AS price_basis,
       IFF(custom_budgets = 0,
           'no custom budget; ' || ROUND(serverless_credits, 1) || ' serverless credits in the window are only capped by the account budget, if activated',
           custom_budgets || ' custom budget(s)') AS reasons,
       CASE WHEN custom_budgets = 0 AND usd IS NULL THEN 'unpriced' END AS not_assessed_reason,
       CASE
         WHEN custom_budgets > 0 THEN 'OK'
         WHEN usd IS NULL THEN 'NOT_ASSESSED'
         WHEN usd >= :crit_usd THEN 'CRITICAL'
         WHEN usd >= :warn_usd THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM acct
UNION ALL
SELECT :period_days, __ACCOUNT_ID__,
       IFF(b.is_root, 'ROOT_BUDGET', 'BUDGET'), b.budget_name, b.database_name, b.schema_name, b.budget_owner,
       b.created_on, b.comment, NULL, NULL, NULL, NULL, NULL, NULL,
       IFF(__CREDIT_PRICE__ IS NULL, 'unpriced', 'priced'),
       IFF(b.is_root, 'account root budget (activation not readable)', 'custom budget'),
       NULL, 'OK'
FROM b
ORDER BY row_type, budget_name
