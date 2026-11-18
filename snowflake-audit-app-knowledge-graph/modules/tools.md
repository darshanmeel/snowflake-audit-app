# tools/: command-line scripts

Every `tools/*.py` script: the export and load pipeline, the export kit, demo/fake data, and the checks that gate a change. `tools/streamlit_deploy/` (Streamlit in Snowflake upload) is a separate folder, out of this page's scope.

```mermaid
flowchart LR
    start[start.py] --> FR[first_run.py]
    FR --> EX[export_results.py]
    FR --> LR[load_results.py]
    EX --> C[common.py]
    LR --> C
    LR --> BT[build_tags.py]
    MK[make_export_kit.py] --> EX
    MK --> KIT[export_kit/run_export.py]
    SS[sql_smoke.py] --> EX
    BD[build_demo_db.py] --> SS
    BD --> LR
    G[gate.py] --> LH[lint_headers.py] --> HS[header_schema.py]
    G --> BM[build_manifest.py] --> HS
    G --> CQ[check_queries.py] --> EX
    G --> CR[check_registry_ids.py]
    G --> PT[pytest + web tsc/vitest]
```
(Edges from the imports and subprocess calls in each file; start.py -> first_run.py from start.py:262.)

## Pipeline

### export_results.py — run the checks on Snowflake, write a results folder
- Purpose: tools/export_results.py:1-8. Flow: flows/export.md. Prices: logic/pricing.md. Fallbacks: logic/fallbacks.md.
- Main functions: `run_export` (1129-1366), `run_validate` (1382-1447), `render` (600-639), `assert_read_only` (642-647), `connect` (672-695), `account_context` (821-873), `probe_visibility` (938-975), `detect_edition` (788-818), `run_shims` (444-544), `run_query_feed` (410-441), `expand_shims` (142-180), `fallback_blocked` (242-254), `load_sources` (1080-1092), `render_report` (1095-1126), `main` (1547-1596).
- Flags (tools/export_results.py:1523-1553): `--out DIR` (required, outside repo), `--windows` (30), `--credit-price`, `--ai-credit-price`, `--storage-price`, `--use-fallbacks`, `--max-rows` (50,000, tools/common.py:18), `--statement-timeout SECONDS` (900), `--only ID...`, `--workers N` (4, or 1 with browser sign-in), `--mask KINDS`, `--mask-salt TEXT`, `--validate`.
- Exit: 0 ok, 1 connection error (or SQL errors in `--validate`), 2 config error (tools/export_results.py:1588-1637).

### load_results.py — load a results folder or .zip into DuckDB
- Purpose: tools/load_results.py:1-7. Main: `load_folder` (310), `safe_unzip` (191), `normalise_timestamps` (87), `build_finding_counts` (430), `main` (737). Masks person columns with `common.apply_masking` (tools/load_results.py:406, 563).
- Flags (tools/load_results.py:716-734): `SRC` (optional; default newest export in the data folder), `--db PATH` (outside the repo or under `data/`).

### first_run.py — export then load, one command
- Purpose and exit codes: tools/first_run.py:1-27. Runs `export_results.py --out <data dir>/results/<UTC stamp>` then `load_results.py <that folder>`, stops at the first failure (tools/first_run.py:126-159, 207-247).
- Flags (tools/first_run.py:70-107): `--windows DAYS`, `--credit-price`, `--ai-credit-price`, `--storage-price`, `--workers N`. Every flag is forwarded only when given (tools/first_run.py:135-155).
- Rule: no flag may contain token/password/secret/credential; checked when the parser is built (tools/first_run.py:53-55, 108-114). Tests: tests/test_first_run.py:192-217.
- Folder name: `datasource.results_stamp`, e.g. `20260929T101500Z` (app/core/datasource.py:45-49).
- `AUDIT_FROM_START` (set by start.py) silences the `.env` advice and the "open the app" lines (tools/first_run.py:228-229, 242-243).

### common.py — helpers shared by export and load
- `window_plan`, `window_sources`, `window_aliases_map` (tools/common.py:22-44); `is_windowed` (41-45); `apply_masking` (48-63, used by load_results); `blank_unflagged_waste` (66-83); `git_commit` (86-91); `DEFAULT_MAX_ROWS = 50_000`, `WINDOW_LABELS = (7, 30, 90)` (18-19).
- Example: `window_plan(7)` -> `[(7,7),(30,7),(90,7)]`; sources `[(7,7)]`; aliases `{30: 7, 90: 7}` (from tools/common.py:22-44).

### build_tags.py — the tags.* tables
- Called by load_results; builds tag_entity, tag_index, tag_account, cost_unit, cost_unit_tag, cost_reconciliation, perf_unit, perf_unit_tag in DuckDB from the export's tag sources and price (tools/build_tags.py:1-14). Main: `build` (91), `parse_query_tag` (38). No CLI.

## Export kit

### export_shared.py — helpers the export and the kit share
- SQL literals, the SHOW runner `run_all`, shim and fallback helpers, `normalise`, `info_schema_db`, `short`; standard library and pyarrow only, because `make_export_kit.py` copies it into the kit. `export_results.py` imports it.

### make_export_kit.py — rebuild tools/export_kit/
- Purpose: tools/make_export_kit.py:1-8. Main: `build` (168-243), `zip_kit` (246-258), `grants_sql` (127-136), `roles_section` (111-124), `refresh_masking` (162-165): rewrites the masking and shared blocks of the kit's run_export.py. Process: processes/export-kit.md.
- Flags: `--zip DIR` (writes `DIR/export_kit.zip`, outside the repo) (tools/make_export_kit.py:262-274).

### export_kit/run_export.py — the standalone export the customer runs
- Docstring and install: tools/export_kit/run_export.py:1-16. Main: `run_export` (1218-1438), `main` (1441-1485), `mask_folder` (401), `parse_sources`/`apply_sources` (64-101, copies of app/core/config.py:372-409).
- Flags (tools/export_kit/run_export.py:1601-1621): `--out` (`sf-audit-out`), `--windows` (30), `--credit-price`, `--ai-credit-price`, `--storage-price`, `--use-fallbacks`, `--only`, `--max-rows`, `--statement-timeout` (900), `--no-zip`, `--mask`, `--mask-salt`, `--source VIEW=COPY` (repeatable).

## Change checks (the "gate")

### gate.py — everything that must pass before a change is done
- Runs, never stopping early: `lint_headers`, `build_manifest --check`, `check_queries`, `check_registry_ids`, web (`tsc --noEmit` + `vitest run`, skipped without npm or `web/node_modules`), `pytest -q`; prints `GATE OK` or exits 1 (tools/gate.py:1-70). No flags. Stdlib only.
- Not related to the fallback privilege "gates" (logic/fallbacks.md).

### lint_headers.py — header schema and hygiene linter
- All 14 header fields, query_id == file name, enums, `money:`/`entity:` columns, `windowed` vs `:period_days`, `reads` vs the SQL, `next:` targets, no pipeline jargon, manifest in sync (tools/lint_headers.py:1-16). Main: `lint_file` (88), `main` (184). No flags.

### header_schema.py — shared header parser
- `parse_header` (203), `parse_params` (116), `parse_reads` (180), `load_all` (278); used by build_manifest and lint_headers (tools/header_schema.py:1-8). Library, no CLI.

### build_manifest.py — app/queries/manifest.json from the headers
- Never hand-edit manifest.json (tools/build_manifest.py:1-10). Main: `build` (82), `entry_for` (53), `main` (105). Flag: `--check` (exit 1 when stale) (tools/build_manifest.py:109).

### check_queries.py — parse every rendered check as Snowflake SQL
- Checks, dims, fallbacks and (with no pattern) shims (tools/check_queries.py:1-5, 58-68). Arg: optional glob pattern, e.g. `'sf_cost_*'`.

### check_registry_ids.py — UI registry vs manifest
- Every manifest query_id in exactly one `ids`/`refIds` list of `web/src/components/tab_registry.tsx`, every id real, every WASTE_ITEMS id homed (tools/check_registry_ids.py:1-8). No flags.

## Fake and demo data

### sql_smoke.py — run every check on fake Snowflake data in DuckDB
- Renders with export_results, answers `pre:` SHOWs from fake tables, transpiles with sqlglot (tools/sql_smoke.py:1-10). Main: `run_smoke` (414), `build_fake_db` (373), `to_duckdb` (274).
- Flags (tools/sql_smoke.py:495-502): `--out` (`data/sql_smoke.md`), `--export DIR`, `--only`, `--lenient`, `--show ID`, `--windows` (90).

### Fake data follows Snowflake's rules — rules.py and derive.py
- `tests/fake_snowflake/derive.py` `finalize` (22) runs last in the fake account's `build()` (tests/fake_snowflake/data.py:165). It builds the dependent views from the base rows: query time parts, metered hours that cover query time, serverless daily, storage views, credit totals, attribution held within metering (95%), invoice compute and storage (storage usage = TB ÷ 30.4).
- `tests/fake_snowflake/rules.py` `RULES` (15): name → why, docs.snowflake.com link, and SQL returning the rows that break it (metering ties, the cloud-services 10% adjustment, attribution ≤ metered, invoice ties, error codes 630/604, `scheduled_from` values, search-optimization index types, and more). `violations` (222) skips views the database lacks.
- Tests: tests/test_fake_rules.py — the base account, the demo and every scenario, and a wrong unit is caught. A scenario that empties views on purpose (Standard edition) skips the rules reading them; `worst_case` keeps its storage feed 5 days behind, so `tables_fit_in_their_database` is its one known exception.

### build_demo_db.py — demo DuckDB files from the larger fake account
- tools/build_demo_db.py:1-14. Main: `build` (93), `build_all` (110), `coverage` (47), `report` (62).
- Flags (tools/build_demo_db.py:123-128): `--db`, `--scenario` (`full`, one scenario, or `all`), `--jobs` (1), `--list`, `--report`, `--windows` (90).

### dump_live_catalog.py — refresh tests/fake_snowflake/live_catalog.json from a live account
- Column names and types only, from `SNOWFLAKE.INFORMATION_SCHEMA.COLUMNS` and `DESCRIBE RESULT` of each SHOW; keeps old entries the role cannot see (tools/dump_live_catalog.py:1-8). No flags. Needs a live sign-in.

