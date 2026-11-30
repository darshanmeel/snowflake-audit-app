# dims.* — names for ids, and the "of M" count bases

One-line summary: five small tables, one SQL file each in `app/queries/dims/`, run by the export into `dims/<name>.parquet` and loaded as `dims.<name>`; a dim that is missing becomes an empty stub so the app still starts and shows ids instead of names (tools/export_results.py:218-219, 1340-1347; tools/load_results.py:42-58, 601-636).

```mermaid
flowchart LR
  TV[ACCOUNT_USAGE.TASK_VERSIONS] --> DT[dim_task]
  WMH[ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY<br/>400 days] --> DW[dim_warehouse]
  U[ACCOUNT_USAGE.USERS live] --> DU[dim_user]
  DB[ACCOUNT_USAGE.DATABASES live] --> DD[dim_database]
  CA[CURRENT_ACCOUNT_NAME] --> DA[dim_account]
  DA -->|env_patterns| ENV[env, env_source, env_reason]
  TAGS[tags.tag_account] -->|per canonical key| DA
  DW --> NAMES[/api/dims -> names.tsx: name (id)/]
  DT --> NAMES
  DU --> CNT[N of M users]
  DD --> CNT2[N of M databases]
```

## Tables

| Dim | Key | Rows | Source | Used by |
|---|---|---|---|---|
| `dim_account` | `account_id` | 1 per account | app/queries/dims/dim_account.sql:3-4 | env filter, tag columns, `db_state` gate (app/core/data.py:202-220, 1665-1675) |
| `dim_warehouse` | `warehouse_id` (text) | per id metered in 400 days; latest name | app/queries/dims/dim_warehouse.sql:2-6 | names, warehouse filter by name (app/core/data.py:483-487), `/api/warehouses` (app/api/app.py:1351-1388) |
| `dim_task` | `task_full_name` = DB.SCHEMA.TASK | per task, newest graph version; dropped tasks kept | app/queries/dims/dim_task.sql:1-11 | task names, owner role, `/api/databases` schemas (app/api/app.py:1423-1425) |
| `dim_user` | `user_name` | live users only | app/queries/dims/dim_user.sql:2-4 | "N of M users" (app/core/finding_columns.py:94), tag compliance (app/core/tag_compliance.py:73-76) |
| `dim_database` | `database_name` | live databases only | app/queries/dims/dim_database.sql:2-4 | "N of M databases" (app/core/finding_columns.py:95), tag compliance (app/core/tag_compliance.py:80-82) |

- Placeholders `__ACCOUNT_ID__`, `__AS_OF_DATE__` are filled by the export (tools/export_results.py:264-267).
- No primary keys are declared in DuckDB; keys above are logical (tools/load_results.py:613, 624).

## Rules with examples

- **Latest warehouse name wins.** id 1001 renamed A -> B inside 400 days -> one row `('1001','B')` (MAX_BY on start_time, app/queries/dims/dim_warehouse.sql:3). Inferred example.
- **Task key is the full name.** `RAW_DB.LANDING.LOAD` -> `task_full_name`; graph root resolved by `root_task_id` (app/queries/dims/dim_task.sql:4-8). Test: every task name contains a dot (tests/test_load_results.py:147-157).
- **Env by account name.** `ACME_PROD` -> `env='prod'`, `env_source='name'`; no match -> `unknown`/`none` (tools/load_results.py:104-124; tests/test_load_results.py:376-385). Test DB: `('FAKE01','FAKE_ACCOUNT','unknown')` (tests/test_load_results.py:157).
- **Account tag columns.** Per canonical key in config/tag_aliases.yml: `<key>`, `<key>_share`, `<key>_coverage`, `<key>_reason`; no tag -> `not_tagged` (tools/load_results.py:353-384). Test DB has `domain`, `cost_center`, `team`, `business_unit` sets (read from tests/db_audit_test.duckdb).
- **Missing dim -> stub.** Only dim_account exported -> the other four exist with 0 rows (tests/test_load_results.py:237-243). No dim_account file but manifest names the account -> one-row stub from `manifest.account` (tools/load_results.py:626-637).
- **Stale dim ignored.** A dim file not in `manifest.dims.available` is not loaded (tools/load_results.py:475-479, 604; tests/test_load_results.py:361-373).
- **Join by id alone.** Warehouses join on `warehouse_id` without `account_id` (app/core/data.py:1760-1762; web/src/components/names.tsx:48-49).

## Notes / issues

- `GET /api/warehouses` docstring says "the ones SHOW WAREHOUSES listed", but `dim_warehouse` comes from 400 days of metering, not SHOW (app/api/app.py:1353 vs app/queries/dims/dim_warehouse.sql:1-6). A warehouse with no metering in 400 days is not listed.
- names.tsx says "a database, schema, role or user has no dim" (web/src/components/names.tsx:15); dim_user and dim_database exist but are used only as count bases, not for names. Comment is accurate for name lookup only.
- `read_dim_task` docstring omits `task_id`, which it selects (app/core/data.py:1776-1783).
