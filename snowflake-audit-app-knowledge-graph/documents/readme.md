# README.md

The user manual: what the audit is, how to install, grant, export, load, run (locally or in Streamlit in Snowflake), read the numbers, configure, mask, troubleshoot and test (README.md:1-1065).

## Map of sections

```mermaid
flowchart LR
  QS[Quick start<br/>31-57] --> NEED[What you need<br/>69-86]
  NEED --> KEY[Make the key pair<br/>88-110]
  KEY --> SSO[Sign in through the browser<br/>112-151]
  SSO --> ROLES[Roles and privileges<br/>153-325]
  ROLES --> SET[Set up once<br/>327-371]
  SET --> RUN[Run<br/>373-612]
  RUN --> SIS[Run inside Snowflake<br/>614-651]
  RUN --> UPD[Update<br/>653-665]
  RUN --> SHOWS[What the app shows<br/>667-738]
  SHOWS --> NUM[What the numbers mean<br/>740-792]
  NUM --> CHK[What it checks<br/>794-811]
  CHK --> SETT[Settings<br/>813-843]
  SETT --> EXO[Export only / load only / kit<br/>845-900]
  EXO --> MASK[Masking names<br/>902-934]
  MASK --> FAIL[If something fails<br/>942-965]
  FAIL --> REPO[Repository + Tests<br/>967-1038]
```

| Section | What it describes | Lines |
|---|---|---|
| Intro | 313 read-only checks on ACCOUNT_USAGE / ORGANIZATION_USAGE through one small warehouse; results in local DuckDB; only export and Refresh query Snowflake; "needs confirmation" until run on a busy account | 1-29 |
| Quick start | `python start.py`, 30 days, prompts, `.env`, `--refresh`, `--windows` | 31-57 |
| What you need | Python 3.11+, a role, a small warehouse (4 workers), key pair / password / browser; probe of every source; Node not needed | 69-86 |
| Make the key pair | openssl commands, passphrase variant, `RSA_PUBLIC_KEY` | 88-110 |
| Roles and privileges | who sets up what, the grant script (copied into the kit's `grants.sql`), what each grant opens with check counts, how a missing grant shows | 153-325 |
| Set up once | venv on Windows / macOS / Linux, `.env` keys | 327-371 |
| Run | `first_run.py` (default 30 days), Refresh behaviour, `--validate`, export options, prices, INFORMATION_SCHEMA fallbacks (85 checks), today partial, own copies of views (`sources:`), data folder per OS | 373-612 |
| Run inside Snowflake | deploy role, `deploy.py --run`, no Refresh, access = all data, settings read-only, ~15 min warehouse cost, network allowlist; "Not yet run in Snowflake" | 614-651 |
| Update to a new version | zip or pull, keep `.env` and `settings.local.yml`, reinstall, re-export | 653-665 |
| What the app shows | 21 pages, global filters, URL hash state, "–" for not run, downloads, lenses (FinOps, Data engineer default, Governance, CTO, CFO), How it works | 667-738 |
| What the numbers mean | dollars = credits × effective price, cloud services after 10% adjustment, 8 statuses, possible waste vs savings never added, query attribution is not a total, materiality floors, thresholds, windows, 50,000 row cap, visibility | 740-792 |
| What it checks | 313 checks by area (62 cost, 102 access/security, 34 queries, 35 pipelines, 32 storage, 19 AI, 22 warehouses); ~170 sources; what no view holds | 794-811 |
| Settings | every `config/settings.yml` key; `settings.local.yml` overrides top-level keys, nested blocks replaced whole | 813-843 |
| Export only / load only | split machines, export kit contents, `make_export_kit.py`, verify queries | 845-900 |
| Masking names | on screen vs in export, kinds, salted tokens, system names kept, no unmask | 902-934 |
| API | everything reads except `PUT /api/settings/...` and `POST /api/refresh`; `/docs` | 936-940 |
| If something fails | 15 symptom → fix rows (390144, 390100, exit 2, port busy, OOM, ...) | 942-965 |
| Repository | folder map | 967-984 |
| Tests | gate, fake account, demo DB and scenarios, web commands, commit-then-build rule | 986-1038 |
| License | MIT or Apache-2.0 | 1040-1043 |

## Key facts it states

- Sign-in: key pair, then password, else the browser (`externalbrowser`, one check at a time; `ALLOW_ID_TOKEN` reuses one sign-in) (README.md:117-157; tools/export_results.py:347-356).
- Read-only: checks are `SELECT`, `WITH`, `SHOW`; deploy to Streamlit is the only step that creates objects (README.md:10-13). Enforced in code by `assert_read_only` (tools/export_results.py:303-308).
- A check that did not run shows "–" and the reason, never $0 (README.md:713-714, 777).
- Spend, change, waste and savings are never added together (README.md:707, 790-791).
- Prices: CLI → rate sheet → 90-day invoice rate → settings 3.00 / 2.00 (README.md:503-511).
- Data lives outside the repo; export / load refuse a folder inside it (README.md:601-618, 980).

## Who uses it

- The person running the audit (Quick start to Run), an admin (Roles and privileges), a viewer (What the app shows / numbers mean), a developer (Repository, Tests).
- `tools/make_export_kit.py` reads its "Roles and privileges" section to build the kit README and `grants.sql`, so editing that section changes shipped files (tools/make_export_kit.py:113-132).

## Inconsistencies noticed

- Title is the brand "Crosshire" (README.md:1). `brand.name` also titles the Streamlit app (tools/streamlit_deploy/deploy.py:44-48, 148) and names the export's Snowflake client (tools/export_results.py:344-345). Brand is a setting (README.md:853).
- Where the data goes: Snowflake, the local machine, the stage when deployed (README.md:64-73).
- "`first_run.py` takes `--windows` and the three prices" (README.md:463) but it also takes `--workers` (tools/first_run.py:84-87).
- `SNOWFLAKE_AUTHENTICATOR` is read by the export (tools/export_results.py:55, 331) but not documented in README or `.env.example`.
- Network allowlist: README says `*.snowflake.app` and WebSockets (README.md:657); the deploy README adds `*.snowflake.com` and `*.snowflakecomputing.app` (tools/streamlit_deploy/README.md:50).
