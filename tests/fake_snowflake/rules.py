"""Snowflake's documented rules that every fake account must obey.

Fake rows written to agree with the app's own reading of a view hide the app's bugs (the storage
price read 30 times too high for that reason). Each rule here is what docs.snowflake.com says, as
SQL over the fake SNOWFLAKE views; a rule returns the rows that break it. Checked by
tests/test_fake_rules.py on the base and demo accounts, and by tools/build_demo_db.py on every
scenario it builds.
"""
from __future__ import annotations

AU = "SNOWFLAKE.ACCOUNT_USAGE"
OU = "SNOWFLAKE.ORGANIZATION_USAGE"

# name -> (what Snowflake documents, docs page, SQL returning the rows that break it)
RULES: dict[str, tuple[str, str, str]] = {
    "metering_daily_billed_ties": (
        "credits_billed = credits_used_compute + credits_used_cloud_services + credits_adjustment_cloud_services",
        "https://docs.snowflake.com/en/sql-reference/account-usage/metering_daily_history",
        f"""SELECT usage_date, service_type FROM {AU}.METERING_DAILY_HISTORY
            WHERE ABS(COALESCE(credits_billed, 0) - (COALESCE(credits_used_compute, 0) + COALESCE(credits_used_cloud_services, 0)
                  + COALESCE(credits_adjustment_cloud_services, 0))) > 1e-6""",
    ),
    "metering_daily_used_ties": (
        "credits_used = credits_used_compute + credits_used_cloud_services",
        "https://docs.snowflake.com/en/sql-reference/account-usage/metering_daily_history",
        f"""SELECT usage_date, service_type FROM {AU}.METERING_DAILY_HISTORY
            WHERE credits_used IS NOT NULL AND ABS(credits_used - (COALESCE(credits_used_compute, 0)
                  + COALESCE(credits_used_cloud_services, 0))) > 1e-6""",
    ),
    "cloud_services_adjustment_is_negative": (
        "the cloud-services adjustment is never positive and never larger than the cloud services used",
        "https://docs.snowflake.com/en/user-guide/cost-understanding-compute#understanding-billing-for-cloud-services-usage",
        f"""SELECT usage_date, service_type FROM {AU}.METERING_DAILY_HISTORY
            WHERE COALESCE(credits_adjustment_cloud_services, 0) > 1e-9
               OR -COALESCE(credits_adjustment_cloud_services, 0) > COALESCE(credits_used_cloud_services, 0) + 1e-6""",
    ),
    "warehouse_metering_ties": (
        "credits_used = credits_used_compute + credits_used_cloud_services",
        "https://docs.snowflake.com/en/sql-reference/account-usage/warehouse_metering_history",
        f"""SELECT start_time, warehouse_id FROM {AU}.WAREHOUSE_METERING_HISTORY
            WHERE ABS(COALESCE(credits_used, 0) - (COALESCE(credits_used_compute, 0)
                  + COALESCE(credits_used_cloud_services, 0))) > 1e-6""",
    ),
    "attribution_within_metered_compute": (
        "query attribution is a share of metered compute (idle time left out), so a warehouse-day never attributes more than it metered",
        "https://docs.snowflake.com/en/sql-reference/account-usage/query_attribution_history",
        f"""WITH a AS (SELECT warehouse_id, CAST(start_time AS DATE) AS h, SUM(credits_attributed_compute) AS c
                       FROM {AU}.QUERY_ATTRIBUTION_HISTORY GROUP BY 1, 2),
                 m AS (SELECT warehouse_id, CAST(start_time AS DATE) AS h, SUM(credits_used_compute) AS c
                       FROM {AU}.WAREHOUSE_METERING_HISTORY GROUP BY 1, 2)
            SELECT a.warehouse_id, a.h FROM a LEFT JOIN m USING (warehouse_id, h)
            WHERE a.c > COALESCE(m.c, 0) * 1.0001 + 1e-6""",
    ),
    "invoice_storage_is_tb_stored_times_price": (
        "storage $ per day = TB stored that day x one price per TB-month / days; the price is the same every day",
        "https://docs.snowflake.com/en/sql-reference/organization-usage/storage_daily_history",
        f"""WITH c AS (SELECT usage_date, account_locator, SUM(usage_in_currency) AS usd FROM {OU}.USAGE_IN_CURRENCY_DAILY
                       WHERE LOWER(rating_type) = 'storage' AND LOWER(billing_type) = 'consumption'
                         AND COALESCE(service_type, 'STORAGE') IN ('STORAGE', 'STORAGE_READER') GROUP BY 1, 2),
                 s AS (SELECT usage_date, account_locator, SUM(average_bytes) / POWER(1024, 4) AS tb
                       FROM {OU}.STORAGE_DAILY_HISTORY WHERE service_type IN ('STORAGE', 'STORAGE_READER') GROUP BY 1, 2),
                 r AS (SELECT c.usage_date, c.account_locator, c.usd / NULLIF(s.tb, 0) * 30.4 AS price
                       FROM c JOIN s USING (usage_date, account_locator) WHERE s.tb > 0)
            SELECT usage_date, account_locator, price FROM r
            WHERE price NOT BETWEEN 5 AND 100
               OR ABS(price - (SELECT MEDIAN(price) FROM r r2 WHERE r2.account_locator = r.account_locator))
                  > 0.1 * (SELECT MEDIAN(price) FROM r r2 WHERE r2.account_locator = r.account_locator)""",
    ),
    # ---- billing: the 10% cloud-services rule and the invoice tie-out
    "cloud_services_adjustment_is_ten_percent": (
        "per day, the adjustment = -min(cloud services used, 10% of the day's warehouse compute)",
        "https://docs.snowflake.com/en/user-guide/cost-understanding-compute#understanding-billing-for-cloud-services-usage",
        f"""WITH d AS (SELECT usage_date, SUM(COALESCE(credits_used_cloud_services, 0)) AS cs,
                              SUM(IFF(service_type = 'WAREHOUSE_METERING', COALESCE(credits_used_compute, 0), 0)) AS wh,
                              SUM(COALESCE(credits_adjustment_cloud_services, 0)) AS adj
                       FROM {AU}.METERING_DAILY_HISTORY GROUP BY 1)
            SELECT usage_date, adj, -LEAST(cs, 0.1 * wh) FROM d WHERE ABS(adj + LEAST(cs, 0.1 * wh)) > 1e-4""",
    ),
    "invoice_compute_is_billed_credits": (
        "per account and day, the invoice's compute usage = the credits billed (cloud services above 10% included)",
        "https://docs.snowflake.com/en/sql-reference/organization-usage/usage_in_currency_daily",
        f"""WITH c AS (SELECT account_locator, usage_date, SUM(usage) AS u FROM {OU}.USAGE_IN_CURRENCY_DAILY
                       WHERE LOWER(rating_type) = 'compute' AND LOWER(billing_type) = 'consumption'
                         AND NOT COALESCE(is_adjustment, FALSE) GROUP BY 1, 2),
                 m AS (SELECT account_locator, usage_date, SUM(credits_billed) AS b FROM {OU}.METERING_DAILY_HISTORY GROUP BY 1, 2)
            SELECT account_locator, usage_date, c.u, m.b FROM c JOIN m USING (account_locator, usage_date)
            WHERE ABS(c.u - m.b) > 0.001 * GREATEST(ABS(m.b), 1)""",
    ),
    # ---- storage: one account's bytes agree across views
    "org_storage_is_account_storage": (
        "STORAGE_DAILY_HISTORY average_bytes (database and stage, Time Travel and Fail-safe) = STORAGE_USAGE storage + stage + Fail-safe",
        "https://docs.snowflake.com/en/sql-reference/organization-usage/storage_daily_history",
        f"""WITH o AS (SELECT usage_date, SUM(average_bytes) AS b FROM {OU}.STORAGE_DAILY_HISTORY
                       WHERE account_locator = current_account() AND service_type = 'STORAGE' GROUP BY 1),
                 a AS (SELECT usage_date, SUM(COALESCE(storage_bytes, 0) + COALESCE(stage_bytes, 0) + COALESCE(failsafe_bytes, 0)) AS b
                       FROM {AU}.STORAGE_USAGE GROUP BY 1)
            SELECT usage_date, o.b, a.b FROM o JOIN a USING (usage_date) WHERE ABS(o.b - a.b) > 0.01 * GREATEST(a.b, 1)""",
    ),
    "tables_fit_in_their_database": (
        "a database's tables never hold more than the database is billed for (latest day, 10% slack)",
        "https://docs.snowflake.com/en/sql-reference/account-usage/table_storage_metrics",
        f"""WITH t AS (SELECT table_catalog_id AS database_id,
                              SUM(COALESCE(active_bytes, 0) + COALESCE(time_travel_bytes, 0) + COALESCE(retained_for_clone_bytes, 0)) AS live,
                              SUM(COALESCE(failsafe_bytes, 0)) AS fs
                       FROM {AU}.TABLE_STORAGE_METRICS GROUP BY 1),
                 d AS (SELECT database_id, MAX_BY(average_database_bytes, usage_date) AS live,
                              MAX_BY(average_failsafe_bytes, usage_date) AS fs
                       FROM {AU}.DATABASE_STORAGE_USAGE_HISTORY GROUP BY 1)
            SELECT database_id, t.live, d.live, t.fs, d.fs FROM t JOIN d USING (database_id)
            WHERE t.live > 1.1 * d.live + 1e9 OR t.fs > 1.1 * d.fs + 1e9""",
    ),
    "org_storage_service_types": (
        "STORAGE_DAILY_HISTORY service_type is STORAGE or STORAGE_READER",
        "https://docs.snowflake.com/en/sql-reference/organization-usage/storage_daily_history",
        f"SELECT DISTINCT service_type FROM {OU}.STORAGE_DAILY_HISTORY WHERE service_type NOT IN ('STORAGE', 'STORAGE_READER')",
    ),
    # ---- queries
    "cache_share_is_a_fraction": (
        "percentage_scanned_from_cache is a fraction from 0 to 1",
        "https://docs.snowflake.com/en/sql-reference/account-usage/query_history",
        f"SELECT query_id FROM {AU}.QUERY_HISTORY WHERE percentage_scanned_from_cache < 0 OR percentage_scanned_from_cache > 1",
    ),
    "timeout_and_cancel_codes": (
        "a statement timeout is error 630; error 604 is a cancelled statement",
        "https://docs.snowflake.com/en/sql-reference/parameters#statement-timeout-in-seconds",
        f"""SELECT query_id, error_code, error_message FROM {AU}.QUERY_HISTORY
            WHERE (error_message ILIKE '%timeout%' AND TRY_CAST(error_code AS BIGINT) IS DISTINCT FROM 630)
               OR (TRY_CAST(error_code AS BIGINT) = 604 AND error_message NOT ILIKE '%cancel%')""",
    ),
    "query_time_parts_fit_the_elapsed_time": (
        "compilation + execution + queued + blocked time never exceeds total_elapsed_time, which is end - start in ms",
        "https://docs.snowflake.com/en/sql-reference/account-usage/query_history",
        f"""SELECT query_id FROM {AU}.QUERY_HISTORY
            WHERE COALESCE(compilation_time, 0) + COALESCE(execution_time, 0) + COALESCE(queued_provisioning_time, 0)
                  + COALESCE(queued_repair_time, 0) + COALESCE(queued_overload_time, 0) + COALESCE(transaction_blocked_time, 0)
                  > total_elapsed_time + 5
               OR (end_time IS NOT NULL AND ABS(DATEDIFF('millisecond', start_time, end_time) - total_elapsed_time) > 5)""",
    ),
    "compilation_errors_never_ran": (
        "a statement that failed to compile never executed or scanned",
        "https://docs.snowflake.com/en/sql-reference/account-usage/query_history",
        f"""SELECT query_id FROM {AU}.QUERY_HISTORY WHERE error_message ILIKE 'SQL compilation error%'
            AND (COALESCE(execution_time, 0) > 0 OR COALESCE(bytes_scanned, 0) > 0)""",
    ),
    "queries_run_on_a_metered_warehouse": (
        "an hour a warehouse ran a query (100 ms or more) is metered, and its queries' cloud services fit in the metered cloud services",
        "https://docs.snowflake.com/en/sql-reference/account-usage/warehouse_metering_history",
        f"""WITH q AS (SELECT warehouse_id, DATE_TRUNC('hour', start_time) AS h, SUM(COALESCE(credits_used_cloud_services, 0)) AS cs
                       FROM {AU}.QUERY_HISTORY WHERE warehouse_id IS NOT NULL AND execution_time >= 100 GROUP BY 1, 2),
                 m AS (SELECT warehouse_id, DATE_TRUNC('hour', start_time) AS h, SUM(COALESCE(credits_used_cloud_services, 0)) AS cs
                       FROM {AU}.WAREHOUSE_METERING_HISTORY GROUP BY 1, 2)
            SELECT q.warehouse_id, q.h FROM q LEFT JOIN m USING (warehouse_id, h) WHERE m.h IS NULL OR q.cs > m.cs + 1e-6""",
    ),
    # ---- serverless: each feature's history ties to its metering
    "search_optimization_ties_metering": (
        "per day, SEARCH_OPTIMIZATION_HISTORY credits = METERING_DAILY_HISTORY compute for SEARCH_OPTIMIZATION",
        "https://docs.snowflake.com/en/sql-reference/account-usage/search_optimization_history",
        f"""WITH s AS (SELECT CAST(start_time AS DATE) AS d, SUM(credits_used) AS c FROM {AU}.SEARCH_OPTIMIZATION_HISTORY GROUP BY 1),
                 m AS (SELECT usage_date AS d, SUM(credits_used_compute) AS c FROM {AU}.METERING_DAILY_HISTORY
                       WHERE service_type = 'SEARCH_OPTIMIZATION' GROUP BY 1)
            SELECT d, s.c, m.c FROM s FULL JOIN m USING (d) WHERE ABS(COALESCE(s.c, 0) - COALESCE(m.c, 0)) > 1e-3""",
    ),
    "pipe_usage_ties_metering": (
        "per day, PIPE_USAGE_HISTORY credits = METERING_DAILY_HISTORY compute for PIPE",
        "https://docs.snowflake.com/en/sql-reference/account-usage/pipe_usage_history",
        f"""WITH s AS (SELECT CAST(start_time AS DATE) AS d, SUM(credits_used) AS c FROM {AU}.PIPE_USAGE_HISTORY GROUP BY 1),
                 m AS (SELECT usage_date AS d, SUM(credits_used_compute) AS c FROM {AU}.METERING_DAILY_HISTORY
                       WHERE service_type = 'PIPE' GROUP BY 1)
            SELECT d, s.c, m.c FROM s FULL JOIN m USING (d) WHERE ABS(COALESCE(s.c, 0) - COALESCE(m.c, 0)) > 1e-3""",
    ),
    "failed_loads_load_no_rows": (
        "a file that failed to load loaded no rows, and no file loads more rows than it parsed",
        "https://docs.snowflake.com/en/sql-reference/account-usage/copy_history",
        f"""SELECT file_name FROM {AU}.COPY_HISTORY
            WHERE (status = 'Load failed' AND COALESCE(row_count, 0) > 0) OR row_count > row_parsed""",
    ),
    "task_scheduled_from_values": (
        "TASK_HISTORY.scheduled_from is one of Snowflake's values",
        "https://docs.snowflake.com/en/sql-reference/account-usage/task_history",
        f"""SELECT DISTINCT scheduled_from FROM {AU}.TASK_HISTORY
            WHERE scheduled_from NOT IN ('SCHEDULE', 'EXECUTE_TASK', 'MANUAL RETRY', 'AUTOMATIC RETRY', 'TRIGGER')""",
    ),
    "upstream_failed_refresh_has_no_query": (
        "a dynamic table refresh skipped because upstream failed ran no query",
        "https://docs.snowflake.com/en/sql-reference/account-usage/dynamic_table_refresh_history",
        f"SELECT name FROM {AU}.DYNAMIC_TABLE_REFRESH_HISTORY WHERE state = 'UPSTREAM_FAILED' AND query_id IS NOT NULL",
    ),
    "search_optimization_index_types": (
        "SEARCH_OPTIMIZATION_HISTORY.index_type is 'Search Optimization Index' or 'Secondary Index'",
        "https://docs.snowflake.com/en/sql-reference/account-usage/search_optimization_history",
        f"""SELECT DISTINCT index_type FROM {AU}.SEARCH_OPTIMIZATION_HISTORY
            WHERE index_type NOT IN ('Search Optimization Index', 'Secondary Index')""",
    ),
    "cortex_rate_is_one_per_model": (
        "per function and model, credits per million tokens is one rate",
        "https://docs.snowflake.com/en/sql-reference/account-usage/cortex_functions_usage_history",
        f"""SELECT function_name, model_name FROM {AU}.CORTEX_FUNCTIONS_USAGE_HISTORY WHERE tokens > 0
            GROUP BY 1, 2 HAVING MAX(token_credits / tokens) > 1.01 * MIN(token_credits / tokens) + 1e-12""",
    ),
    # ---- security
    "system_tags_have_no_tag_id": (
        "a Snowflake system tag (SNOWFLAKE.CORE) in TAG_REFERENCES has no TAG_ID",
        "https://docs.snowflake.com/en/sql-reference/account-usage/tag_references",
        f"SELECT tag_name FROM {AU}.TAG_REFERENCES WHERE tag_database = 'SNOWFLAKE' AND tag_schema = 'CORE' AND tag_id IS NOT NULL",
    ),
    "schema_privileges_are_schema_privileges": (
        "a grant on a SCHEMA is never a table privilege (SELECT, INSERT, UPDATE, DELETE)",
        "https://docs.snowflake.com/en/user-guide/security-access-control-privileges#schema-privileges",
        f"""SELECT name, privilege FROM {AU}.GRANTS_TO_ROLES
            WHERE granted_on = 'SCHEMA' AND privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')""",
    ),
    "started_warehouses_have_clusters": (
        "a STARTED warehouse runs at least one cluster; a SUSPENDED one runs none",
        "https://docs.snowflake.com/en/sql-reference/sql/show-warehouses",
        """SELECT "name", "state", "started_clusters" FROM SNOWFLAKE.show_output.warehouses
           WHERE ("state" = 'STARTED' AND COALESCE("started_clusters", 0) < 1)
              OR ("state" = 'SUSPENDED' AND COALESCE("started_clusters", 0) > 0)""",
    ),
}


def violations(con, names: list[str] | None = None, sample: int = 3) -> dict[str, dict]:
    """{rule: {"why", "docs", "count", "sample"}} for each rule with rows that break it. A rule whose
    views the fake account lacks is skipped, not counted as broken."""
    out: dict[str, dict] = {}
    for name, (why, docs, sql) in RULES.items():
        if names and name not in names:
            continue
        try:
            rows = con.execute(sql).fetchall()
        except Exception as exc:  # noqa: BLE001 -- a view this account does not fill
            if "does not exist" in str(exc):
                continue
            raise
        if rows:
            out[name] = {"why": why, "docs": docs, "count": len(rows), "sample": rows[:sample]}
    return out
