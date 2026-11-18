# Export flow (tools/export_results.py)

One run signs in, works out prices and what the role can read, runs every check (or its INFORMATION_SCHEMA fallback) over the asked window (7/30/90 with `--all-windows`), and writes `findings/*.parquet`, `dims/`, `tags_src/`, `manifest.json` and `report.md` into a results folder that `tools/load_results.py` loads.

Entry: `python tools/export_results.py --out DIR [...]` -> `main` (tools/export_results.py:1578-1637) -> `run_export` (tools/export_results.py:1059-1379). The kit's `run_export.py` follows the same steps on one session (see processes/export-kit.md).

## Sequence

```mermaid
sequenceDiagram
    participant CLI as main()
    participant EX as run_export()
    participant SF as Snowflake session
    participant FS as results folder (.tmp)
    CLI->>EX: args, workers, include_today, mask kinds
    EX->>EX: cutoff, load_sources(), load_checks(), thresholds, window plan
    EX->>FS: create OUT.tmp/findings, dims
    EX->>SF: connect() (UTC, QUERY_TAG, statement timeout)
    EX->>SF: account_context(): account, region, prices (org billing views)
    EX->>SF: probe_visibility(): SELECT 1 ... LIMIT 0 per view, run each SHOW
    EX->>SF: detect_edition()
    EX->>SF: info_schema_db / MONITOR USAGE / account privileges (only if fallbacks exist)
    opt some check's views are unreadable (or --use-fallbacks)
        EX->>SF: run_query_feed(): 28 six-hour QUERY_HISTORY slices, async
        EX->>SF: run_shims(): SHOW + stand-in bodies + UNION joins, async
    end
    loop every check (1 or N worker sessions)
        alt deep check without --deep
            EX->>EX: not_assessed (deep_check)
        else edition too low
            EX->>EX: not_assessed (edition_too_low)
        else unreadable and a fallback exists
            EX->>SF: fallback SQL per window (reads shim results via literal rows / RESULT_SCAN)
        else unreadable, no fallback
            EX->>EX: not_assessed (role_cannot_see)
        else readable
            EX->>SF: pre SHOWs, then check SQL per window, LIMIT max_rows+1
        end
        EX->>FS: findings/<qid>.parquet
    end
    EX->>SF: tag_sources, dims
    EX->>FS: mask_folder(), manifest.json, report.md
    EX->>FS: rename OUT.tmp -> OUT
```

## Steps

1. **Parse flags.** `build_parser` (tools/export_results.py:1523-1553). `--statement-timeout` sets the module global used by `connect` (tools/export_results.py:1581). `--validate` branches to `run_validate` instead (tools/export_results.py:1582-1606).
2. **Pick the money cut-off ("as of").** `_cutoff`: with `include_today` the first day left out is tomorrow; else now minus 8 h (`LAG_HOURS`), as a date (tools/export_results.py:882-929). `main` reads `include_today` from settings (tools/export_results.py:874-879, 1621); the default setting is `True` (app/core/config.py:163).
   - Example (tests/test_export_show.py:136-142): now 21 Sep 12:00 UTC, include_today false -> `2026-09-21`; now 21 Sep 03:00, false -> `2026-09-20`; 03:00, true -> `2026-09-22`.
3. **Refuse an output inside the repo.** `datasource.inside_repo(out_dir)` (tools/export_results.py:1076-1077; app/core/datasource.py:36-38).
4. **Read `sources:`** (your own copies of the views) into `_SOURCES`; a bad `sources` key stops the run, any other settings error only warns (tools/export_results.py:962-974). See logic/fallbacks.md "Your own copies".
5. **Load checks, thresholds, window plan.** `load_checks` requires header `query_id` == file name (tools/export_results.py:102-111); `--only` must name real checks (tools/export_results.py:1080-1084). `window_plan`/`window_sources`/`window_aliases_map` (tools/common.py:22-44).
   - Default is one window: `single_window_plan` keeps only the labels the asked days fill, so `--windows 30` runs `(30,30)` once, aliases 90 to it, and the 7-day label reads "not in this export" (tools/common.py:27-30; tools/export_results.py:1089). `--all-windows` runs every label.
   - A standard export leaves out the `tier: deep` checks; `--deep`, or naming checks with `--only`, runs them (tools/export_results.py:1085-1087).
   - Example with `--all-windows` (tools/common.py:22-24): `--windows 30` -> plan `[(7,7),(30,30),(90,30)]`; sources run `(7,7)` and `(30,30)`; alias `90 -> 30`, so the 90-day label reuses the 30-day rows.
6. **Work in `OUT.tmp`.** Created fresh with `findings/`, `dims/` and `run.json` (cut-off, window, deep, check count) (tools/export_results.py:1093-1101). Each finished check appends its entry to `progress.jsonl` (tools/export_results.py:1288-1292). `--resume` reuses a stopped run's `OUT.tmp`: ok, empty and not-assessed checks are kept as they were, failed or timed-out ones run again, and the run's own cut-off, window and deep setting apply (tools/export_results.py:886-923, 1198-1199, 1609-1616); renamed to `OUT` only at the end; `finish_folder` retries the rename, then copies (tools/export_results.py:1376-1378, 1046-1056), so a failed run never leaves a half folder under the final name.
7. **Connect.** `_load_env` reads the 9 `SNOWFLAKE_*` keys from the environment, then `.env` at the repo root; `SNOWFLAKE_ACCOUNT` and `SNOWFLAKE_USER` are required (tools/export_results.py:53-57, 289-300). `connect`: key file > password > browser (`externalbrowser`, with stored temporary credential); session `TIMEZONE=UTC`, `QUERY_TAG=query_source()`, `STATEMENT_TIMEOUT_IN_SECONDS` (tools/export_results.py:307-332). Any sign-in error becomes one line with a fix via `explain_connection_error` (tools/export_results.py:454-484, 1129-1132).
8. **Account context and prices.** `account_context` reads `CURRENT_ACCOUNT/REGION/ACCOUNT_NAME/ORGANIZATION_NAME`, derives cloud from region, and fills the three prices (tools/export_results.py:519-581). Its failure is treated as a session problem (tools/export_results.py:1134-1144). Price order: logic/pricing.md.
9. **Probe what the role can read.** `probe_visibility`: `SELECT 1 FROM SNOWFLAKE.<schema>.<view> LIMIT 0` for every source schema in `_VIEW_SCHEMAS`, every check `pre:` SHOW run unfetched, and a warehouse gap count (billed in 30 days vs `SHOW WAREHOUSES`) (tools/export_results.py:644-760). Probes go out at once with `execute_async` (`_probe_all`, tools/export_results.py:675-712); each SHOW's query id is kept so it runs once per export (`_SHOW_IDS`, tools/export_results.py:350-352, 393-401); external, dynamic and Iceberg `SHOW ... IN ACCOUNT` run per schema that `ACCOUNT_USAGE.TABLES` says holds one, up to 500 schemas (`split_shows`, tools/export_results.py:355-390).
10. **Edition.** `detect_edition`: `ORGANIZATION_USAGE.ACCOUNTS`, else "ENTERPRISE" (meaning at least) from feature evidence, else unknown (tools/export_results.py:486-516). A missing feature never proves Standard.
11. **Fallback prerequisites** (only when the selected checks have fallbacks): `info_schema_db`, `has_monitor_usage`, `account_privileges` (tools/export_results.py:1149-1151). Fallbacks to run = those whose check has an unreadable source, or all with `--use-fallbacks` (tools/export_results.py:1152-1153).
12. **Shared fallback inputs, once.** `run_query_feed` when any fallback reads the query feed (tools/export_results.py:1159-1160; tools/export_shared.py:334-366); `run_shims` for the stand-ins those fallbacks read (tools/export_results.py:1161-1165; tools/export_shared.py:369-471). Details: logic/fallbacks.md.
13. **Run each check** (`run_one`, tools/export_results.py:1191-1294), in this order of decisions:
    - a `tier: deep` check without `--deep` -> `not_assessed`, `deep_check`, not run (tools/export_results.py:1200-1206);
    - edition below Enterprise and the check needs it -> `not_assessed`, `edition_too_low`, not run (tools/export_results.py:1196-1197, 1207-1215);
    - a source is unreadable (or `--use-fallbacks`) and a fallback exists -> run the fallback; any failure -> `not_assessed` `role_cannot_see`, never "empty" (tools/export_results.py:1217-1257);
    - a source is unreadable, no fallback -> `not_assessed` with each unreadable source and its error (tools/export_results.py:1258-1267);
    - else run it; an exception -> `failed` with `error_code` and `cause` from `reasons.classify_error` (tools/export_results.py:1268-1286).
14. **Per window.** `_run_check`: reuse each `pre:` SHOW's result id (`show_id`), swap each shared block for `RESULT_SCAN` reads of its CTEs, run once per export (`cache_blocks`, tools/export_results.py:778-832; real connection only), render, pin `LAST_QUERY_ID()` to the SHOW's own query id, run with `LIMIT max_rows+1`, cut to `max_rows` and record the window as truncated, overwrite `window_days` with the label, blank unflagged waste (tools/export_results.py:835-851, 404-426; tools/common.py:72-89).
15. **Render.** `render`: paste `__INCLUDE_x__` from `app/queries/common/`, fill `:params` (header defaults overridden by `config/thresholds.yml`, `params_for` tools/export_results.py:204-211) and `:period_days`, the `__AS_OF_DATE__`/price/account placeholders, the query feed and shim results; leftover params raise; finally `apply_sources` (tools/export_results.py:231-274).
16. **Read-only guard.** Every statement passes `assert_read_only`: one `SELECT`/`WITH`/`SHOW`, no `;` outside string literals (tools/export_results.py:277-282); `run_sql` applies it on every call (tools/export_results.py:430-442).
17. **Normalise.** Lower-case column names (except `access_grants_inventory.grantee` -> `GRANTEE`), NUMBER -> int64/float64 (tools/export_results.py:335, 441; tools/export_shared.py:267-277).
18. **Workers.** `--workers N` (default 4, or 1 with browser sign-in: `default_workers` tools/export_results.py:444-451) gives each thread its own session, because a SHOW pre-step and its RESULT_SCAN must share one (tools/export_results.py:1175-1189, 1296-1303).
19. **Tag sources and dims** on the main session after all checks; failures only warn (tools/export_results.py:1311-1335; `_run_source` 854-871).
20. **Manifest.** Dates (`as_of_date`, `last_complete_day`, `export_date`, `lag_hours`), visibility, sources, edition, timeout, `deep`, `monitor_usage`, `manage_grants`, windows/coverage/aliases, account, pricing with sources and `rate_basis`, `max_rows`, `masked`, per-check findings, dims, tag sources (tools/export_results.py:1340-1370).
21. **Mask, then write.** `app_masking.mask_folder` runs on the parquet files and the manifest before `manifest.json` and `report.md` are written, so no real name stays in the folder when masking is on (tools/export_results.py:1371-1375). Kinds: `--mask`, else `privacy.mask_fields` (tools/export_results.py:1569-1576).
22. **report.md.** Failed first, then not assessed, then all-NOT_ASSESSED rows, then the rest; header has price, edition, timeout, copies read, role visibility (tools/export_results.py:1012-1043, 932-959).
23. **Timings.** `lap()` records seconds per phase (sign-in, account and rates, visibility probes, edition and fallbacks, checks, tag sources, dims), plus worker sign-ins, in `manifest.timings` with the worker count and wall time (tools/export_results.py:1105-1113, 1366-1369). report.md's Timings section shows them, how busy the workers were, the checks that timed out and the 20 slowest (tools/export_results.py:977-1009).
24. **Exit codes.** 2 = config error (`ExportConfigError`), 1 = connection error, 0 = done; prints the next command (tools/export_results.py:1623-1637).

There is **no zip step** in `export_results.py`; only the kit zips its output (`--no-zip` to skip, tools/export_kit/run_export.py:1643-1645). README says "zip the folder to move it" (README.md:860).

## Statuses written per check

| status | when | cite |
|---|---|---|
| `ok` / `empty` | ran; rows / no rows | tools/export_results.py:1276-1279 |
| `not_assessed` + `deep_check` | deep check, export without `--deep` | tools/export_results.py:1200-1206 |
| `not_assessed` + `edition_too_low` | edition below Enterprise | tools/export_results.py:1207-1215 |
| `not_assessed` + `role_cannot_see` | source unreadable and no (working) fallback | tools/export_results.py:1242-1267 |
| `failed` | SQL error, timeout, view missing | tools/export_results.py:1280-1284 |

`--validate` instead runs every check and dim with `LIMIT 0` and writes `validate.json`/`validate.md`, grouping unreadable checks by cause with the GRANT for each; exits 1 only on real SQL errors (tools/export_results.py:1395-1517, 1605-1606).
