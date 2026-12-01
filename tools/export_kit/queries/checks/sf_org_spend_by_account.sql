-- query_id: sf_org_spend_by_account
-- title: Organization spend by account vs the previous period
-- domain: cost   tier: standard
-- money: amount
-- entity: accounts = account_locator
-- windowed: yes
-- reads: SNOWFLAKE.ORGANIZATION_USAGE.USAGE_IN_CURRENCY_DAILY, SNOWFLAKE.ORGANIZATION_USAGE.ACCOUNTS
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; ORGANIZATION_BILLING_VIEWER in the
--   organization account
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :settle_days (default 3) settle days: value this check uses; :min_amount (default 100)
--   amount: least a row needs before it can flag; :warn_growth_pct (default 25) growth pct: at or above
--   this the row reads WARN; :crit_growth_pct (default 100) growth pct: at or above this the row reads
--   CRITICAL; :warn_share_pct (default 50) share pct: at or above this the row reads WARN
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one account (row_level 'account') or one account x service (row_level 'service').
--   Service rows are is_total_row = TRUE, never added to the account rows; they split by service, rating
--   and billing type: usage_type, service_type, usage_qty (credits, or TB for storage and
--   transfer), usage_unit, effective_rate = amount / usage_qty, adjustment_amount and share_of_account_pct.
--   On the account rows: amount is what
--   Snowflake billed that account in the window, in the contract currency (USAGE_IN_CURRENCY_DAILY, all
--   usage types, adjustments included); prev_amount is the same-length period before it;
--   share_of_org_pct is the account's share of the organization total. credits = consumption usage of
--   compute-rated types only (not storage or transfer TB, rebates or support); credit_amount is what
--   those credits cost and amount_per_credit = credit_amount / credits.
-- healthy: status = OK when the account's spend is flat or small.
-- investigate_if: WARN when spend grew >= warn_growth_pct, is new, or one account holds >=
--   warn_share_pct of the org (only for accounts above min_amount); CRITICAL when it grew >=
--   crit_growth_pct.
-- actions: 1) open the service rows (row_level service) of the account that grew and find the service
--   behind it (free); 2) put resource monitors and budgets on the growing account (config); 3) move or
--   retire workloads in accounts whose spend has no owner (spend).
-- next: none
-- caveats: needs ORGADMIN or a role granted the ORGANIZATION_USAGE billing viewer database roles (run
--   it from the organization account); without access this check fails. The org views lag up to 72
--   hours, so the last settle_days are left out of both periods. Amounts are in the invoice currency,
--   not list USD; with several currencies share_of_org_pct is per currency.
WITH u AS (
  SELECT account_locator, account_name, region, currency, usage_type, usage_date,
         usage_in_currency, usage,
         -- rating type says what the quantity is; the legacy usage_type text is only a fallback
         COALESCE(LOWER(rating_type) = 'compute',
                  NOT (usage_type ILIKE '%storage%' OR usage_type ILIKE '%transfer%'))
           AND LOWER(COALESCE(billing_type, 'consumption')) = 'consumption' AS is_credit
  FROM SNOWFLAKE.ORGANIZATION_USAGE.USAGE_IN_CURRENCY_DAILY
  WHERE usage_date >= DATEADD(day, -(2 * :period_days + :settle_days), __AS_OF_DATE__)
    AND usage_date < DATEADD(day, -:settle_days, __AS_OF_DATE__)
),
agg AS (
  SELECT account_locator, MAX(account_name) AS account_name, MAX(region) AS region, currency,
         SUM(IFF(usage_date >= DATEADD(day, -(:period_days + :settle_days), __AS_OF_DATE__), usage_in_currency, 0)) AS amount,
         SUM(IFF(usage_date < DATEADD(day, -(:period_days + :settle_days), __AS_OF_DATE__), usage_in_currency, 0)) AS prev_amount,
         -- only credit-rated consumption feeds the $/credit rate (storage, transfer, rebates, support do not)
         SUM(IFF(usage_date >= DATEADD(day, -(:period_days + :settle_days), __AS_OF_DATE__) AND is_credit,
                 usage, 0)) AS credits,
         SUM(IFF(usage_date >= DATEADD(day, -(:period_days + :settle_days), __AS_OF_DATE__) AND is_credit,
                 usage_in_currency, 0)) AS credit_amount,
         MAX(usage_date) AS last_usage_date
  FROM u
  GROUP BY account_locator, currency
),
acct AS (
  SELECT account_locator, MAX(edition) AS edition, MAX(created_on) AS created_on
  FROM SNOWFLAKE.ORGANIZATION_USAGE.ACCOUNTS
  GROUP BY account_locator
),
s AS (
  SELECT agg.*, acct.edition, acct.created_on,
         amount - prev_amount AS change_amount,
         100 * (amount - prev_amount) / NULLIF(prev_amount, 0) AS change_pct,
         100 * amount / NULLIF(SUM(amount) OVER (PARTITION BY currency), 0) AS share_of_org_pct,
         COUNT(*) OVER () AS accounts_in_org
  FROM agg LEFT JOIN acct ON acct.account_locator = agg.account_locator
),
-- the same view by service, rating and billing type: one row per account and service
sagg AS (
  -- by SERVICE_TYPE, RATING_TYPE and BILLING_TYPE: USAGE_TYPE is legacy and spans several of them
  SELECT account_locator, MAX(account_name) AS account_name, MAX(usage_type) AS usage_type,
         service_type, LOWER(rating_type) AS rating_type, LOWER(billing_type) AS billing_type, currency,
         SUM(IFF(usage_date >= DATEADD(day, -(:period_days + :settle_days), __AS_OF_DATE__), usage_in_currency, 0)) AS amount,
         SUM(IFF(usage_date < DATEADD(day, -(:period_days + :settle_days), __AS_OF_DATE__), usage_in_currency, 0)) AS prev_amount,
         SUM(IFF(usage_date >= DATEADD(day, -(:period_days + :settle_days), __AS_OF_DATE__), usage, 0)) AS usage_qty,
         SUM(IFF(usage_date >= DATEADD(day, -(:period_days + :settle_days), __AS_OF_DATE__) AND is_adjustment, usage_in_currency, 0)) AS adjustment_amount
  FROM SNOWFLAKE.ORGANIZATION_USAGE.USAGE_IN_CURRENCY_DAILY
  WHERE usage_date >= DATEADD(day, -(2 * :period_days + :settle_days), __AS_OF_DATE__)
    AND usage_date < DATEADD(day, -:settle_days, __AS_OF_DATE__)
  GROUP BY account_locator, service_type, LOWER(rating_type), LOWER(billing_type), currency
),
ss AS (
  SELECT sagg.*,
         -- rating_type says what is billed per TB; usage_type is legacy and also names credit-rated services
         COALESCE(LOWER(rating_type) IN ('storage', 'data_transfer'),
                  usage_type ILIKE '%storage%' OR usage_type ILIKE '%transfer%') AS per_tb,
         amount / NULLIF(usage_qty, 0) AS effective_rate,
         100 * (amount - prev_amount) / NULLIF(prev_amount, 0) AS change_pct,
         100 * amount / NULLIF(SUM(amount) OVER (PARTITION BY account_locator, currency), 0) AS share_of_account_pct
  FROM sagg
)
SELECT :period_days AS window_days, 'account' AS row_level, FALSE AS is_total_row, account_locator AS account_id, account_name, account_locator,
       region, edition, created_on, currency, amount, prev_amount, change_amount, change_pct,
       share_of_org_pct, credits, credit_amount,
       credit_amount / NULLIF(credits, 0) AS amount_per_credit, last_usage_date,
       accounts_in_org,
       CAST(NULL AS VARCHAR) AS usage_type, CAST(NULL AS VARCHAR) AS service_type, CAST(NULL AS VARCHAR) AS rating_type,
       CAST(NULL AS VARCHAR) AS billing_type, CAST(NULL AS DOUBLE) AS usage_qty, CAST(NULL AS VARCHAR) AS usage_unit,
       CAST(NULL AS DOUBLE) AS effective_rate, CAST(NULL AS DOUBLE) AS adjustment_amount, CAST(NULL AS DOUBLE) AS share_of_account_pct,
       CASE WHEN amount = 0 AND prev_amount = 0 THEN 'no_billed_usage' END AS not_assessed_reason,
       CASE
         WHEN amount = 0 AND prev_amount = 0 THEN 'NOT_ASSESSED'
         WHEN amount < :min_amount THEN 'OK'
         WHEN change_pct >= :crit_growth_pct THEN 'CRITICAL'
         WHEN prev_amount = 0 OR change_pct >= :warn_growth_pct THEN 'WARN'
         WHEN share_of_org_pct >= :warn_share_pct AND accounts_in_org > 1 THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM s
UNION ALL
SELECT :period_days, 'service', TRUE, account_locator, account_name, account_locator,
       CAST(NULL AS VARCHAR), CAST(NULL AS VARCHAR), CAST(NULL AS TIMESTAMP_LTZ), currency, amount, prev_amount,
       amount - prev_amount, change_pct, CAST(NULL AS DOUBLE), CAST(NULL AS DOUBLE), CAST(NULL AS DOUBLE),
       CAST(NULL AS DOUBLE), CAST(NULL AS DATE), CAST(NULL AS INTEGER),
       usage_type, service_type, rating_type, billing_type, usage_qty, IFF(per_tb, 'TB', 'credits'),
       effective_rate, adjustment_amount, share_of_account_pct,
       CASE WHEN amount = 0 AND prev_amount = 0 THEN 'no_billed_usage' END AS not_assessed_reason,
       CASE
         WHEN amount = 0 AND prev_amount = 0 THEN 'NOT_ASSESSED'
         WHEN amount < :min_amount THEN 'OK'
         WHEN change_pct >= :crit_growth_pct THEN 'CRITICAL'
         WHEN prev_amount = 0 OR change_pct >= :warn_growth_pct THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM ss
ORDER BY row_level, amount DESC
