# Fallbacks: when the role cannot read ACCOUNT_USAGE

When a check's `ACCOUNT_USAGE` view is unreadable, the export runs a second version of the check from `INFORMATION_SCHEMA` table functions, per-database views and `SHOW`, through "shims" (stand-ins that rebuild the view with the same columns). Privilege "gates" make sure a partial answer never reads as "nothing found". A separate setting, `sources:`, swaps the `SNOWFLAKE` views for your own copies.

Counts (from the files): 85 fallbacks in `app/queries/fallback/`, 80 of them `-- shim: yes` stubs, 5 hand-written; 52 shims in `app/queries/shims/`, 15 with `each:`, 18 with `show:`. Matches STATUS.md ("INFORMATION_SCHEMA fallbacks").

```mermaid
flowchart TD
    P[probe_visibility: unreadable sources] --> Q{check has a fallback<br/>and an INFORMATION_SCHEMA db?}
    Q -->|no| NA[not_assessed role_cannot_see]
    Q -->|yes| G{fallback_blocked?<br/>needs MONITOR USAGE / MANAGE GRANTS / APPLY ...}
    G -->|missing privilege| NA
    G -->|ok| F[run fallback SQL]
    S[run_shims once: SHOW -> bodies per item -> UNION joins] --> F
    QF[run_query_feed once: 28 x 6 h slices] --> F
    F -->|error| NA2[not_assessed: fallback failed too]
    F -->|rows| OK[ok / empty, source = information_schema, source_note]
```

## 1. When a fallback runs

- Selected fallbacks: those whose check has an unreadable source, or all with `--use-fallbacks` (tools/export_results.py:1100, 1104-1105).
- Per check: `(blocked or use_fallbacks) and qid in fallbacks and ctx["info_schema_db"]` (tools/export_results.py:1165).
- The entry gets `source = information_schema`, `source_reads`, `source_note` (the shim notes plus any lost hours or objects) and the `unreadable` list (tools/export_results.py:1168-1174, 1203-1205).
- Any fallback error reads `not_assessed` / `role_cannot_see` with "the INFORMATION_SCHEMA fallback failed too", never `empty` (tools/export_results.py:1190-1197).
- Which database: the session's current one, else the first from `SHOW TERSE DATABASES` that is not `SNOWFLAKE`; none means no fallback (tools/export_shared.py:27-42).

## 2. Shim stubs: the check's own SQL with views swapped

- A fallback file with `-- shim: yes` (e.g. app/queries/fallback/access_broad_grants.sql:1-2) is expanded by `expand_shims`: includes pasted in, each `SNOWFLAKE.ACCOUNT_USAGE.<VIEW>` outside strings and comments replaced by `__SHIM_<VIEW>__`; a view with no shim stops the run (tools/export_results.py:125-185).
- The generated header carries `shims:`, merged `reads:`, `fallback_note:` and `needs: MONITOR USAGE` if any shim needs it, plus the check's `pre:` (tools/export_results.py:175-185).
- Example: a check reading `SNOWFLAKE.ACCOUNT_USAGE.COPY_HISTORY` becomes `... FROM __SHIM_COPY_HISTORY__ ...`; at render time that token becomes the shim's literal rows or `(SELECT * FROM TABLE(RESULT_SCAN('<id>')))` (tools/export_results.py:263-269).
- Shim date range tokens: `__SHIM_6_MONTHS__` = 6 months back + 1 day, `__SHIM_14_DAYS__` = 14 days back (tools/export_results.py:127-131).

## 3. Shim headers

| Header | Meaning | Cite |
|---|---|---|
| `shim:` / `reads:` / `note:` | view rebuilt, source, what is lost | app/queries/shims/COPY_HISTORY.sql:1-4 |
| `columns:` | typed empty result when `each:` finds no objects | tools/export_shared.py:206-209, 459-461 |
| `each:` | run once per database / warehouse / role / database_role / policy | tools/export_shared.py:326-327, 388-390 |
| `show:` | a SHOW run first; body reads it via `__SHOW__` | app/queries/shims/AGGREGATION_POLICIES.sql:3; tools/export_shared.py:397-417 |
| `needs:` | privilege gate (section 5) | app/queries/shims/AGGREGATION_POLICIES.sql:4 |

## 4. `each:` and how the parts are joined (`run_shims`)

`run_shims` (tools/export_shared.py:369-471), all statements async through `run_all` (max 40 in flight, tools/export_shared.py:100-103):

1. Skip a shim whose `needs` the role lacks (tools/export_shared.py:382-385).
2. List items with `shim_items`: own STANDARD databases (not shared/app), warehouses, roles, database roles per database, or masking/row access/projection/aggregation policies; cached per kind (tools/export_shared.py:172).
3. Fill per item `__ITEM__`, `__ITEM_LITERAL__`, `__ITEM_NAME__`, `__ITEM_DB__`, `__ITEM_KIND__` (tools/export_shared.py:201-203).
4. Run all `show:` statements at once; bodies then read their SHOW with `RESULT_SCAN`, 50 per UNION statement (tools/export_shared.py:103-142, 198-203; tools/export_shared.py:330, 427-428).
5. Join each shim's parts 100 results per statement until one id is left; a failed join loses the whole shim (tools/export_shared.py:439-450).
6. A part that fails drops only that object; `shim_gaps` says e.g. "3 of 40 (database) could not be read: ..." and the check's `source_note` repeats it (tools/export_shared.py:467-469; tools/export_results.py:1172-1174).
7. Small results (<= 5,000 rows) are passed as literal `VALUES`, because Snowflake aborts with internal error 300010 when one statement reads table-function rows through a CTE used twice (tools/export_shared.py:218, 237-255; README.md:560-562).

Example (COPY_HISTORY, `each: database`): 3 databases -> 3 `LOAD_HISTORY` statements -> one UNION join -> one result id the COPY checks read; if database 2 fails: note "1 of 3 (database) could not be read" (logic from tools/export_shared.py:387-469; header app/queries/shims/COPY_HISTORY.sql:1-5).

## 5. Gates (privileges that make a fallback honest)

Not to be confused with `tools/gate.py`, the pre-commit check runner (tools/gate.py:1-13).

- **MONITOR USAGE:** the metering/storage table functions return no rows without it, not an error. Tested once: a `DATABASE_STORAGE_USAGE_HISTORY` count over 3 days > 0 (tools/export_shared.py:45-54). Recorded as manifest `monitor_usage` (tools/export_results.py:1296).
- **MANAGE GRANTS:** SHOW lists only objects the role holds a privilege on. `account_privileges` returns `{"ACCOUNTADMIN"}` if active, adds MANAGE GRANTS for SECURITYADMIN, plus account grants from `SHOW GRANTS ON ACCOUNT` to the session's roles (tools/export_shared.py:57-72). Manifest `manage_grants` (tools/export_results.py:1297).
- **APPLY MASKING / ROW ACCESS / PROJECTION / AGGREGATION POLICY:** for policy references (one shim, `needs:` lists all four; see `grep needs: app/queries/shims`).
- `fallback_blocked(head, ctx)`: any `needs` item missing and not ACCOUNTADMIN -> "role_cannot_see: the INFORMATION_SCHEMA fallback (...) needs ACCOUNTADMIN or the X privilege, and without it returns only part or nothing" (tools/export_shared.py:75-87).
- Example: role without MONITOR USAGE, check `sf_cost_*` with fallback reading METERING_DAILY_HISTORY shim (`needs: MONITOR USAGE`, app/queries/shims/METERING_DAILY_HISTORY.sql:3) -> fallback header gets `needs: MONITOR USAGE` -> `not_assessed`, never $0.

## 6. The shared query history feed

- One read of `INFORMATION_SCHEMA.QUERY_HISTORY` for all query fallbacks: 28 six-hour slices with one fixed end, the oldest clamped 5 minutes inside the 7-day limit (`-10075` minutes), all async (tools/export_shared.py:321-322, 334-366).
- Fallbacks read them via `__IS_QUERY_HISTORY_SCANS__` -> `UNION ALL` of `RESULT_SCAN`s; no slice at all -> render raises (tools/export_results.py:256-262).
- Missing slices -> note "N x 6 of the last 168 hours are missing" (tools/export_shared.py:258-264).
- Example: 2 slices time out -> 26 ids kept, note "12 of the last 168 hours are missing".
- A slice that hits the 10,000-row limit is not flagged, so busy accounts can undercount (README.md:568-569).

## 7. Your own copies (`sources:`)

- Settings `sources:` maps a SNOWFLAKE schema or one view to a copy; only plain or double-quoted identifiers pass, because the names are spliced into SQL (app/core/config.py:368-390).
- `apply_sources` swaps `SNOWFLAKE.<schema>.<view>`: the view's own entry first, then its schema's (app/core/config.py:393-409). Applied in `render`, `run_sql` and the probe (tools/export_results.py:273, 430, 729).
- Example (tests/test_sources.py:22-30): `{ACCOUNT_USAGE: MY_DB.AU, ACCOUNT_USAGE.QUERY_HISTORY: 'MY_DB.AUDIT."Q H"'}` -> `QUERY_HISTORY` -> `MY_DB.AUDIT."Q H"`, `TABLES` -> `MY_DB.AU.TABLES`, `ORGANIZATION_USAGE.RATE_SHEET_DAILY` unchanged, `QUERY_HISTORY_X` -> `MY_DB.AU.QUERY_HISTORY_X`.
- Refused (tests/test_sources.py:33-43): schema -> 3-part name, view -> 2-part name, `A.B; DROP TABLE X`, a key with a space, a list.
- The full export reads it from settings only; the kit takes `--source VIEW=COPY` only (tools/export_kit/run_export.py:1607-1609, 1621). Not yet run live (STATUS.md).

## 7b. When the fallback itself fails

- A role gap (a `fallback_blocked` reason, or `role_cannot_see`) reads `not_assessed` / `role_cannot_see`; a timeout or SQL fault reads `failed` with `cause` and `error_code` (tools/export_results.py:1190-1202). The kit does the same, adding `is_access_error` (tools/export_kit/run_export.py:1269, 1469).
- A skipped shim records why in `ctx["shim_errors"][view]`, so each check that needs it names the missing privilege (tools/export_kit/run_export.py:813).
- `info_schema_db` prefers a STANDARD-kind database, not a shared or imported one (tools/export_shared.py:27-42, copied into tools/export_kit/run_export.py:456).

## 8. What fallbacks cannot cover

22 coverable checks left out on purpose (spill, password age, IP lists, policy settings, revoked grants, Snowpipe loads), and views with no equivalent (access history, query attribution, tag references, table storage metrics, warehouse events, AI usage, org views) (README.md:555-558; STATUS.md).

## Issues found

- A shim's `MANAGE GRANTS` or `APPLY ... POLICY` need is not copied into the expanded fallback header; only MONITOR USAGE is (tools/export_results.py:181-182). The shim is still skipped and its reason kept in `shim_errors` (tools/export_shared.py:382-385), so render raises "the INFORMATION_SCHEMA stand-in for X did not run: role_cannot_see: ... needs ACCOUNTADMIN or the X privilege" (tools/export_results.py:265-267) and the check reads `not_assessed` / `role_cannot_see` naming the privilege (tools/export_results.py:1190-1197).
- No unit test calls `fallback_blocked`, `run_shims`, `expand_shims` or `run_query_feed` directly (grep over tests/ finds none); coverage comes from tests/test_sql_smoke.py:111-116, tests/test_load_results.py:160 and the live run in STATUS.md.
