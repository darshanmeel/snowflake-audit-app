-- query_id: sf_obj_column_list
-- title: Every column of every table and view, in order: the lineage picker lists them all
-- domain: governance_access   tier: deep
-- entity: tables and views = table_fqn
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.COLUMNS
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :row_cap (default 1000000) rows: the export keeps at most this many rows per window
-- empty_if: role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one live table or view and its columns: columns counts them, column_list names them in their
--   order, comma-separated. The lineage page lists every column of a picked table from it, not only those with a
--   recorded copy.
-- healthy: n/a - inventory
-- investigate_if: n/a - inventory
-- actions: n/a - inventory, nothing to act on
-- next: sf_lin_column_links
-- caveats: shows only the tables and views the role can see and lags up to 90 minutes. Column names only: no data
--   type or comment is kept. On a very large account the export row cap can cut this list.
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id,
       UPPER(table_catalog || '.' || table_schema || '.' || table_name) AS table_fqn,
       table_catalog AS database_name, table_schema AS schema_name, table_name,
       COUNT(*) AS columns,
       LISTAGG(UPPER(column_name), ', ') WITHIN GROUP (ORDER BY ordinal_position, column_name) AS column_list
FROM SNOWFLAKE.ACCOUNT_USAGE.COLUMNS
WHERE deleted IS NULL AND column_name IS NOT NULL
GROUP BY table_catalog, table_schema, table_name
ORDER BY table_fqn
