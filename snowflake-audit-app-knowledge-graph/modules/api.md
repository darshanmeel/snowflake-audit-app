# API layer (app/api)

Every HTTP route the local app serves: FastAPI in `app/api/app.py` plus two routers (`explorer.py`, `guide.py`); routes only read the DuckDB file, except the three Settings PUTs and POST /api/refresh.

Sources opened: `app/api/app.py`, `app/api/service.py`, `app/api/explorer.py`, `app/api/guide.py`, `app/api/refresh.py`, `app/api/__main__.py`, `start.py`, `web/src/api.ts` (caller check only).

## Structure

```mermaid
flowchart LR
  B[Browser / web/src/api.ts] -->|GET /api/*| MW[_cache_read_only middleware<br/>app.py:156-187]
  MW --> R[app.py routes]
  R --> S[service.py<br/>outcomes, list]
  R --> G[guide.py router<br/>/api/guide/sql]
  R --> X[explorer.py router<br/>/api/access/*]
  R --> RF[refresh.py<br/>thread: export+load]
  S --> D[app/core/data.py]
  R --> RO[app/core/rollup.py]
  R --> TC[app/core/tag_compliance.py]
  R --> T[app/core/tags.py]
  X --> D
  G --> D
  D --> DB[(DuckDB file<br/>findings.* dims.* tags.* main.*)]
  R -->|/ and SPA paths| W[_WebFiles static<br/>app.py:1451-1501]
```

## Cross-cutting behaviour

- **App object**: `FastAPI(title="Crosshire API")` app.py:133. Routers included at app.py:750-743.
- **Response cache**: GETs under `/api/finding/`, `/api/rollup`, `/api/tags/` (not `.csv`) are cached by `(data_stamp, path, query)`; bounded by bytes (`load.response_cache_mb`, 0 = off); one oversized body is served, not kept; over the cap the whole cache is cleared. app.py:142-187, service.py:602-614.
  - Example: `response_cache_mb: 64` (config/settings.yml:71) -> cap 67,108,864 bytes (app.py:151).
  - Note: `/api/tags` itself is not under `/api/tags/`, so only `/api/tags/compliance` is cached (inferred from the prefix tuple, app.py:144).
- **Broken settings.yml**: any `ConfigError` becomes a 503 `{detail, state:"settings_invalid", key, line}` (app.py:193-203); `/api/status` reports it instead of failing (app.py:463-490).
- **Window**: `window` must be 7, 30 or 90 (`service.WINDOW_CHOICES`, service.py:72); missing -> `settings.default_window`; anything else is a 422 (app.py:206-216).
- **Account scope**: repeated `account_ids` app.py:281-277.
- **Dim scope**: repeated `warehouse`, `database`, `schema` -> `DimFilter` (data.py:370-385) app.py:287-286.
- **Attribute filters**: one query param per canonical key of `config/tag_aliases.yml` (`team`, `cost_center`, `business_unit`, `domain`, tag_aliases.yml:12-16) read by name, app.py:311-315.
- **Tag filter**: `tag_key`/`tag_value` and repeated `tag=<key>` or `tag=<key>:<value>`; same key ORs values, different keys AND; bad combination is a 422 (app.py:236-249, tags.py:95-146).
- **Status filter**: values must be in `["CRITICAL","WARN","NOT_ASSESSED","OK"]` else 422 (app.py:228-233, service.py:71).
- **Errors**: unknown `query_id` -> 404 via `QueryNotFoundError` (service.py:75-84); a locked/corrupt DB is `outcome:"error"` with 200 (docstring app.py:88-91; service.py:351-354).

## Endpoints

| Method | Path | Handler (path:line) | Returns |
|---|---|---|---|
| GET | /api/status | `get_status` app.py:463-490 | `{state, settings_error, database, brand}`; state = `settings_invalid` (wins) or `data.db_state()` -> `no_database` / `build_incomplete` / `ready` (data.py:201-219). Never raises. |
| GET | /api/meta | `get_meta` app.py:512-575 | as_of, as_of_date, export_days, window_options, default_window, `windows` (per-window availability, data.py:1732-1747), `open_window` (app.py:219-225), discount, price_basis, edition, brand, privacy, attribute_keys_populated, max_chart_categories, `cost_cutoff` (data.py:2165-2199), direct_export, db_path, `checks` counts + `checks_ran` (data.py:2261-2282). |
| GET | /api/accounts | `get_accounts` app.py:586-610 | `dims.dim_account` rows: account_id, legacy workspace_id, name, url, env, env_source, env_reason + every `<key>/<key>_share/<key>_reason` column; 503 if the dim cannot be read. |
| GET | /api/dims | `get_dims` app.py:655-687 | `{tasks, warehouses}` from dims.dim_task / dim_warehouse; ids as strings; one missing dim -> `[]` for it; cached on (db path, mtime) app.py:643. |
| GET | /api/coverage | `get_coverage` app.py:698-737 | export_mode, per-source state (`direct_source_states`, data.py:1923-1991), run-result checks, `checks_not_ok` (data.py:2087-2119), `checks_ran`, `visibility` (data.py:2290-2316), edition, truncated_query_ids. |
| GET | /api/guide | `get_guide` app.py:745-747 -> `build_guide` guide.py:509-580 | Guide feed: one entry per executable check (header prose cleaned, params with value and source, docs keys, columns + kinds, money column, tag reach, grants, traps) + docs and concept-doc links. |
| GET | /api/guide/sql/{query_id} | `get_guide_sql` guide.py:534-545 -> `sql_text` guide.py:454-532 | `session` (two ALTER SESSION statements: UTC and `QUERY_TAG` = query_source, to run first), then the check's own SQL with includes expanded and params filled with the values in effect (thresholds.yml, else header default; `period_days` defaults to 30); the window ends at the export's as-of date, today with `live=true`, or on `end=YYYY-MM-DD` (both put the account as CURRENT_ACCOUNT()), for an answer in a worksheet; `window=` (the page's 7/30/90) sets a windowed check's `period_days`, so the export view matches the page; `days=1..365` overrides the check's window param: `period_days`, or `lookback_days` on a snapshot check (returned as `days_param`); 400 for a bad end, window or days; the query tag is the configured query_source; 404 for unknown id. |
| GET | /api/profile/search | `search` profile.py | up to 25 tables, objects, procedures, query tags and shapes whose name contains `q`, from the check tables; a missing check adds nothing. |
| GET | /api/profile/checks | `checks` profile.py | every check with a column named in `match=col:value`: up to `limit` rows matching any pair, priced (`_disc`) and masked like `/api/finding`, with title and actions. |
| GET | /api/profile/calls | `calls` profile.py | a procedure's calls: who and per day from the access log, each call and its cost from `sf_use_procedure_calls` (None when not exported). |
| GET | /api/profile/tables | `tables` profile.py | every table name the export holds (table activity, else last active), for the Table filter. |
| GET | /api/profile/top | `top` profile.py | the `n` costliest tables from `sf_storage_table_compute_cost`: by compute in the window and by storage a month, discounted, two lists never added; plus tables by use pattern from `sf_use_last_active` (count, storage, $ a month, the largest). |
| GET/POST/DELETE | /api/fixes | fixes.py | fixes marked done, in `config/fixes.local.json` (git-ignored). |
| GET | /api/access/names | `get_names` explorer.py:195-206 | users (masked when on), roles (admin flag, privileges, users who can use it), objects; 503 if `findings.f_sf_acc_grant_links` is missing (explorer.py:65-66). |
| GET | /api/access/explore | `get_explore` explorer.py:210-246 | `kind=user|role|object`, `name`: grants with every path (max 10 kept, count kept), roles reached, holders; 404 unknown name, 422 bad kind. |
| GET | /api/policies/hits | `get_hits` policies.py:115-123 | Per policy x role: queries the policy was enforced on, users, objects, from `f_sf_gov_policy_hits`. |
| GET | /api/policies/clear-text | `get_clear_text` policies.py:126-145 | Masking hits under a role the policy body lets through (`_verdict`: CURRENT_ROLE exact, IS_ROLE_IN_SESSION through inherited roles, PUBLIC everyone, lookup unknown); counts of masked and unknown reads. |
| GET | /api/policies/reach | `get_reach` policies.py:148-187 | Per policy: users who hold an exempt role (grant walk of explorer.py); per protected table (direct masks, tag masks, row filters): how many users bypass. 503 without exemptions or grant links. |
| GET | /api/policies/changes | `get_changes` policies.py:190-201 | Access-log DDL rows on objects whose domain names a policy: who created, altered or dropped one, and when. |
| GET | /api/access/settings | `get_settings` access_log.py:213-215 | Business hours and UTC offset: `sf_use_access_hours` header defaults overridden by config/thresholds.yml (`hours_settings` access_log.py:126-136). |
| GET | /api/access/log/objects | `get_objects` access_log.py:218-238 | Objects in `f_sf_use_access_log` for the window, busiest first, with `sensitive`; `truncated` and `complete_from` when the export cut the log. |
| GET | /api/access/overview | `get_overview` access_log.py:241-308 | Tiles, off-hours use per person (from `f_sf_use_access_hours`, recounted at `offset`), the person x object heatmap (`heat=sensitive|all`, up to 10 objects, None where no grant path), hours of use per person in local time, and reads/writes/DDL by client, role and user and by statement type across all objects (`_by`, `_statements`). |
| GET | /api/access/log | `get_log` access_log.py:311-352 | One object: tiles, per day split by user, role, client, statement or action (`_series` access_log.py:151-174), by client/role/user, statement kinds, role x client, who used it with off hours. |
| GET | /api/access/rollup | `get_rollup` access_log.py:355-371 | Every object's activity rolled up to its schema or database: objects of each kind (table, view, stage, procedure, function, stream), reads, writes, DDL, users, sensitive objects. |
| GET | /api/access/apps | `get_apps` access_log.py:374-446 | Streamlit apps: shares (`f_sf_acc_streamlit_shares`: granted, revoked, by whom), who can open them (grant walk of explorer.py), who opened them (the role they opened it with, their grant path to it, days, sign-in IP and client), the role the app's queries ran as and whether it runs with owner's or restricted caller's rights (`rights`), and what it read (log rows whose `via` names it). |
| GET | /api/access/flags | `get_flags` access_log.py:462-547 | Look into first (`object=` one object or app, `kind=` one type, `streamlit` for apps): admin roles on data (ADMIN_HIGH by anyone, ADMIN_MED by people) or to open an app, apps shared with PUBLIC or owned by an admin role, service logins from Snowsight, sensitive data changed off hours; high first. Object and app pages add `control` (`_control` access_log.py:196-210): owner, roles that can grant (owner, grant option, MANAGE GRANTS) and their users. |
| GET | /api/access/people | `get_people` access_log.py:550-562 | Users in the log with type and query counts, for the picker. |
| GET | /api/access/person | `get_person` access_log.py:565-618 | One user, or one role (`role=`): tiles, objects used, what was touched by kind, Streamlit apps opened (users), per day split, hours of use (people only). |
| GET | /api/access/tags | `get_tags` access_log.py:621-628 | Tag values on databases, schemas, tables and columns from `f_sf_gov_tag_objects`. |
| GET | /api/access/tag | `get_tag` access_log.py:631-672 | One tag (and value): its objects, users who can read each table (grant paths from explorer.py) and users who queried it in the window, from one grouped scan of the log. |
| GET | /api/rollup | `get_rollup` app.py:766-796 -> `rollup.rollup` rollup.py:481-618 | Nested cost or performance tree for one tag key (account -> account tag -> compute tag -> work tag), by_value, paths, reconciliation, `cut_sources`; 422 on `RollupError`. |
| GET | /api/rollup/keys | `get_rollup_keys` app.py:799-809 -> rollup.py:933-933 | Tag keys with compute/work $ (or statements) and allocating account count; `[]` when tag tables were not built. |
| GET | /api/tags | `get_tags` app.py:817-827 -> `tags.read_tag_index` tags.py:171 | Tag keys/values seen, `search`, `tag_key`, limits; 503 when tags.tag_index is missing. |
| GET | /api/findings | `get_findings` app.py:894-932 | One row per executable check (`_finding_json` app.py:843-891): outcome, status_counts, money, affected, not_assessed, floor, partial, visibility, source, dim/owner applied; plus `checks_ran`, price_basis, discount. |
| GET | /api/finding/{query_id} | `get_finding` app.py:950-1098 | `match=col:value` (repeatable, any matching; a check with none of the columns reads empty) keeps one object's rows. Header (params substituted), outcome-specific body: `status_info` (not_assessed), `error`, `window_coverage` (empty window), `rows_in_window`+`row_cap`+`excluded_no_account` (empty by filters), or rows page with columns+kinds, `floor`, discount, truncated. |
| GET | /api/finding/{query_id}/aggregate | `get_finding_aggregate` app.py:1109-1241 | Server-side sum / count / count_distinct over every matching row, grouped, top-N + `other`, `total_value` RAW (undiscounted) + `discount_pct` for the caller, `null_value_rows`, `excluded_no_account`, `floor`; optional `also`/`pick` columns (app.py:1244-1269). |
| GET | /api/finding/{query_id}/rows.csv | `get_finding_rows_csv` app.py:1279-1327 | Every row (cap 1,000,000, app.py:1276) as CSV, discount applied, user masking applied; 409 when not assessed; header-only CSV when nothing matches; headers X-Rows, X-Rows-Matching, X-Truncated. |
| GET | /api/warehouses | `get_warehouses` app.py:1339-1375 | Warehouse picker: SHOW-listed (`source:"listed"`) plus billed-but-hidden ones from `f_sf_cost_warehouse_idle_credits_daily` (`source:"billing"`), label `name (id)`. |
| GET | /api/databases | `get_databases` app.py:1386-1427 | Database picker with schemas (`fqn` = DATABASE.SCHEMA) from three finding tables and dims.dim_task (app.py:1379-1383). |
| GET | /api/tags/compliance | `get_tags_compliance` app.py:1435-1444 -> `tag_compliance.compliance` tag_compliance.py:148-244 | Required-tag compliance (or coverage when no keys) per object type, plus the $ block. |
| GET/PUT | /api/settings/cost-center | app.py:367-380 | `{keys, default, suggestions}`; PUT writes `config/settings.local.yml`, 422 on a bad list (1-5 non-empty keys, tests/test_config_cost_center.py:38-42). |
| GET/PUT | /api/settings/privacy | app.py:401-424 | `{mask_user_identities, mask_fields, mask_kinds, loaded_masked, default}`; PUT validates bool and kinds (`masking.parse_kinds`). |
| GET/PUT | /api/settings/required-tags | app.py:439-454 | `{keys, default, max}` (max = 20, config.py:145). |
| GET | /api/refresh | `get_refresh` app.py:498-500 -> refresh.py:26-29 | `{running, step, days, started_at, finished_at, error, elapsed_s}`. |
| POST | /api/refresh | `post_refresh` app.py:503-506 -> refresh.py:32-39 | Starts one background export + load (`days` 1-90, default 30); a second call while running returns the running state. |
| GET | / and any non-file page path | `_WebFiles` app.py:1452-1472, `_branded_index` 1457-1475 | `app/web/dist/index.html` with the brand (`config.brand()`, config.py:542-549) in `<title>`, the author and copyright meta, and `window.APP_BRAND`, `Cache-Control: no-cache`; `/api/*` and missing files keep 404. Without a build: plain-text 404 (app.py:1497-1501). |

## Refresh (POST /api/refresh)

```mermaid
sequenceDiagram
  participant UI
  participant API as app.py:503
  participant RF as refresh.py
  participant EX as tools/export_results.py
  participant LD as tools/load_results.py
  UI->>API: POST /api/refresh?days=30
  API->>RF: start(30) (lock, thread) refresh.py:32-39
  RF->>EX: --windows 30 --out results/<stamp> [+ CLI prices] refresh.py:76
  RF->>LD: results/<stamp> --db audit-<stamp>.duckdb refresh.py:78
  RF->>RF: set_current_db + AUDIT_DB; delete older dbs and results refresh.py:80-83
  UI->>API: GET /api/refresh (poll) -> step export | load | done | failed
```

- A new db file per refresh because the server holds the current one open (refresh.py:1-6).
- Only prices that came from the CLI are passed on; invoice prices are re-read (refresh.py:49-66).
  - Example: manifest `pricing = {credit_price_usd: 2.5, source: "cli"}` -> `["--credit-price", "2.5"]`; `source: "rate_sheet_daily"` -> `[]`.
- Keeps the newest two `results/<stamp>` folders (refresh.py:99-103).

## Start-up

- `python start.py` (start.py:1-14): makes `.venv`, installs requirements when their sha256 changes (start.py:81-95), asks for account/user/role/warehouse/key into `.env` (start.py:38-45), checks sign-in (start.py:180-194), runs `tools/first_run.py --windows N` (default 7, start.py:54, 314-325), then `python -m app.api` on the first free port from 8010 (start.py:228-237, 343-348).
- `python -m app.api` (app/api/__main__.py:28-38): prints the db path, sets `data.share_connection = True` (one shared read-only connection per db file), warms `list_findings` for the default window and every exported window in a thread (__main__.py:15-25), runs uvicorn on `AUDIT_API_HOST`/`AUDIT_API_PORT` (default 127.0.0.1:8010).
