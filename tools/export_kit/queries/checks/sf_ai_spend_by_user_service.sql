-- query_id: sf_ai_spend_by_user_service
-- title: AI spend per user across every AI service: functions, agents, Snowflake Intelligence, Cortex Code, AI Gateway
-- domain: serving_ai   tier: standard
-- entity: users = user_name
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.USER_AI_USAGE_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :min_spend_usd (default 25) spend usd: least a row needs before it can flag;
--   :warn_increase_pct (default 50) increase pct: at or above this the row reads WARN;
--   :crit_spend_usd (default 1000) spend usd: at or above this the row reads CRITICAL
-- empty_if: view_missing, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account. Columns from the docs page of the view; the live catalog
--   this repo was built on predates it.
-- read_this: one row = one user x AI service in the window. service_type is as Snowflake bills it:
--   AI_FUNCTIONS, CORTEX_AGENTS, SNOWFLAKE_COWORK for Snowflake Intelligence, SNOWFLAKE_COCO* for Cortex
--   Code, AI_INFERENCE and CORTEX_TOOLS for the AI Gateway. objects counts the agents, functions or gateways it
--   used and top_object names the one it spent most on. credits and est_spend_usd are the window,
--   previous_credits the window before. user_name '(no user)' is usage Snowflake could not tie to a user,
--   including tasks and dynamic tables that do not run as a user.
-- healthy: status = OK when the row spends under min_spend_usd, or its spend did not grow much.
-- investigate_if: WARN when a row spending >= min_spend_usd is new or grew >= warn_increase_pct;
--   CRITICAL when it spends >= crit_spend_usd and grew at all.
-- actions: 1) ask the user what the agent, Intelligence or Cortex Code work is for (free); 2) move to a
--   smaller model, limit who has the CORTEX_USER role or the agent (config); 3) set a budget on AI
--   spend (spend)
-- next: sf_ai_functions_spend_by_user
-- not_assessed_reasons: unpriced: no AI credit price is available, so the spend cannot be priced
-- caveats: the view starts on 1 Mar 2026 and lags up to 1 hour; a window before that reads empty, never
--   zero spend. Warehouse credits are not in it. AI_INFERENCE holds AI Gateway use only, so it can be
--   lower than the AI_INFERENCE total in METERING_DAILY_HISTORY. Priced at the AI credit price. Spend
--   per user is never added to the AI functions per-user figure: AI_FUNCTIONS is in both.
WITH u AS (
  SELECT user_id, COALESCE(NULLIF(TRIM(user_name), ''), IFF(user_id = 0, '(no user)', '(user ' || user_id || ')')) AS user_name,
         service_type, entity_type, COALESCE(entity_name, '(unnamed)') AS entity_name, credits,
         usage_hour >= DATEADD(day, -:period_days, __AS_OF_DATE__) AS is_current
  FROM SNOWFLAKE.ACCOUNT_USAGE.USER_AI_USAGE_HISTORY
  WHERE usage_hour >= DATEADD(day, -2 * :period_days, __AS_OF_DATE__) AND usage_hour < __AS_OF_DATE__
),
obj AS (
  SELECT user_id, service_type, entity_name, SUM(credits) AS credits,
         ROW_NUMBER() OVER (PARTITION BY user_id, service_type ORDER BY SUM(credits) DESC, entity_name) AS rn
  FROM u WHERE is_current
  GROUP BY 1, 2, 3
),
g AS (
  SELECT user_id, MAX(user_name) AS user_name, service_type, MAX(entity_type) AS entity_type,
         SUM(IFF(is_current, credits, 0)) AS credits, SUM(IFF(is_current, 0, credits)) AS previous_credits,
         COUNT(DISTINCT IFF(is_current, entity_name, NULL)) AS objects
  FROM u
  GROUP BY 1, 3
),
s AS (
  SELECT g.*, o.entity_name AS top_object, o.credits AS top_object_credits,
         g.credits * __AI_CREDIT_PRICE__ AS usd,
         100 * (g.credits - g.previous_credits) / NULLIF(g.previous_credits, 0) AS change_pct
  FROM g LEFT JOIN obj o ON o.user_id = g.user_id AND o.service_type = g.service_type AND o.rn = 1
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, user_name, user_id, service_type, entity_type,
       objects, top_object, top_object_credits, credits, previous_credits, change_pct,
       usd AS est_spend_usd, previous_credits * __AI_CREDIT_PRICE__ AS est_previous_usd,
       IFF(__AI_CREDIT_PRICE__ IS NULL, 'unpriced', 'priced') AS price_basis,
       CASE WHEN __AI_CREDIT_PRICE__ IS NULL THEN 'unpriced' END AS not_assessed_reason,
       CASE
         WHEN __AI_CREDIT_PRICE__ IS NULL THEN 'NOT_ASSESSED'
         WHEN usd >= :crit_spend_usd AND credits > previous_credits THEN 'CRITICAL'
         WHEN usd >= :min_spend_usd AND (previous_credits = 0 OR change_pct >= :warn_increase_pct) THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM s
WHERE credits > 0 OR previous_credits > 0
ORDER BY est_spend_usd DESC NULLS LAST, user_name, service_type
