# Run locally

How a user goes from an unzipped folder to the app at `http://127.0.0.1:8010/`: install, sign-in, grants, export, load, start.

```mermaid
flowchart TD
  A[python start.py] --> B{system Python >= 3.11?}
  B -- no --> X[exit 2: use py -3.12 / python3.12]
  B -- yes --> C[make .venv, pip install -r requirements.txt<br/>only when its sha256 changes]
  C --> D[re-run start.py inside .venv]
  D --> E{data already loaded<br/>and no --refresh?}
  E -- yes --> S[python -m app.api]
  E -- no --> F[ask account, user, role, warehouse, .p8 → .env]
  F --> G[check sign-in: SELECT CURRENT_ROLE, CURRENT_WAREHOUSE]
  G -- fails --> F
  G -- ok --> H[tools/first_run.py --windows 7]
  H --> H1[step 1: tools/export_results.py --out data_dir/results/STAMP]
  H1 --> H2[step 2: tools/load_results.py STAMP → audit.duckdb]
  H2 --> I[keep newest 2 results folders]
  I --> S
  S --> T[browser opens http://127.0.0.1:PORT/]
```

## Entry points

| Command | What it does | Default days | Source |
|---|---|---|---|
| `python start.py` | venv + .env + sign-in check + export + load + app | 7 | start.py:4-13, 54 |
| `python tools/first_run.py` | export + load (no venv, no prompt, no app) | export's own default, 30 | tools/first_run.py:4-13, 139-158; tools/export_results.py:1544 |
| `python tools/export_results.py --out DIR` | export only | 30 | tools/export_results.py:1541-1571 |
| `python tools/load_results.py [DIR or .zip]` | load only (newest export if none given) | – | tools/load_results.py:718-813 |
| `python -m app.api` | start FastAPI on 127.0.0.1:8010 | – | app/api/__main__.py:28-38 |

## 1. Install

- Python 3.11+ (tested on 3.12); pandas 3 does not install on 3.10 (README.md:76).
- `start.py` is stdlib only, runs on the system Python, refuses < 3.11 with exit 2 (start.py:13, 369-370, 373-375).
- It makes `.venv` (rebuilt if pip is missing or Python < 3.11) and installs `requirements.txt` only when the file's sha256 differs from `.venv/requirements.sha256` (start.py:72-95).
  - Example: edit `requirements.txt` → next `python start.py` prints "Installing packages (a few minutes the first time) ..." again; unchanged → skipped (start.py:88-91).
- By hand: `py -3.12 -m venv .venv`, activate, `python -m pip install -r requirements.txt`, `copy .env.example .env` (README.md:339-364).
- Runtime packages: duckdb 1.5.1, snowflake-connector-python >=3.12,<5, sqlglot, pyarrow, pyyaml, pandas 3.0.3, fastapi, uvicorn, httpx (requirements.txt:1-9).
- Node is not needed: the built UI is committed in `app/web/dist` (README.md:91; app/api/app.py:1490-1497).

## 2. Key pair and sign-in

- Make the key: `openssl genrsa 2048 | openssl pkcs8 -topk8 -inform PEM -out rsa_key.p8 -nocrypt` then `openssl rsa -in rsa_key.p8 -pubout -out rsa_key.pub` (README.md:98-101). Encrypted variant `-v2 des3` + `SNOWFLAKE_PRIVATE_KEY_PASSPHRASE` (README.md:103-109).
- Paste the public key (no BEGIN/END lines, no line breaks) into `CREATE USER ... RSA_PUBLIC_KEY` or `ALTER USER ... SET RSA_PUBLIC_KEY` (README.md:113-115).
- Sign-in choice, first match wins (tools/export_results.py:309-334):
  1. `SNOWFLAKE_PRIVATE_KEY_FILE` (+ passphrase) → key pair.
  2. `SNOWFLAKE_PASSWORD` → password.
  3. neither → `SNOWFLAKE_AUTHENTICATOR` or `externalbrowser`, with a cached temporary credential.
- Browser sign-in forces 1 worker, else 4 (tools/export_results.py:62, 447-454).
  - Example: `.env` with only ACCOUNT and USER → `--workers` default 1; with a `.p8` → 4.
- Where values come from: environment first, then the first matching line of `.env` per key; `SNOWFLAKE_ACCOUNT` and `SNOWFLAKE_USER` are required, else exit 2 "missing ..." (tools/export_results.py:54-58, 292-303).
- `start.py` prompts in this order: account, user, role, warehouse, key file; a blank key means browser (start.py:38-45, 130-164).
  - Account cleanup: `https://myorg-myacct.snowflakecomputing.com/` → `myorg-myacct` (start.py:124-127).
  - A key path that is not a file is asked again (start.py:140-142).
  - An encrypted key (text `ENCRYPTED` in the first 200 chars) → passphrase asked each run, kept in memory only (start.py:167-177).
- Sign-in check: connects and runs `SELECT CURRENT_ROLE(), CURRENT_WAREHOUSE()`; no warehouse → error; ok prints `Signed in: role R, warehouse W.` (start.py:180-194). On failure it asks "Enter the sign-in details again? [Y/n]" (start.py:307-313).
- `tools/first_run.py` never takes a credential flag; it asserts no option contains token/password/secret/credential (tools/first_run.py:15-19, 53-55, 112-118; tests/test_first_run.py:192-217).

## 3. Grants (read-only role)

```mermaid
flowchart LR
  AA[ACCOUNTADMIN] -->|CREATE ROLE / USER| R[AUDIT_ROLE]
  R --> U[AUDIT_USER<br/>TYPE=SERVICE, RSA key]
  AA -->|IMPORTED PRIVILEGES on SNOWFLAKE<br/>or 4 *_VIEWER db roles| R
  AA -->|MONITOR USAGE, MONITOR EXECUTION,<br/>APPLY AUTH/PASSWORD POLICY| R
  AA -->|app roles TRUST_CENTER / BUDGET /<br/>DATA_QUALITY_MONITORING _VIEWER| R
  W[AUDIT_WH XSMALL<br/>auto-suspend 60] -->|USAGE| R
  O[optional: ORGANIZATION_BILLING_VIEWER,<br/>ORGANIZATION_USAGE_VIEWER] -.-> R
```

- The script lives once, in README "The grant script" (README.md:203-275); `tools/make_export_kit.py` copies it into `tools/export_kit/grants.sql` so the two never differ (tools/make_export_kit.py:112-132).
- Who runs what: `USERADMIN` creates role/user, `SECURITYADMIN` grants the role, `ACCOUNTADMIN` grants `IMPORTED PRIVILEGES` and the viewer roles, `SYSADMIN` the warehouse (README.md:165-173).
- Any role works; what it cannot read shows as "the role can't see it", never zero (README.md:52-53, 279-281).
- Without `IMPORTED PRIVILEGES`, the four database roles open 258 of 313 checks (278 with an org role); the 10 task checks need `TASK_VERSIONS` which none of the four opens (README.md:219-220, 288, 293).
- No bulk `MONITOR` on warehouses or resource monitors exists; grant per object (README.md:320-323).
- Check a role before a run: `USE ROLE AUDIT_ROLE; USE WAREHOUSE AUDIT_WH; SELECT COUNT(*) FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY;` (README.md:188-194).
- Dry run, nothing exported: `python tools/export_results.py --out <folder outside the repo> --windows 7 --validate` → `validate.md`; exit 1 only on a real SQL error (README.md:451-461; tools/export_results.py:1600-1624).
  - Expected line: `validated N statements: A ok, B not readable by this role or account, C SQL errors`, then one GRANT line per cause (tools/export_results.py:1614-1619).

## 4. Export

- `first_run.py` makes `<data dir>/results/<UTC stamp>` such as `results/20260929T101500Z` (tools/first_run.py:126-133; app/core/datasource.py:45-49).
- Data dir: `AUDIT_DATA_DIR`, else Windows `%LOCALAPPDATA%\snowflake-audit`, macOS `~/Library/Application Support/snowflake-audit`, Linux `$XDG_DATA_HOME` or `~/.local/share/snowflake-audit` (app/core/datasource.py:16-33; README.md:603-609).
- An `--out` inside the repo is refused: exit 2 "is inside the repository; choose a folder outside it" (tools/export_results.py:1086-1087, 1423; app/core/datasource.py:36-38).
- Every statement must be one `SELECT`/`WITH`/`SHOW` or it is refused (tools/export_results.py:280-285).
- Session: `TIMEZONE=UTC`, `QUERY_TAG` from settings `query_source`, `STATEMENT_TIMEOUT_IN_SECONDS` 300 default (5 minutes; `--statement-timeout SECONDS` on the export, `--timeout-minutes` on start.py and first_run.py) (tools/export_results.py:61, 319-320, 1556).
- Expected output: one line per check, `[12/307] check_id: ok, 34 rows, 1.2s` (README.md:446; tools/export_results.py:1574-1583), then `wrote <folder>: N empty, N ok, ...` and `next: python tools/load_results.py <folder> --db PATH` (tools/export_results.py:1647-1654).
- Exit codes: 2 config error, 1 connection error, 0 ok (tools/export_results.py:1641-1655); `first_run.py` passes the first failing step's code on, 130 = interrupted (tools/first_run.py:21-22, 228-233).
- Prices: CLI flag → `RATE_SHEET_DAILY` → 90-day `USAGE_IN_CURRENCY_DAILY` rate → `config/settings.yml` 3.00 / 2.00 (README.md:503-511).
  - Example: `python tools/first_run.py --credit-price 3.0 --storage-price 23` (README.md:513-515).
- Main options: `--windows`, `--standard` (deep is the default), `--all-windows`, `--max-rows` (50,000), `--statement-timeout` (code default 300; README's table still says 900), `--workers` (4), `--only`, `--mask`, `--mask-salt`, `--use-fallbacks`, `--validate` (README.md:467-478).

## 5. Load

- `tools/load_results.py <folder or .zip>` builds `audit.duckdb` in the data dir; no arg = newest export (tools/load_results.py:726-730, 741).
- `--db` must be outside the repo or a `.duckdb` under the git-ignored `data/` (tools/load_results.py:70-75, 744-750).
- Loading into the data dir writes the `current_db.txt` pointer so `python -m app.api` opens it (tools/load_results.py:764-767; app/core/datasource.py:73-97).
- It builds the `tags.*` tables from `tags_src/*.parquet` via `tools/build_tags.py` (tools/load_results.py:387-429; tools/build_tags.py:1-13).
- Expected output: `loaded N finding(s) into <db>`, lists of failed / not run / capped checks, then `Run the app against this data:  python -m app.api` (tools/load_results.py:769-813).
- On Windows the load cannot replace `audit.duckdb` while the app holds it; `start.py` stops early with "The app is still open on the loaded data" only when opening the file fails on a lock. A file this DuckDB cannot read (another version, cut short) is renamed to `audit.duckdb.unreadable` and the load builds a new one (README.md:421-422; start.py:202-221).
- `python start.py --resume` resumes the latest stopped export (`results/<stamp>.tmp` with a `run.json`) and lists the others; `--resume <stamp>` names one. `first_run.py --resume <stamp>` passes `--resume` to the export, which finishes into `results/<stamp>` and loads it (start.py:261-292, 316; tools/first_run.py:215-221). Stopped exports are removed only after an export finishes.
- `python start.py --rerun` copies the latest finished export into a new `<stamp>.tmp`, keeps its finished checks, and reruns the failed, timed-out and missing ones with that export's window, deep setting and cut-off; `--rerun ID ...` reruns the named checks instead (start.py:62, 293-341, 364).

## 6. Start the app

- `python -m app.api` binds `AUDIT_API_HOST` (127.0.0.1) and `AUDIT_API_PORT` (8010, or `--port`), prints `database: <path>` then `open http://127.0.0.1:8010`, warms the findings list for each window in a thread (app/api/__main__.py:15-38).
- Which DB opens, first match wins: `AUDIT_DB` → `current_db.txt` pointer → `<data dir>/audit.duckdb` (app/core/data.py:103-112).
  - Example: after `load_results.py` into the data dir and no `AUDIT_DB`, the pointer names that file.
- `start.py` picks 8010 (or `--port`) or the next free of 50 ports by binding, and opens the browser when the port answers (start.py:228-247, 343-348).
- `GET /` serves `app/web/dist/index.html` with the brand injected; any non-file path falls back to index.html; no build → 404 "The UI is not built. Run: cd web && npm ci && npm run build" (app/api/app.py:1447-1497).

## 7. Later runs

- `python start.py` with data present opens the app without exporting (start.py:335-342).
- `python start.py --refresh` exports again; `--windows 30|90` for more days (README.md:54-55; start.py:54-55).
- Refresh in the app (`POST /api/refresh`): export + load into a new `audit-<stamp>.duckdb`, switch `AUDIT_DB` and the pointer, delete older DB files and keep the newest two results folders (app/api/refresh.py:32-103).
  - It re-passes only CLI-typed prices from the newest manifest; invoice prices are read again (app/api/refresh.py:49-66).
  - Example (test): three old result stamps + one new → 2 folders remain, the oldest is gone (tests/test_refresh.py:21-55).
- After a successful `start.py` export, the same keep-two rule runs and `*.tmp` folders are dropped (start.py:250-258, 326-327).

## Not defined

- No automated install for Windows services, Docker or a hosted server: the app is a local process only (inferred from start.py:347-348 and app/api/__main__.py:31-38; no Dockerfile in the repo).
- No test covers `start.py` itself (no test file imports it; checked tests/*.py).
