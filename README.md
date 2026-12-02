# Crosshire

A read-only audit of a Snowflake account. It shows where the credits and dollars go, what looks
wasted, and how warehouses, queries, tasks, loading, storage, AI and access are set up.

For the short tour (five pages, demo data), open [README.html](README.html); for every major screen, [README-detailed.html](README-detailed.html).

It runs SQL checks on `SNOWFLAKE.ACCOUNT_USAGE` (and `ORGANIZATION_USAGE`, where you can read
it) through one small warehouse. The results are saved in a local DuckDB file, and a web app on
your own machine shows them. The audit writes nothing to Snowflake: the checks are `SELECT`, `WITH`
and `SHOW` only. Only the export (and Refresh in the app) queries Snowflake; browsing the app does
not. You can also [run the app inside Snowflake](#run-inside-snowflake), which is optional and is the
only step that creates objects there.

**Docs:** [Overview](docs/overview.html) (what it does, for business and management) ·
[Technical](docs/technical.html) (architecture, data model, money rules, deploy and access, for
engineers). Open the files in a browser; on GitHub, download them first.

The checks have run on one small live trial account, and every check on the demo account, with
its figures recomputed from the source views. Each still says "needs confirmation" in its
confidence note until it has run on a busy account. The test queries ("Check the numbers
yourself") let you check the figures on your own account.

**Contents:** [Quick start](#quick-start) · [Which way to run it](#which-way-to-run-it) · [Where the data goes](#where-the-data-goes) · [What you need](#what-you-need) · [Make the key pair](#make-the-key-pair) ·
[Sign in through the browser (SSO)](#sign-in-through-the-browser-sso) · [Roles and privileges](#roles-and-privileges) · [Set up once](#set-up-once) · [Run](#run) ·
[Run inside Snowflake](#run-inside-snowflake) ·
[Update to a new version](#update-to-a-new-version) · [What the app shows](#what-the-app-shows) ·
[What the numbers mean](#what-the-numbers-mean) · [What it checks](#what-it-checks) ·
[Settings](#settings) · [Export only, or load only](#export-only-or-load-only) ·
[Masking names](#masking-names) · [If something fails](#if-something-fails) ·
[Repository](#repository) · [Tests](#tests)

## Quick start

1. Install Python 3.11 or newer from <https://www.python.org/downloads/>.
2. Download the ZIP from GitHub (the green **Code** button, then **Download ZIP**) and unzip it.
3. Open a terminal in the unzipped folder (the one with `README.md`) and run:

   ```
   python start.py
   ```

   If `python` is an older version on Windows, run `py -3.12 start.py`; on macOS and Linux, run
   `python3 start.py`.
4. Answer the questions: account (`orgname-account_name`), user, role and warehouse. Leave the role
   and warehouse blank to use your defaults. For the private key, give the path to your `.p8` file
   (see "Make the key pair"), or leave it blank to sign in through the browser. It checks the
   sign-in first, in seconds, and asks again if it fails.
5. Wait for the export. It takes 30 days of history, the app's own window (`--windows 7` is faster); a busy account takes
   longer, and the terminal shows one line per check as it goes. The app then opens in your browser.

It runs only `SELECT`, `WITH` and `SHOW`, so nothing in Snowflake changes, and the results stay on
your machine. Any role works: whatever it can't read shows as "the role can't see it", never as
zero. It exports 30 days, the app's own window. To get fresh data later, run `python start.py --refresh`; add
`--windows 90` for more days or `--windows 7` for a faster first look (the views show only what was exported). Every run includes the deep access and
data-governance checks (role hierarchy, tags, lineage, who reads what); `--standard` leaves them out, `--lite` runs
only the core checks, and `--area performance` (or several, `--area performance,cost`) runs one part. Add
`--timeout-minutes 15` on a busy account where some checks time out. If an export stops part way,
`python start.py --resume` carries on from the last finished check, and `--rerun` runs only the
checks that failed or timed out. The answers are saved in
`.env` in the folder; edit or delete it to change them.

Start on Overview, then Fix these first; How it works (left rail) explains any number. The sections
below are the same steps by hand, and what each grant opens.

## Which way to run it

All three run the same checks, write the same results and open the same app.

| Way | Use it when | Commands |
|---|---|---|
| **`start.py`** (easiest) | You want one command. It makes `.venv`, installs the packages, asks for the sign-in details once, exports, loads and opens the app. | `python start.py` |
| **`first_run.py`** | You set up `.venv` and `.env` yourself ("Set up once"), or run it from a script: it never asks a question. It exports and loads; you open the app. | `python tools/first_run.py`<br>`python -m app.api` |
| **Export, then load** | The export runs on one machine and the app on another, or you want every export option. | `python tools/export_results.py --out <folder>`<br>`python tools/load_results.py <folder>`<br>`python -m app.api` |

What each one needs for the usual jobs:

| Job | `start.py` | `first_run.py` | Export, then load |
|---|---|---|---|
| First run, 30 days | `python start.py` | `python tools/first_run.py` | `python tools/export_results.py --out <folder>`, then `python tools/load_results.py <folder>` |
| Open the data already loaded | `python start.py` | `python -m app.api` | `python -m app.api` |
| **New export: newer data or new checks** | `python start.py --refresh` | `python tools/first_run.py` | export to a new folder, then load it |
| Names masked | add `--mask all` | add `--mask all` | add `--mask all` to the export |
| 90 days | add `--windows 90` | add `--windows 90` | add `--windows 90` to the export |
| ACCESS_HISTORY and QUERY_HISTORY read once, not per check | add `--access-history shared` | add `--access-history shared` | add `--access-history shared` to the export |
| Only the failed checks and the checks new since the last export | `python start.py --rerun` | – | – |
| Carry on a stopped export | `python start.py --resume` | `--resume <stamp>` | `--resume` on the export, with the same `--out` |

- **Stop the app first** (Ctrl+C in its terminal): on Windows the load cannot replace the database while
  the app has it open. Refresh in the app does not have this problem.
- **After an update, use a full new export** (`--refresh`). `--rerun` adds new checks to the last export but
  keeps that export's dates and days, and does not run a check again because its SQL changed.
- **A masked export** cannot be resumed or added to with `--rerun`: its tokens belong to that one run.
- `first_run.py` and the export-and-load steps run in the virtual environment (`.venv\Scripts\Activate.ps1`
  on Windows, `source .venv/bin/activate` elsewhere); `start.py` finds it by itself.

## Where the data goes

- **Snowflake:** the export runs read-only queries there, tagged with `query_source` as the
  `QUERY_TAG` and `brand.name` as the client name, so they are easy to find in `QUERY_HISTORY`. The
  connector also makes its usual certificate (OCSP) checks and sends its client telemetry to Snowflake.
- **Your machine:** the results and `audit.duckdb` stay here. The app listens on `127.0.0.1` only,
  and the page calls only its own `/api`. Nothing loads from a CDN, and the app has no tracking.
- **Streamlit in Snowflake**, only if you deploy it: the code and the DuckDB file go to your stage.
  Keys and `.env` are not uploaded, and Streamlit's usage stats are off.

## What you need

- **Python 3.11 or newer** (tested on 3.12). pandas 3 does not install on 3.10.
- **A Snowflake account** and a role that can read `SNOWFLAKE.ACCOUNT_USAGE` (see below).
- **A small warehouse** for the role. The export runs 4 checks at once, each on its own session
  (`--workers N` on `tools/export_results.py`; `--workers 1` runs them one by one).
- **A way to sign in.** A key pair (`SNOWFLAKE_PRIVATE_KEY_FILE`) is best; see "Make the key pair".
  `SNOWFLAKE_PASSWORD` works too. With neither set, the export signs in through the browser, which
  can ask once per session, so the export then runs one check at a time.

At the start the export probes every view and SHOW command the checks use. A check whose source the
role cannot read is not run and reads "the role can't see it" in the app, never as clean. A check
that needs a higher edition than yours reads "needs a higher Snowflake edition" (no grant changes
that). A check that fails on its own leaves the rest running. The probe also compares the warehouses
that billed with the ones `SHOW WAREHOUSES` lists, and `report.md` and the Coverage page say how many
the role cannot see.

Node is not needed: the built UI is in the repo (`app/web/dist`). Its source is in `web/`.

## Make the key pair

The export signs in with a key pair, so no password is stored. In a terminal (macOS and Linux have
`openssl`; on Windows use Git Bash, WSL, or the OpenSSL that ships with Git for Windows):

```
openssl genrsa 2048 | openssl pkcs8 -topk8 -inform PEM -out rsa_key.p8 -nocrypt
openssl rsa -in rsa_key.p8 -pubout -out rsa_key.pub
```

To protect the private key with a passphrase, drop `-nocrypt` and use `-v2 des3` instead:

```
openssl genrsa 2048 | openssl pkcs8 -topk8 -v2 des3 -inform PEM -out rsa_key.p8
```

Then set `SNOWFLAKE_PRIVATE_KEY_PASSPHRASE` in `.env`.

- `rsa_key.p8` is the private key. Keep it outside the repo, and set `SNOWFLAKE_PRIVATE_KEY_FILE` to
  its full path. Never share it.
- `rsa_key.pub` is the public key. Open it and copy the text between the `-----BEGIN PUBLIC KEY-----`
  and `-----END PUBLIC KEY-----` lines, without those two lines and without line breaks. Paste it
  into the `CREATE USER` statement below (or run `ALTER USER AUDIT_USER SET RSA_PUBLIC_KEY='...'`).

## Sign in through the browser (SSO)

To run the audit as yourself, with your own login and SSO, leave out the key and the password.
You need Python 3.11 or newer and nothing else: `start.py` makes `.venv` and runs
`pip install -r requirements.txt` (the Snowflake connector, DuckDB, pandas, FastAPI) on the first run.

From the unzipped folder (30 days by default):

```
python start.py            # first run; leave the private key blank
python start.py --refresh  # later, for fresh data
```

Or by hand, with these lines in `.env` and the steps in [Set up once](#set-up-once) and [Run](#run):

```
SNOWFLAKE_ACCOUNT=<orgname>-<account_name>
SNOWFLAKE_USER=<your login name>
SNOWFLAKE_ROLE=<a role you hold>
SNOWFLAKE_WAREHOUSE=<a warehouse that role can use>
# only behind PrivateLink, where the network policy blocks the public address:
# SNOWFLAKE_HOST=<orgname>-<account_name>.privatelink.snowflakecomputing.com
```

```
python -m pip install -r requirements.txt
python tools/first_run.py --windows 30
python -m app.api
```

- The export opens a browser tab for you to sign in (`authenticator="externalbrowser"`).
- Each new session asks you to sign in again, so the export runs one check at a time by default.
  For more at once, `python start.py --windows 30 --workers 4`: the sessions sign in one after
  another, one browser tab each (setup plus 4).
- Large account: each statement stops after 5 minutes by default; `--timeout-minutes 10` (or 15)
  gives heavy checks longer.
- Lite, standard or deep, and the other flags: see [Lite, standard or deep](#lite-standard-or-deep) under Run.
- To sign in once per run, an admin runs `ALTER ACCOUNT SET ALLOW_ID_TOKEN = TRUE;` once. The
  connector then keeps the token in the operating system's keystore.
- `SNOWFLAKE_AUTHENTICATOR` picks another authenticator; the default is `externalbrowser`.

## Roles and privileges

The export signs in with one role, and that role decides what you see. Everything below is
read-only: nothing lets the role change data, warehouses or settings.

### Who sets it up, and who runs it

Any role works: the export reads what that role can see. For the full picture, an admin makes one
read-only role for the audit (here `AUDIT_ROLE`), and whoever runs the audit uses it.

| Step | Who can do it |
|---|---|
| Create the role and, if wanted, a service user | `USERADMIN`, or any role with `CREATE ROLE` and `CREATE USER` |
| Grant the role to users | `SECURITYADMIN`, or the role's owner |
| Grant `IMPORTED PRIVILEGES` on the `SNOWFLAKE` database, the `SNOWFLAKE.*_VIEWER` roles and the account-level grants | `ACCOUNTADMIN` |
| Create the small warehouse, or grant `USAGE` on one | `SYSADMIN`, or the warehouse's owner |

The simplest is one `ACCOUNTADMIN` running the grant script below. Then the audit runs as one of
these:

- **A person, signing in through the browser.** Grant the role to them; they sign in with their own user,
  leave the private key out and use `AUDIT_ROLE` as the role:

  ```sql
  GRANT ROLE AUDIT_ROLE TO USER <their user>;
  ```

- **A service user with a key pair**, for runs without a person (the `AUDIT_USER` in the script).
  The run uses `AUDIT_USER`, `AUDIT_ROLE` and the path to its `.p8` key.

To check the role before a run, in a worksheet as a user who holds it:

```sql
USE ROLE AUDIT_ROLE;
USE WAREHOUSE AUDIT_WH;
SELECT COUNT(*) FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY;  -- an error means a grant is missing
```

### The grant script

Run this once as `ACCOUNTADMIN` (or a role that can create roles and grant on the account). The
export kit ships the same script as `grants.sql`. Near the end, uncomment what applies: the MONITOR
lines need your warehouse and monitor names, and the organization lines need access to org billing
(without them, dollars use the list price in settings).

```sql
CREATE ROLE IF NOT EXISTS AUDIT_ROLE;

-- The user the export signs in as, with its public key. AUDIT_ROLE is not an admin role: only this
-- setup needs ACCOUNTADMIN, the runs do not. Its statements carry the audit's query tag (settings
-- query_source), so its own cost shows on Trust › Can I trust this (cost of running this audit) and in your own queries.
CREATE USER IF NOT EXISTS AUDIT_USER DEFAULT_ROLE = AUDIT_ROLE DEFAULT_WAREHOUSE = AUDIT_WH
  TYPE = SERVICE RSA_PUBLIC_KEY = '<public key, without the BEGIN/END lines>';
ALTER USER AUDIT_USER SET QUERY_TAG = 'crosshire-audit';
GRANT ROLE AUDIT_ROLE TO USER AUDIT_USER;
-- Or give the role to a person, who then runs the audit with their own sign-in:
--   GRANT ROLE AUDIT_ROLE TO USER <their user>;

-- The ACCOUNT_USAGE views: all of them.
GRANT IMPORTED PRIVILEGES ON DATABASE SNOWFLAKE TO ROLE AUDIT_ROLE;
-- Or, when IMPORTED PRIVILEGES is hard to get approved, these four read-only database roles instead.
-- They open 267 of the 316 checks, and 20 more with an organization role below; the rest read "the role can't see it" (the task checks need
-- TASK_VERSIONS, which none of the four opens).
--   GRANT DATABASE ROLE SNOWFLAKE.USAGE_VIEWER      TO ROLE AUDIT_ROLE;  -- cost and usage
--   GRANT DATABASE ROLE SNOWFLAKE.OBJECT_VIEWER     TO ROLE AUDIT_ROLE;  -- tables and objects
--   GRANT DATABASE ROLE SNOWFLAKE.GOVERNANCE_VIEWER TO ROLE AUDIT_ROLE;  -- query and access history, policies, tags
--   GRANT DATABASE ROLE SNOWFLAKE.SECURITY_VIEWER   TO ROLE AUDIT_ROLE;  -- logins, users, roles, grants

-- Account-level usage and billing history in the metering views.
GRANT MONITOR USAGE ON ACCOUNT TO ROLE AUDIT_ROLE;

-- Tasks and pipes: SHOW TASKS and the pipe checks list only what the role may monitor.
GRANT MONITOR EXECUTION ON ACCOUNT TO ROLE AUDIT_ROLE;

-- A warehouse to run the export on. Pick one of the two.
-- A) Its own X-Small warehouse: the audit's cost is on one line of the bill, and a monthly credit cap
--    suspends it if a run ever costs more than planned (set the quota to your budget).
CREATE WAREHOUSE IF NOT EXISTS AUDIT_WH WAREHOUSE_SIZE = XSMALL AUTO_SUSPEND = 60 AUTO_RESUME = TRUE
  INITIALLY_SUSPENDED = TRUE;
GRANT USAGE ON WAREHOUSE AUDIT_WH TO ROLE AUDIT_ROLE;
CREATE RESOURCE MONITOR IF NOT EXISTS AUDIT_MONITOR WITH CREDIT_QUOTA = 10 FREQUENCY = MONTHLY
  START_TIMESTAMP = IMMEDIATELY TRIGGERS ON 80 PERCENT DO NOTIFY ON 100 PERCENT DO SUSPEND;
ALTER WAREHOUSE AUDIT_WH SET RESOURCE_MONITOR = AUDIT_MONITOR;
-- B) A shared warehouse that is already running during the day (a BI or analyst warehouse): no resume
--    or idle time of its own, so the run costs only its query time. Run it when that warehouse is busy
--    anyway, not overnight, or it resumes for the audit alone. Its cost is still found by the query tag.
--   GRANT USAGE ON WAREHOUSE <shared warehouse> TO ROLE AUDIT_ROLE;

-- SHOW WAREHOUSES lists only the warehouses the role has a privilege on. Grant MONITOR on each one
-- (repeat for every warehouse, and again whenever a new one is created).
--   GRANT MONITOR ON WAREHOUSE MY_WAREHOUSE TO ROLE AUDIT_ROLE;

-- Same for resource monitors (SHOW RESOURCE MONITORS).
--   GRANT MONITOR ON RESOURCE MONITOR MY_MONITOR TO ROLE AUDIT_ROLE;

-- Budgets (SHOW SNOWFLAKE.CORE.BUDGET INSTANCES and the budget spend).
GRANT APPLICATION ROLE SNOWFLAKE.BUDGET_VIEWER TO ROLE AUDIT_ROLE;

-- Data quality expectation results (SNOWFLAKE.LOCAL); IMPORTED PRIVILEGES does not open them.
GRANT APPLICATION ROLE SNOWFLAKE.DATA_QUALITY_MONITORING_VIEWER TO ROLE AUDIT_ROLE;

-- Optional: authentication and password policies. POLICY_REFERENCES does not list them, so the checks use
-- SHOW AUTHENTICATION POLICIES and SHOW PASSWORD POLICIES, which need a privilege on the account.
-- These are not read-only: they let the role attach and detach sign-in policies. Without them the
-- two checks see only the policies the role owns.
-- GRANT APPLY AUTHENTICATION POLICY ON ACCOUNT TO ROLE AUDIT_ROLE;
-- GRANT APPLY PASSWORD POLICY ON ACCOUNT TO ROLE AUDIT_ROLE;

-- Optional: the organization billing views (invoice, rates, contract balance).
-- In an ORGADMIN-enabled account they are database roles of the SNOWFLAKE database:
--   GRANT DATABASE ROLE SNOWFLAKE.ORGANIZATION_BILLING_VIEWER TO ROLE AUDIT_ROLE;
--   GRANT DATABASE ROLE SNOWFLAKE.ORGANIZATION_USAGE_VIEWER TO ROLE AUDIT_ROLE;
-- In the organization account they are application roles instead (run as GLOBALORGADMIN):
--   GRANT APPLICATION ROLE SNOWFLAKE.ORGANIZATION_BILLING_VIEWER TO ROLE AUDIT_ROLE;
```

### What each grant opens, and what you won't see without it

A check reads one or more sources. If the role cannot read any one of them, the check is skipped.
In the app it reads "–, the role can't see it", with the view or SHOW command it needed. It never
shows $0 or "nothing found". The role counts come from the check headers and Snowflake's table of
roles per view, at 316 checks. A check can need more than one grant, so they overlap.

| Grant | What it opens | Without it you won't see |
|---|---|---|
| `USAGE` on a warehouse | Runs the export | Nothing: no statement can run. |
| `IMPORTED PRIVILEGES` on the `SNOWFLAKE` database | Every `ACCOUNT_USAGE` view, plus the reader-account and listing views | Almost everything. Only 24 checks read nothing from the `SNOWFLAKE` database (they use SHOW, the organization views or the Trust Center). |
| **Or** the four database roles below, instead of `IMPORTED PRIVILEGES` | 287 of the 316 checks (267 without the organization checks, which need an organization role either way) | The 28 checks in the "None of the four" row, and the data quality expectations check. 5 of these 29 still show results through a fallback. |
| `SNOWFLAKE.USAGE_VIEWER` | 181 checks: credits and metering, spend by service, warehouse metering and load, storage, serverless features, AI and Cortex spend, task and pipe runs, data transfer | Overview spend, most of Cost, Warehouses, Serverless features, Storage, AI & apps, and the run history in Tasks & pipelines and Data loading. |
| `SNOWFLAKE.GOVERNANCE_VIEWER` | 152 checks: query history, access history, masking and row policies, tags, classification, query insights | Queries, Audit, PII & policies, Activity, Access log, Tags, and the "who spent it" cuts. Query attribution opens with this role or `USAGE_VIEWER`. |
| `SNOWFLAKE.SECURITY_VIEWER` | 91 checks: users, roles, grants, sign-ins, sessions, network policies and rules, secrets, shares | Access (roles, grants, users, MFA, stale users), admin sign-ins in Audit, the network perimeter. Policy references open with this role or `GOVERNANCE_VIEWER`. |
| `SNOWFLAKE.OBJECT_VIEWER` | 66 checks: tables, schemas, views, stages, pipes, tasks, object dependencies | Storage by table, unused objects, dependencies in Lineage, object inventories. |
| None of the four: needs `IMPORTED PRIVILEGES` | 28 checks | Ten task checks (task cost, failures, runs per day, run times, failed vs all runs, duration change, skipped overlaps, late starts, no-op runs, warehouse vs serverless, all through `TASK_VERSIONS`). Also serverless features, streaming cost, allocation reconciliation, alert history, query acceleration, lock waits, compute pools, backups, stale stage files, database replication, Cortex Code Desktop, data movement violations, reader accounts, listings and Marketplace. |
| `MONITOR USAGE` on the account | Account-level usage and history for databases and warehouses | No check is skipped for this alone; the checks read `ACCOUNT_USAGE` through the grants above. |
| `MONITOR EXECUTION` on the account | `SHOW TASKS` and pipes, account-wide | `SHOW TASKS` lists only tasks the role owns, so the suspended, orphaned and stream-consumer checks (4) see fewer tasks; `SHOW PIPES` lists only pipes the role can monitor (1 check: broken or unalerted pipes). |
| `MONITOR` on each warehouse | `SHOW WAREHOUSES` (23 checks: auto-suspend, size, scaling, warehouse settings) | Warehouses you did not grant are missing from the settings checks; their spend still shows from metering. `report.md` says how many billed warehouses `SHOW WAREHOUSES` left out. |
| `MONITOR` on each resource monitor | `SHOW RESOURCE MONITORS` | Monitors you did not grant are missing from resource monitor coverage and projection (2 checks). |
| `APPLY AUTHENTICATION POLICY`, `APPLY PASSWORD POLICY` (optional) | `SHOW AUTHENTICATION POLICIES`, `SHOW PASSWORD POLICIES` | Without them, the authentication and password policy checks (2) see only policies the role owns. `POLICY_REFERENCES` does not list these policies, so there is no other way. They also let the role attach and detach sign-in policies, so they are off in the script. |
| Application role `SNOWFLAKE.BUDGET_VIEWER` | Budgets | The budgets check (1) lists no budgets, or only the role's own. |
| Application role `SNOWFLAKE.DATA_QUALITY_MONITORING_VIEWER` | `SNOWFLAKE.LOCAL` data quality expectation results | The expectations failing check (1); `IMPORTED PRIVILEGES` does not open it. |
| `SNOWFLAKE.ORGANIZATION_BILLING_VIEWER` | The invoice, rate sheet, contract and balance (17 checks) | Dollars at your real rate (pass `--credit-price` instead), the contract and balance checks, overage. |
| `SNOWFLAKE.ORGANIZATION_USAGE_VIEWER` | Spend, storage and sign-ins across all accounts (14 checks) | Sharing & org: spend and storage per account, org-wide users and sign-ins. |
| Ownership or `USAGE` on integrations, shares, stages, Streamlit apps, notebooks, external and Iceberg tables | The SHOW commands that list them | Those checks still run, but list only what the role owns or can use. When `SHOW ICEBERG TABLES` fails, the Iceberg check lists every table from `ACCOUNT_USAGE.TABLES`, without its catalog, external volume or auto-refresh. |

**How a missing grant shows up**

- **The role can't read a source:** the check is skipped. It reads "–, the role can't see it", and
  `report.md` lists every view and SHOW command the role could not read.
- **SHOW lists only part:** the check runs, but on fewer rows. This applies to SHOW WAREHOUSES and
  the other SHOW-based checks.
- **The edition is too low:** the tag, masking, access-history and data-metric checks need
  Enterprise Edition or higher. On Standard they read "needs a higher Snowflake edition"; no grant
  changes that.

**Notes**

- **The database roles are granted once.** They are roles of the built-in `SNOWFLAKE` database and
  cover every database in the account. You don't grant them per database.
- **No bulk grant exists for warehouses or resource monitors.** Snowflake has no
  `GRANT MONITOR ON ALL WAREHOUSES` and no future grant for them. `MANAGE WAREHOUSES` would cover
  every warehouse, but it also allows `MODIFY` and `OPERATE`, which this read-only audit must not
  have. Grant `MONITOR` warehouse by warehouse.
- **Tasks:** `MONITOR EXECUTION` covers tasks and pipes account-wide. To grant per schema instead,
  use `GRANT MONITOR ON FUTURE TASKS IN SCHEMA ...`.
- **Organization views:** they are readable from the organization account, or from an account the
  organization admin has enabled them for.
- `--validate` (below) prints the one GRANT that opens each source your role cannot read. Run
  `SHOW GRANTS TO ROLE AUDIT_ROLE` to confirm, and check
  <https://docs.snowflake.com/en/sql-reference/sql/grant-privilege> for the current syntax.

## Set up once

`python start.py` does all of this and "Run" below. These are the same steps by hand.

1. **Get the code.** Either download the ZIP from GitHub (the green **Code** button, then
   **Download ZIP**) and unzip it, or `git clone` the repository. Open a terminal in the unzipped
   folder (the one that holds `README.md`).
2. **Create a virtual environment and install the packages.**

   Use Python 3.11 or newer (tested on 3.12). If you have several versions, the Windows `py` launcher picks one:
   `py -0` lists them, and `py -3.12 -m venv .venv` makes the environment with 3.12. Once it is
   active, `python` means that version.

   Windows (PowerShell):

   ```
   py -3.12 -m venv .venv             # or: python -m venv .venv, if python is already 3.11 or newer
   .venv\Scripts\Activate.ps1        # in cmd.exe: .venv\Scripts\activate.bat
   python -m pip install -r requirements.txt
   copy .env.example .env
   ```

   macOS and Linux:

   ```
   python3.12 -m venv .venv
   source .venv/bin/activate
   python -m pip install -r requirements.txt
   cp .env.example .env
   ```

   If PowerShell refuses to run the activate script, run
   `Set-ExecutionPolicy -Scope Process RemoteSigned` first, or use cmd.exe.
3. **Fill in `.env`** (open it in any text editor):

   - `SNOWFLAKE_ACCOUNT`: `<orgname>-<account_name>`, or the locator with its region
   - `SNOWFLAKE_HOST`: only behind PrivateLink, `<orgname>-<account_name>.privatelink.snowflakecomputing.com`
   - `SNOWFLAKE_USER`
   - `SNOWFLAKE_PRIVATE_KEY_FILE`: the full path of `rsa_key.p8`
   - `SNOWFLAKE_PRIVATE_KEY_PASSPHRASE`: only if the key is encrypted
   - or `SNOWFLAKE_PASSWORD` instead of the key, or neither to sign in through the browser
   - `SNOWFLAKE_ROLE`
   - `SNOWFLAKE_WAREHOUSE`

   `.env` is git-ignored. Environment variables with the same names work too.

## Run

With the virtual environment active:

```
python tools/first_run.py         # last 30 days; add --windows 90 for 90
python -m app.api
```

Then open `http://127.0.0.1:8010/`. `python -m app.api --port 8020` picks another port. Stop the app with Ctrl+C.

### Lite, standard or deep

| Run | What it covers | When |
|---|---|---|
| Deep (default) | Standard plus the deep checks: the full role hierarchy (roles users get through other roles), tags and sensitive data, data quality, lineage, who reads what (the access log), and the object profile's readers, columns and procedures | Every run. Each statement stops after 5 minutes. It takes longer on accounts with many roles, tags or queries. |
| Standard (`--standard`) | Cost, waste, compute, queries, pipelines, storage, AI, sharing, and the user and admin security checks | A quick look at cost on a very large account. |
| Lite (`--lite`) | 206 of the 340 checks: cost (chargeback by user, role and tag, budgets, invoice), warehouses and waste, query performance by warehouse, user and role, storage and unused tables, dynamic tables, tasks, pipes and loads, AI and serverless, and a basic audit: broken views, declared lineage, admin holders, MFA, sign-ins, grant and DDL changes. The list is `app/queries/lite.txt`. | A first look, or a short window on a busy account. |

In a standard run the deep checks read "a deep check: this export ran with --standard" in the app, never as
clean; in a lite run the others read "not in a lite export". Each level holds the one before it.

`--area` runs one part, or several: `cost`, `compute`, `performance`, `pipelines`, `storage`, `ai`, `governance`
(`--area performance,cost`). It works with any level (`--lite --area performance`). On its own it makes a new
export of just those parts; with `--rerun` it runs them again into the last export and keeps the rest. The admin checks (MFA, admin holders, stale users, network policy) find admin roles at any
depth in both runs.

### Flags

The same flags work on `start.py` and `tools/first_run.py`:

| Flag | Effect |
|---|---|
| `--windows N` | Days of history, run once (default 30) |
| `--standard` | Leave the deep checks out (`--deep`, the default, runs them) |
| `--lite` | Only the lite checks (see the table above): the fastest |
| `--area AREAS` | Only these parts: `cost`, `compute`, `performance`, `pipelines`, `storage`, `ai`, `governance`, one or several, comma-separated |
| `--workers N` | Checks at once (default 4; 1 with browser sign-in). With browser sign-in, each session signs in once, one browser tab after another. 3 or 4 suit an X-Small warehouse. |
| `--access-history MODE` | `direct` (default): each check reads `ACCESS_HISTORY` and `QUERY_HISTORY`. `shared`: each is read once, as far back as the checks need (a year at most), cut to 90 and 30 days from that result, and each check reads the smallest cut that covers it, through `RESULT_SCAN`. A check that reads query text stays on the view. Also `access_history` in `config/settings.yml`. Run once each way to see which is faster on an account. |
| `--timeout-minutes N` | Stop any one statement after N minutes (default 5; 10 or 15 for a large account) |
| `--resume [STAMP]` | Carry on an export that was stopped (Ctrl+C, sleep, network): the checks it finished are kept and the rest run, with its own window, deep setting and cut-off. Alone it takes the latest stopped export; `--resume 20261117T162742Z` names another. A failed or timed-out check runs again. |
| `--mask KINDS` | Names become tokens before anything is saved: `all`, or kinds such as `user,account,domain,ip` (see "Masking names"). Without it, the kinds in `privacy.mask_fields` are masked (none by default). |
| `--rerun [CHECK ...]` (`start.py`) | Run again only the checks that failed or timed out in the last finished export (and checks it never had, after an update), or the checks named, e.g. `--rerun sf_obj_broken_views`. Every other result is kept, with that export's window, deep setting and cut-off, and the app loads the merged export. On a lite or standard export, `--rerun` adds the checks it left out the same way, without running the rest again (`--rerun --lite` or `--rerun --standard` doesn't). `--rerun --area performance` runs that part again. |

`tools/first_run.py` also takes `--all-windows` (run the 7- and 30-day windows too, so every window
button is filled; slower) and the price flags. `start.py` also takes `--refresh` (export again),
`--port` (default 8010, or the next free one) and `--no-browser`. For example:

```
python start.py --refresh --windows 30 --workers 4 --timeout-minutes 10
python start.py --refresh --windows 30 --workers 4 --standard
python start.py --lite --windows 7
python start.py --rerun --area performance,pipelines
```

Stop the app before you run `first_run.py` again: on Windows the load cannot replace
`audit.duckdb` while the app has it open. Refresh in the app does not have this problem.

`first_run.py` does two steps, and stops at the first one that fails, naming it:

1. **Export:** runs every check and writes the results to files. This takes minutes.
2. **Load:** builds the local `audit.duckdb` that the app reads.

**Refresh** in the top bar runs both steps from the app, for newer data later:

- Pick 7, 15, 30, 60 or 90 days. It runs every check on your warehouse, so it uses warehouse time
  and takes minutes.
- It writes a new database and switches the app to it. If it fails, the error shows in the same
  panel and the old data stays.
- It keeps the newest two results folders and deletes older ones, including those from
  `first_run.py`.
- It keeps a credit, AI or storage price you typed in for the last export, and reads an invoice or
  rate-sheet price again.

`--windows N` sets the days of history to pull (default 30). The app shows 7, 30 and 90 days, so
anything over 90 pulls the same as 90, and a window longer than N shows only N days. Fewer days run
faster on the big history views. A few checks always read their own period, such as Objects › Find ›
Not used or new, which scans up to a year of `ACCESS_HISTORY`; on a busy account it can time out, and then reads
as timed out.

The export prints one line per check (`[12/316] check_id: ok, 34 rows, 1.2s`), so a long run never
looks hung. Every statement has a time limit (5 minutes; `--statement-timeout SECONDS` on
`tools/export_results.py` changes it): a statement that hits it is recorded as timed out and the
export goes on.

Before the first real run, check that every statement compiles on your account and see which sources
the role cannot read (nothing is exported and no rows are read):

```
python tools/export_results.py --out <folder outside the repo> --windows 7 --validate
```

`validate.md` in that folder groups the checks by cause: real SQL errors first (a fault in a
statement: report these), then the checks the role or account cannot read, with the one GRANT for
each group and the checks it opens. Sources the role cannot read are normal and do not fail the
run: the command exits 1 only when a statement itself has an error.

**Export options.** `first_run.py` takes the flags above and the three prices. For the rest, run the two
steps by hand: `python tools/export_results.py --out <folder> [options]`, then
`python tools/load_results.py <folder>`.

| Option | What it does |
|---|---|
| `--out DIR` | Output folder, outside the repo. |
| `--windows DAYS` | Days to export (30). |
| `--credit-price`, `--ai-credit-price`, `--storage-price` | Prices in USD (see "Prices"). |
| `--max-rows N` | Rows kept per check, worst first (50,000). Log checks keep their own larger cap unless this is given. |
| `--statement-timeout SECONDS` | Time limit per statement (300). |
| `--workers N` | Checks run at once, each on its own session (4, or 1 with browser sign-in). |
| `--only ID ...` | Only these checks. |
| `--mask KINDS`, `--mask-salt TEXT` | Replace names with tokens (see "Masking names"). |
| `--use-fallbacks` | Run the INFORMATION_SCHEMA versions even when ACCOUNT_USAGE is readable. |
| `--validate` | Compile every statement and probe every source; export nothing. |

`load_results.py` with no folder loads the newest export in the data folder. `--db PATH` writes the
database somewhere else.

### How often to run

Weekly is enough. The usage views keep a year of history and lag by up to a few hours, so a run reads
the same days whether it runs daily or weekly; a daily run only adds the last few days sooner, at the
same cost each time. One weekly run with `--windows 30` (or 90, once a month) fills every page. Its own
cost is on Trust › Can I trust this (cost of running this audit).

Between runs, any screen can be checked live. Each sub-tab and each check panel has a **Run in
Snowflake** button with the SQL behind it (How it works has the same SQL per check). Pick where the
window ends: at the export, today, or on a picked day with 7, 30, 90 or 365 days back. It starts
with the page's window (7, 30 or 90 days), or a check's own look-back where it has one. Copy it and run
it in a Snowsight worksheet as `AUDIT_ROLE`. A check that starts with `SHOW` has several statements:
run them all at once, in order, since the last one reads the `SHOW` output with `RESULT_SCAN`. It is
the same read-only statement, with no customer query text.

### Prices

Dollars need a price per credit. AI usage (Cortex AI, Copilot) is billed in AI credits, which have
their own price. For each price the export takes the first of:

1. `--credit-price`, `--ai-credit-price` and `--storage-price` (USD per TB-month) on
   `tools/first_run.py` or `tools/export_results.py`;
2. your contract rate in `ORGANIZATION_USAGE.RATE_SHEET_DAILY` (credits and AI credits);
3. your effective rate over the last 90 days of `ORGANIZATION_USAGE.USAGE_IN_CURRENCY_DAILY`
   (consumption only: rebates, support fees, overage and adjustments are left out of the rate);
4. `credit_price_usd`, `ai_credit_price_usd` and `storage_price_usd_tb_month` in
   `config/settings.yml`: defaults of 3.00 (Enterprise list price) and 2.00 per AI credit, used
   when the role cannot read the organization billing views or they have no rows yet. Put your own
   values in `config/settings.local.yml`, because an update replaces `settings.yml`.

```
python tools/first_run.py --credit-price 3.0 --storage-price 23
```

A price read from your invoice or rate sheet already includes your discounts, so the `discount_pct`
what-if is not applied on top of it. The app shows where each price came from next to the dollars.

### When the role cannot read ACCOUNT_USAGE

85 checks have a second version in `app/queries/fallback/` that reads the same thing from
`INFORMATION_SCHEMA` and `SHOW`. The export runs it when the role cannot read the check's
`ACCOUNT_USAGE` views, and the page says so under the sub-tabs. Most are the check's own SQL with each
view swapped for a stand-in in `app/queries/shims/`: the view rebuilt from table functions,
`INFORMATION_SCHEMA` views or `SHOW` output, with the same columns (NULL where the source has none).
Covered: spend, cloud services, data transfer, serverless features, warehouses (setup, load, state),
queries, sign-ins, tasks, dynamic tables, pipes and bulk loads, storage, replication, objects
(databases, schemas, tables, views, functions, procedures, stages), users, roles, grants, policies,
secrets, shares and services. `--use-fallbacks` runs them even when `ACCOUNT_USAGE` is readable, to
test them.

What the role needs. Without it the check reads "the role can't see it", never "nothing found":
- **MONITOR USAGE:** spend, storage, data transfer and serverless credits. The table functions
  return nothing without it.
- **MANAGE GRANTS** (SECURITYADMIN has it): users, roles, grants, tasks, tags, secrets, policies,
  shares, services and resource monitors. Without it, `SHOW` lists only what the role holds a
  privilege on, which would look complete.
- **APPLY MASKING / ROW ACCESS / PROJECTION / AGGREGATION POLICY:** which columns and tables the
  policies are set on.
- Nothing extra for queries, sign-ins, task runs, warehouse load and the per-database object lists;
  they show what the role can see.

What they leave out:
- **Spend:** warehouses and serverless features only. AI, containers and other services have no
  table function, and adaptive warehouses are left out of the warehouse function. Pipe, transfer and
  database replication history covers 14 days; the rest 6 months. The cloud-services adjustment is
  worked out with the daily 10% rule.
- **Queries, sign-ins, task runs, dynamic table refreshes:** 7 days. No spill, partition, cache or
  per-query credit figures, so idle-time checks read "not assessed".
- **Loads:** bulk COPY for 14 days only; no Snowpipe loads or file sizes.
- **Objects:** live ones only, in the role's own databases. One call per database; a database that
  fails is left out and the note says how many.
- **Grants:** current grants to account and database roles, one `SHOW` per role; no revoked,
  inherited or future grants.
- **Ids:** there are no ids, so the name stands in.
- **Not covered:** 22 checks whose answer depends on a column the sources lack (spill, pruning,
  password age, IP lists, policy settings and bodies, revoked grants, Snowpipe loads) and the checks
  that need views with no equivalent (access history, query attribution, tag references, table
  storage metrics, warehouse events, AI usage, organization views).

Each stand-in runs once per export, before the checks. Small results (up to 5,000 rows) are passed
to the checks as literal rows, since Snowflake aborts with an internal error (300010) when one
statement reads table-function rows twice.

The query checks share one read of the query history. Before the checks, the export runs 28
six-hour slices at once (the table function returns at most 10,000 queries a call), each its own
statement under the 15-minute limit, and prints how many finished. The checks then read them with
`RESULT_SCAN`, so each takes seconds. A slice that fails or times out leaves only its six hours out,
and the page says how many hours are missing. A slice that reaches the 10,000 limit is not flagged,
so on a busy account the query fallbacks can undercount without saying so.

Table functions that need `MONITOR USAGE` (storage, and the metering ones) return no rows without
it rather than an error. The export tests for the grant once; without it those checks read "the
role can't see it", never "nothing found". The manifest records the result as `monitor_usage`.

**Today is included, but partial.** The export takes in today up to the moment it runs, and the top
bar then shows "today partial". `ACCOUNT_USAGE` views lag by minutes to hours (the organization
billing views by up to 72 hours), so the last hours before a run can be missing. With
`include_today: false` the windows end at the last complete day: now minus 8 hours (the lag of the
query attribution view), so the day before yesterday when you run just after midnight UTC. The
manifest records the export date, that last complete day and the lag.

### Your own copies of the views

Some companies won't grant `IMPORTED PRIVILEGES`, but already copy the `ACCOUNT_USAGE` views into a
database of their own. The export can read those copies instead, in `config/settings.yml`:

```yaml
sources:
  ACCOUNT_USAGE: MY_DB.ACCOUNT_USAGE_COPY            # every view, by the same name
  ACCOUNT_USAGE.QUERY_HISTORY: MY_DB.AUDIT.QH        # one view elsewhere; this line wins
```

- Each copy needs the same columns as the view. A missing column fails that check only.
- The audit role needs `SELECT` on the copies, and the export says at the start which it reads.
  `report.md` and `manifest.json` list them too.
- A copy is only as fresh as its last refresh, and keeps only as many days as you load into it.
- The export kit takes the same as `--source ACCOUNT_USAGE=MY_DB.ACCOUNT_USAGE_COPY` (repeat it).

### Where the files go

| System | Folder |
|---|---|
| Windows | `%LOCALAPPDATA%\snowflake-audit` |
| macOS | `~/Library/Application Support/snowflake-audit` |
| Linux | `~/.local/share/snowflake-audit` |

To use another folder, set `AUDIT_DATA_DIR`.

- Each export goes to `results/<UTC time>/` (for example `results/20260929T101500Z`; the first run
  and Refresh name it the same way), with a `report.md` inside: a line with the price, edition
  and time limit, then one line per check with its status, rows, duration and error, failed and
  not-assessed checks first.
- The app opens the database the last load or Refresh made. At first, that is `audit.duckdb` in the
  data folder.

These files hold your account's data. Keep them out of the repo and do not share them.

## Run inside Snowflake

The local app above is the default. To let people open the same app in Snowsight, deploy it to
Streamlit in Snowflake. You upload the code and your data to a stage and create the app with SQL. It
has the same pages and numbers, and ships the file your local app opens, never demo data.

**Not yet run in Snowflake.** It has only been tested with Streamlit on a local machine. It uses
warehouse runtime by default, with no compute pool; if that fails, container runtime is the fallback.

The audit's read-only login can't deploy, so this needs a deploy role and a user who holds it, each
made once; the SQL is in [`tools/streamlit_deploy/README.md`](tools/streamlit_deploy/README.md). Then,
in PowerShell:

```
.venv\Scripts\Activate.ps1
$env:SNOWFLAKE_USER = "MY_DEPLOY_USER"
$env:SNOWFLAKE_ROLE = "MY_DEPLOY_ROLE"
$env:SNOWFLAKE_PRIVATE_KEY_FILE = "path\to\deploy_key.p8"
python tools/streamlit_deploy/deploy.py --warehouse MY_WH --run
```

Then open the app, titled with `brand.name` (Crosshire by default), in Snowsight under Projects > Streamlit. To use SnowSQL instead, leave off
`--run` and run the generated `data/streamlit_deploy/upload.sql` and `create_app.sql`. Run it without
`--run` first to see which file ships, and export from a new window afterwards, because these settings
would otherwise sign the export in as the deploy user.

Without those options it uses default names. `--run` logs in with the export's settings, from
environment variables or `.env` (the environment wins); SnowSQL uses its own. Add `--setup` to create a missing database,
schema and stage. Keys and `.env` are not uploaded. The steps, the role it needs and the fallback are in [`tools/streamlit_deploy/README.md`](tools/streamlit_deploy/README.md).

- **Refresh:** there is none. For newer data, export and load as usual, deploy again, and repeat the
  GRANT on the app.
- **Access:** anyone granted the app sees all the data in the file, whatever their role can read. Use
  `--mask` on the export to hide names.
- **Settings:** they are read-only in the app. Set them locally before you deploy.
- **Cost:** the warehouse stays on for about 15 minutes after the last activity in an open tab,
  whatever its auto-suspend. Close the tab when done.
- **Network:** on a restricted network, an admin must allow `*.snowflake.app` and WebSockets first.

## Update to a new version

1. Download the new zip, or `git pull`.
2. Keep your own files. `.env` and `config/settings.local.yml` are not in the zip, so copy them into
   the new folder if you unpack it somewhere new. `config/settings.yml`, `config/tag_aliases.yml`,
   `config/thresholds.yml` and `config/materiality.yml` are in the zip and get replaced; keep a copy
   if you changed them.
3. Run `python -m pip install -r requirements.txt` again. In a new folder, create and activate the
   virtual environment first ("Set up once", step 2).
4. Stop the app and run `python start.py --refresh` (or `python tools/first_run.py`). New or changed
   checks show only after a new export.

The data folder is outside the repo, so an update never touches it. The UI comes built in the zip;
Node is only needed to change it.

## What the app shows

**Pages**

The left rail lists areas, and each area its topics. Each topic opens on an Overview, charts first,
with its sub-tabs and a Checks tab beside it. Each check has one home; other topics link to it.

| Area | Topics: what they answer |
|---|---|
| Today | **Now:** spend, change against the period before, possible waste and the top findings (Money in the CFO lens). **Fix first:** priced savings in the window, storage savings per month, and CRITICAL findings with no dollar figure (an admin without MFA), as separate lists. |
| Cost | **Spend & change** (trend, by service), **Who pays** (chargeback, tags, required tags), **Contract & limits** (contract, rate, budgets and guardrails), **Waste & saving** (priced waste, flagged findings with no price yet, how each figure is counted), **Before & after** (the days before and after a fix marked done). |
| Compute | **Warehouses** (idle time and settings, sizing, load and scaling, spill, with when each warehouse ran; warehouses that bill but are hidden from the role), **Serverless** (by feature, clustering, materialized views, search optimization, Snowflake Postgres), **AI** (Cortex functions, Search, Analyst, agents, Code, CoWork; spend per user across every AI service), **Containers** (apps, notebooks, model serving). |
| Performance | **Queries** (heavy patterns, by source and team), **Waiting & load** (locks, no free slot, warehouse start; compile beside it, never added), **Slow queries** (spill, cache, scans, compile, patterns that got slower). |
| Pipelines | **Broken now** (every failure: task graphs, query errors, COPY errors, failures nobody is told about; dbt Projects on Snowflake runs that failed; every table's write pattern as a 7 × 24 week, and the tables whose writes stopped, came late or skipped their usual hours, each against its own usual week), **Tasks** (cost and timing, hygiene), **Dynamic tables & streams**, **Loading** (Snowpipe and streaming; COPY, external and Iceberg, with requests from outside engines). |
| Objects | **Find:** look up one table, view, procedure, stage, pipe, task, app, query shape or query tag (who uses it and how, what feeds it and what it feeds, who can access it, what it costs, every check that names it and the fix, cheapest first); objects by kind and owner; every database by cost and every schema; objects not used or new. **Activity** (tables, one table day by day, users & roles), **Lineage** (dependencies, and Explorer: everything upstream and downstream of a table or view), **Cost** per object, **Storage** (what it is made of per database and schema, growth, Time Travel and Fail-safe, stages, backups and which databases have one), **Clean up** (what can be cleared a month, unused databases and schemas, objects not used for a year, unread tables, tables still filled, other tables & views). |
| Access | **Roles & grants**, **Users & sign-ins**, **Perimeter** (network policies, private link, failover), **Who can access what** (pick a user, role or object and see each privilege and its paths through the roles). |
| Governance | **Sensitive data & policies** (masking and row policies, who can read sensitive tables), **Reads & data leaving** (with internal stage access over the network), **Tags**, **Quality** (data quality coverage). |
| Audit | **Events**, **Admins** (admin sessions and sign-ins), **Changes** (objects and grants), **Who did what**: who read, wrote or changed which table, view, stage, procedure, function and Streamlit app, with which role and client, and when. Look into first: admin roles used for data work or to open apps, apps shared with PUBLIC or owned by an admin role, a pipeline's login used in Snowsight, sensitive data changed off hours. Off hours follow a UTC-offset slider. No query text is kept. |
| Organization | **Accounts**, **Spend** across accounts, **Shares** and listings, **Replication** and transfer. |
| Trust | **Can I trust this:** which checks ran, what the role could read, the edition, how fresh each source is, the cost of running this audit, known limits. **All findings:** every check in one table, with its status and dollars. **How it works:** one page per check and topic (below). |

**On every page**

- **Dollars** are credits times your effective price per credit. The export reads the price from the
  organization billing view when your role can see it (see [Prices](#prices)); otherwise pass
  `--credit-price`. Spend, change and possible waste are shown apart and never added together.
- **Filters:** last 7, 30 or 90 days; account; warehouse; database, schema and table; owner;
  tag. Objects › Activity › Tables can set the table filter for the table it shows. A check that has no warehouse (or database) column says "not filtered by warehouse".
- **Links:** the address bar holds the page, sub-tab, open check, role and filters (for example
  `#tab=cost&subtab=chargeback&role=cfo&w=30`), so a bookmark or a pasted link opens the same view.
  A check's details have a Copy link button.
- **Money basis:** a line under each page's headline says which money it shows (billed spend,
  warehouse compute with idle time, or query-attributed compute), since all three are correct and differ.
- **Checks open in their own window:** each check row names its worst object; a click opens the check
  full width (no side panel), with its own link and "Open in a new tab": the check in short, its worst
  flagged objects (those under $50 folded into one line, still counted), the fix cheapest first (Free,
  Config, Spend), how to read it, Run in Snowflake, CSV, then every row. A check the filters cannot narrow
  says "not filtered by …".
- **Summary pages** draw each sub-tab as a card: its key numbers, its top objects as bars and its checks
  as one status bar (critical, warning, OK, no data, did not run). Mark done
  records a fix on this machine (`config/fixes.local.json`); Cost › Before & after compares the days
  before and after once 7 days follow it.
- **Query shapes by name:** a statement shape reads as its query tag (`dbt · sales.fct_orders`), the
  task that runs it, the table it writes or reads (`MERGE into ORDERS`), or else a description
  (`MERGE by SYSTEM on WH_ETL, 80 runs a day`), with the hash in grey under it. Tag dbt and BI
  connections with `QUERY_TAG` and most shapes name themselves.
- **A check that did not run** shows "–" and why (the role can't see it, needs a higher edition,
  not in this export, failed), never $0. Rows under a check's money floor read "Under $X", not OK.
- **Downloads:** every check as CSV (all rows, filters applied); any page as PDF (Money prints
  with an account, as-of and rate header).
- **Task panel:** click any task name to open its runs, failures, cost and what changed.
- **Snowsight links:** the ↗ next to a warehouse, database, table, task, user, role or query opens it
  in Snowsight. The paths are a best guess and may change.
- **View as** (the lens in the left rail) picks which sub-tabs show. It is not a permission: the data
  is the same in every lens, and a link opens any page.

| Lens | What it shows |
|---|---|
| FinOps | Today, Cost, Compute, Performance, Objects, Organization and Trust. In Performance and Objects: Queries, Storage, Cost per object and Clean up in full, the other topics as their Overview. |
| Data engineer (default) | Every area, topic and sub-tab. |
| Governance | Today, Objects, Access, Governance, Audit, Organization and Trust. In Objects and Organization: Lineage, Activity and Shares in full, the other topics as their Overview. |
| CTO | Every area, most topics as their Overview or a few sub-tabs. |
| CFO | Today, Cost, Organization and Trust, a few sub-tabs each. |

Every lens has Trust: Can I trust this, All findings and How it works.

**How it works** has one page per check (what it checks, how it is computed, the views
it reads, the grant it needs, its traps, links to docs.snowflake.com and the check's own SQL to
copy into a worksheet), test queries per section to check the app's numbers by hand, concept pages
(the cloud services 10% adjustment, query attribution, latency and retention, Time Travel and
Fail-safe, pricing basis, the kinds of dollars, editions and role visibility) and a walkthrough of
every page. Its left nav folds open and shut by group; the group holding the open page starts open.

Every page links into it:

- a **?** beside each check's name (in check lists, tables, chart cards, Waste, Coverage and
  Fix these first) opens that check's own page; clicking the row still opens its details;
- **Read:** under each page's lede links the concept pages that page leans on;
- the page footer opens that tab's own How it works page.

## What the numbers mean

**Dollars** are credits times your effective price per credit (see [Prices](#prices)). Cloud
services are priced after Snowflake's daily 10% adjustment, and storage at your price per TB per
month. It is not your invoice line by line: Cost › Contract & rate compares the two where the role
can read the organization billing views.

**Statuses** drive every count, colour and total:

| Status | Meaning |
|---|---|
| Critical | The worst kind of problem this check looks for. |
| Warn | Flagged, but not the worst kind. |
| OK | Ran on real data in this window and found nothing. A verified pass. |
| Ranked | Sorted by size only. Big is not the same as wrong. |
| Not assessed | Did not run: the role can't see a view, the edition is too low, or it failed. Never a pass; it reads "–" with the reason. |
| No data | Ran, but nothing happened in this window. Not a verified zero. |
| No data (filtered) | Rows exist, but your filters exclude them all. |
| Reference | A list to look things up in, with no pass or fail. |

**Possible waste** (Waste & savings) is credits billed for nothing, priced: warehouses running with
no query, failed statements, task runs that changed nothing, dynamic tables nobody reads, query
retries, warehouses left at a bigger size, provisioned AI throughput that was not used, Iceberg
compaction, catalog-linked databases, AI credits on failed queries and compute pools with no live
service. Each
check adds its money column over the rows it flagged Critical or Warn, and idle time is counted
once, in the warehouse idle check. **Savings** (a smaller warehouse, consolidating warehouses, a standard warehouse instead of
Snowpark-optimized, and a shorter auto-suspend as its own estimate) and **storage per
month** are separate figures. Spend, change, waste and savings are shown side by side and never
added; none is a forecast.

**Query attribution is not a total.** Per-query, per-user and per-team dollars come from
`QUERY_ATTRIBUTION_HISTORY`, which leaves out idle time and queries under about 100 ms, is empty on
adaptive warehouses, and lags up to 8 hours. They add up to less than the warehouse bill; the
chargeback pages show the rest as its own row.

**Materiality floors** in `config/materiality.yml` set a size per check below which a Critical or
Warn row reads "Under $X" instead. Such rows are left out of counts and dollar totals. A dollar
floor is per 30 days and scales with the window. Floors apply when the app reads the data, so a
change needs only a page refresh.

**Thresholds** in `config/thresholds.yml` change a check's own limits, such as the idle gap or the
auto-suspend seconds. The export reads them, so after editing the file, export again.

**Windows.** A window longer than the export reads "partial" in the top bar, never as complete.
Snapshot checks (settings, grants, policies) show the current state and do not follow the window.

**Row cap.** Each check keeps at most 50,000 rows, worst first (`--max-rows`). A capped check's
totals can be low; Trust › Can I trust this lists it.

**Visibility.** `SHOW` commands and several views list only what the role can see. Trust › Can I trust this
says how many billed warehouses `SHOW WAREHOUSES` left out, and which sources the role could not
read.

## What it checks

316 checks, each a SQL file in `app/queries/checks` with a header the app and How it works read:

| Area | Checks |
|---|---|
| Cost, billing, contract and org | 62 |
| Access, security, PII, audit, lineage and activity | 102 |
| Queries and performance | 34 |
| Tasks, pipelines and loading | 35 |
| Storage | 31 |
| AI, containers and apps | 19 |
| Warehouses | 22 |

They read about 170 `ACCOUNT_USAGE`, `ORGANIZATION_USAGE`, `DATA_SHARING_USAGE` and Trust Center
views and `SHOW` commands. Some things no usage view holds, so no check can show them: budget spend
history (it needs a `CALL`), user-level authentication, password and session policy attachments,
idle time and credits of queries under about 100 ms, and per-stage bytes on GCP.

## Settings

These live in `config/settings.yml`:

| Setting | What it does |
|---|---|
| `default_window` | The window a page opens on: 7, 30 or 90 (30). The export's days are set by `--windows` (default 30). |
| `include_snowflake_tasks` | Show Snowflake's own tasks in the task health checks at the next export (`false`). Their credits always count in the cost checks. |
| `include_today` | Export today up to the run time, marked partial (`true`). `false` = complete days only. |
| `credit_price_usd`, `ai_credit_price_usd`, `storage_price_usd_tb_month` | The export's prices when the organization billing views are not readable or empty and no flag is given (3.0, 2.0, empty). |
| `cost_center_tag_keys` | Which tag names count as "Cost center" (default `[cost_center]`, up to 5). |
| `required_tag_keys` | Tag names every object should carry (empty). With none, the tag page shows coverage by object type. |
| `discount_pct` | Your discount off the credit price, as a fraction (0.15 = 15%). Not applied to a price read from your invoice. |
| `privacy.mask_user_identities` | Masks user names and emails on screen. Off by default. |
| `privacy.mask_fields` | Kinds of names the export and Refresh replace with tokens, e.g. `[warehouse, role]` (empty). See "Masking names". |
| `query_source` | The `QUERY_TAG` on the app's own queries (`crosshire-audit`). |
| `env_patterns` | Word lists that classify an account name as prod, uat or dev. |
| `export_tag_keys` | Keep only these tag names in the export. The cost center, required and `tag_aliases.yml` tags are always kept. |
| `brand.logo` | Your logo in the top bar: a png, jpg, svg or webp file, in `config/` or as a full path. Empty, or no such file: the Crosshire mark. |
| `brand.color` | The colour of the left menu and the headline band: `snowflake` (blue, the default), `crosshire` (black and gold), or your own as a hex value **in quotes** (`"#7A1FA2"`; without quotes YAML reads it as a comment). Charts and the Critical and Warning colours stay. |
| `brand` | Name shown in the page title, header and footer, the app's title in Streamlit in Snowflake, and the client name Snowflake logs for the export's sessions. |
| `ui.max_rows`, `ui.max_chart_categories` | Rows a table shows before "Load more" (500), and bars a chart shows before folding the rest into Other (8). |
| `tag_share_floor`, `tag_coverage_floor` | Below these, an account's tag value reads `mixed` (0.6) or `untagged` (0.5). |
| `load.memory_limit`, `load.threads` | DuckDB memory (`1GB`, or e.g. `1500MB`) and threads (4, 1-64) for the load and the app. Above the memory cap the load spills to a `.tmp` folder next to the database file. Lower both on a busy laptop. |
| `load.response_cache_mb` | Memory the app keeps for pages already read (64; 0 turns it off). |
| `sources` | Read `SNOWFLAKE` views from your own copies. See "Your own copies of the views". |

**Your own overrides** go in `config/settings.local.yml`, which is git-ignored. The app's Settings
panel writes there too.

- It overrides only the top-level keys it contains; everything else still comes from
  `settings.yml`.
- A nested block (`brand`, `privacy`, `ui`, `load`, `env_patterns`) is replaced as a whole, so repeat all of its lines.

## Export only, or load only

`tools/first_run.py` does both steps on one machine. They can also run apart: the export on a
machine that can reach Snowflake, the load and the app on another that cannot. Activate the virtual
environment first ("Set up once", step 2).

**Export only** (needs Snowflake access; writes parquet files, nothing else):

```
python tools/export_results.py --out <folder outside the repo>      # --windows 90 for 90 days, --mask all to mask names
```

Without the repo, use the export kit below. Either way, zip the folder to move it.

**Load only** (needs no Snowflake access): load a results folder, or its `.zip`, into the app's
database, then start the app:

```
python tools/load_results.py <results folder or .zip>
python -m app.api
```

The app opens the database the last load made. To keep several, pass `--db <file>` to the load
and start the app with `AUDIT_DB=<file>`.

### Export kit: someone else runs the SQL

When someone else runs the export, send them `tools/export_kit/` instead of the repo. Any role
works: what it can read is collected, and the rest reads "the role can't see it" in the app. Zip the
folder and send it; its own `README.md` says how to install, sign in and run, and which roles and
privileges it needs. Inside:

- `run_export.py`: the export, on its own. It needs only `snowflake-connector-python` and
  `pyarrow`.
- `queries/`: every statement it runs, as plain `.sql`, with the shared parts pasted in.
  `index.json` holds each check's parameters.
- `grants.sql`: the grant script from "Roles and privileges" above.
- `verify/`: test queries, one file per app section, to paste into a worksheet and compare with
  what the app shows (see "Check the numbers yourself").
- `README.md`: how to run it, and "Roles and privileges".

They run `python run_export.py` (add `--credit-price 3.0` without invoice access) and send back
`sf-audit-out.zip`. You load it with `python tools/load_results.py sf-audit-out.zip`. The output is
the same as `tools/export_results.py`'s, so the app shows it the same way. `--mask` works the
same in both (see "Masking names"); `--validate` is in the full export only.

After changing any SQL in `app/queries` (or this README's "Roles and privileges"), refresh the
kit with `python tools/make_export_kit.py`. A test fails while the kit is out of date.
`python tools/make_export_kit.py --zip <folder outside the repo>` also writes `export_kit.zip`,
leaving out any `.env`, key file or results.

### Check the numbers yourself

Each app section has read-only test queries in `app/queries/verify/<section>.sql` (copied into the
kit's `verify/`). Each one recomputes a figure the app shows straight from `ACCOUNT_USAGE`. Set the
window, export date and price in its `p` CTE, run it in a worksheet, and compare. How it works' "Test
it yourself" section links each file.

## Masking names

Off by default. Two independent switches:

- **On screen:** `privacy.mask_user_identities` (Settings, "Mask user names and emails") shows user
  names and emails as `<8 hex> <first 2 characters>***` in the app, CSV and PDF. The data on disk
  is unchanged.
- **In the export:** `--mask` on `start.py`, `tools/first_run.py`, `tools/export_results.py` and the export kit, or
  `privacy.mask_fields` (Settings, "Mask in the next Refresh") for Refresh, replaces chosen kinds of
  names with tokens before any file is written, so neither the results folder nor the database ever
  holds the real names. A masked export keeps its results in memory until the end, so one that is
  stopped starts over (`--resume` has nothing to carry on from):

  ```
  python start.py --refresh --mask all
  python tools/export_results.py --out <folder> --mask warehouse,database,role
  python run_export.py --mask all            # in the export kit
  ```

  Kinds: `user`, `warehouse`, `database`, `schema`, `object` (tables, views, stages, pipes, streams,
  dynamic tables, functions, alerts, notebooks, procedures), `role`, `task`, `account`, `domain` (the company name from the email addresses,
  URLs, host names, storage paths), `ip`, `tag` (tag and query-tag values; keys stay), `other` (policies,
  integrations, shares, pools, services, agents, budgets, comments), or `all`. `user` also masks every
  email address, and the last names in them, inside any text. Column names stay.

How export masking works:

- A name becomes the same token in every check, lookup table, tag source and the manifest, for
  example `wh_3f2a9c1b`. Joins, `name (id)` labels, chargeback and per-name totals still add up.
- Full names (`DB.SCHEMA.TABLE`, a task's full name) are masked part by part. Free text (reasons,
  notes, error messages) gets the same tokens wherever a known name appears as a whole word.
- Tokens are salted at random on each export, so a common name such as `COMPUTE_WH` cannot be
  looked up from its token. `--mask-salt TEXT` keeps tokens the same across exports. The salt is
  never saved.
- System names stay: the `SNOWFLAKE` database and its views, `INFORMATION_SCHEMA`, `PUBLIC`, and
  the system roles (`ACCOUNTADMIN`, `SYSADMIN`, ...).
- There is no unmask key: a masked export stays masked. Settings says what the loaded data has
  masked. Snowsight links on masked names do not open the object. Settings that name objects
  (environment words for account names, cost-center tags on a warehouse) cannot match a token.

## API

The app's data comes from a local HTTP API under `/api`. Every route only reads, except the
Settings saves (`PUT /api/settings/...`) and `POST /api/refresh`, which starts an export.
`http://127.0.0.1:8010/docs` lists them all.

## If something fails

The export prints one line for a sign-in or setup failure: what Snowflake said, its error code, and
the fix.

| What you see | What to do |
|---|---|
| Step 1 exits 2 and names a missing credential | Fill in `.env`, or set the variables. |
| Step 1 exits 1 with `390144` or "JWT token is invalid" | The public key on the user does not match the private key file: `ALTER USER ... SET RSA_PUBLIC_KEY`. |
| "Incoming request with IP/Token … is not allowed to access Snowflake" | A network policy blocks the public address. Behind PrivateLink, set `SNOWFLAKE_HOST` to `<orgname>-<account_name>.privatelink.snowflakecomputing.com`; otherwise an admin adds the IP to the policy. |
| Step 1 exits 1 with `390100` or "Incorrect username or password" | Check `SNOWFLAKE_USER`, the key pair and that the user is enabled. |
| Step 1 exits 1 and names the role or the warehouse | The role is not granted to the user, or has no `USAGE` on the warehouse. |
| `ImportError` or "DLL load failed" | Run `python -m pip install -r requirements.txt` with the same `python`. |
| The export ends with "N failed" | Open `results/<time>/report.md`. Usually a grant is missing or the view is not in your edition. The app shows those checks as not run, with the grant. |
| Step 2 fails | The export is kept. Fix the problem, then run `python tools/load_results.py` (it loads the newest export; pass a folder to pick another). |
| Step 2 fails on Windows with a permission error | The app has the database open. Stop it, then rerun the load. |
| An export or load refuses a folder (exit 2) | The folder is inside the repo. Pick one outside it. |
| The app shows "No database yet" | Run `python start.py` (or `python tools/first_run.py`). |
| The app shows "config/settings.yml needs a fix" | Fix the setting and line it names. |
| The page says "The UI is not built" | The zip ships it built; in a git checkout without it, run `cd web && npm ci && npm run build`. |
| Spend by tag says the export cut a tag source | The account has more tagged objects than `--max-rows` (50,000). Export again with a higher `--max-rows`. |
| The app shows old or unexpected data | The first line `python -m app.api` prints names the database it opened. Set `AUDIT_DB` to pick one. |
| The load says `Out of Memory Error` | In `config/settings.local.yml`, lower `load.threads` (e.g. 1) and rerun the load. No new export needed. |
| Port 8010 is busy | `python -m app.api --port 8020`, `python start.py --port 8020`, or set `AUDIT_API_PORT`. |

## Repository

```
app/api          web server (FastAPI)
app/core         filters, prices, tags, masking, data access
app/queries      the SQL checks, one file each, with a header How it works reads
app/queries/verify  test queries per section, to check the app's numbers by hand
web/             UI source (React 18, TypeScript, Vite, Vitest)
app/web/dist     the built UI, committed; the server serves it
config/          settings, thresholds, materiality floors, docs links
tools/           export, load, lint and build scripts
tools/export_kit the standalone export to send to someone else (refresh: tools/make_export_kit.py)
tools/streamlit_deploy  optional deploy to Streamlit in Snowflake
tests/           pytest suite
start.py         one command: set up, sign in, export, load and open the app
docs/            overview.html and technical.html
snowflake-audit-app-knowledge-graph/  map of the code: start at index.md
```

## Tests

First run `pip install -r requirements-dev.txt`, then:

```
python tools/gate.py     # header lint, manifest, SQL parse, UI type check and tests, pytest
```

The tests run against a fake Snowflake account (`tests/fake_snowflake`): every check runs on it
through DuckDB, and at least 100 show a WARN or CRITICAL row. `python tools/sql_smoke.py` runs only
that part. The full pytest suite takes about 25 minutes and several GB of free memory.

### Fake data: the app without a Snowflake account

The fake account is code, not a file: `tests/fake_snowflake/` builds the `ACCOUNT_USAGE` views in
DuckDB. `data.py` and the `gap_*` files are the small account the tests use; the `demo_*.py` files
add a large one: 57 warehouses across 8 teams, about 120 users, tasks, pipes, AI use, policies and
partially tagged objects, with 90 days of history. No real names are in it.

To generate the demo database (needs only `requirements.txt`, a few minutes and several GB of free
memory), then start the app on it:

```
python tools/build_demo_db.py      # writes data/demo/db_audit_demo.duckdb, its export and a .coverage.json
AUDIT_DB=data/demo/db_audit_demo.duckdb python -m app.api
```

The same account can also be built as other kinds of account, to see every blocked and empty state:

```
python tools/build_demo_db.py --list                    # what the scenarios are
python tools/build_demo_db.py --scenario limited_role   # one of them, in data/demo/limited_role/
python tools/build_demo_db.py --scenario worst_case     # an account in trouble, to see the red and amber results
python tools/build_demo_db.py --scenario all            # all of them, one at a time, and data/demo/coverage_report.md
```

The report lists each scenario's counts, and any status a check's SQL can give that no scenario reaches.

In PowerShell, set the variable first: `$env:AUDIT_DB="data/demo/db_audit_demo.duckdb"`. Run the
build again after changing anything in `tests/fake_snowflake/`. `data/` is git-ignored.

The UI source is in `web/` (React 18, TypeScript strict, Vite). Changing it needs Node 20 or newer:

```
cd web && npm ci            # once
npm run dev                 # dev server on :5173, /api proxied to the app on :8010
npx tsc --noEmit            # type check
npx vitest run              # UI tests
npm run build               # writes app/web/dist
```

Commit the `web/` source first, then build and commit `app/web/dist`: the build stamps a hash of
the committed source into `dist/source-hash.txt`, and a test fails when the two differ.

## License

Dual-licensed under either of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
Unless you say otherwise, any contribution you submit is licensed the same way, with no extra terms.

The lineage diagram bundles dagre and React Flow (MIT) and the small libraries they use (MIT, ISC, BSD-3-Clause); [THIRD_PARTY.md](THIRD_PARTY.md) lists each with its licence text.
