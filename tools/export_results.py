#!/usr/bin/env python3
"""Run the Snowflake checks (app/queries) against SNOWFLAKE.ACCOUNT_USAGE and write a results
folder (findings/, dims/, manifest.json, report.md) that tools/load_results.py loads.

    python tools/export_results.py --out DIR [--windows 30] [--credit-price 3.0]
    python tools/export_results.py --out DIR --windows 7 --validate    # LIMIT 0 on every check
    python tools/load_results.py DIR --db PATH
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shutil
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.core import config as app_config  # noqa: E402
from app.core import datasource  # noqa: E402
from app.core import masking as app_masking  # noqa: E402
from app.core import reasons as app_reasons  # noqa: E402
from app.core import registry as app_registry  # noqa: E402
from tools.export_shared import (  # noqa: E402
    QUERY_FEED_SCANS, _item_sql, _literal, account_privileges, error_code, fallback_blocked, has_monitor_usage,
    info_schema_db, normalise, not_assessed_rows, query_feed_gap, rate_sheet_sql, row_cap, run_cost,
    run_cost_lines, run_query_feed, run_shared_reads, shared_needs, shared_swap,
    run_shims, shim_gap_note, shims_in, short,
)
from tools.common import (  # noqa: E402
    DEFAULT_MAX_ROWS,
    blank_unflagged_waste,
    git_commit,
    window_aliases_map,
    window_plan,
    single_window_plan,
    window_sources,
)

TOOL_VERSION = "0.1.0"
SQL_DIR = ROOT / "app" / "queries"
DOTENV_PATH = ROOT / ".env"
ENV_VARS = (
    "SNOWFLAKE_ACCOUNT", "SNOWFLAKE_HOST", "SNOWFLAKE_USER", "SNOWFLAKE_PASSWORD", "SNOWFLAKE_AUTHENTICATOR",
    "SNOWFLAKE_PRIVATE_KEY_FILE", "SNOWFLAKE_PRIVATE_KEY_PASSPHRASE", "SNOWFLAKE_ROLE",
    "SNOWFLAKE_WAREHOUSE",
)
DAYS_PER_MONTH = 30.4
# One runaway statement must not block every check after it (and keep a warehouse running): a session cap.
DEFAULT_STATEMENT_TIMEOUT_S = 300  # 5 minutes; --statement-timeout 600 or 900 for heavy accounts
DEFAULT_WORKERS = 4

_HEADER_RE = re.compile(r"^--\s*([a-z_]+)\s*:\s*(.*)$")
_PARAM_RE = re.compile(r"(?<![:\w]):([a-z_][a-z0-9_]*)")
_INCLUDE_RE = re.compile(r"__INCLUDE_([a-z0-9_]+)__")
_COMMENT_RE = re.compile(r"--[^\n]*|/\*.*?\*/", re.S)
_READ_ONLY_RE = re.compile(r"^\s*(SELECT|WITH|SHOW)\b", re.I)
# settings `sources:`: SNOWFLAKE views read from the customer's own copies; set by run_export.
_SOURCES: dict[str, str] | None = None


class ExportConfigError(RuntimeError):
    """A whole-run problem, reported before any query runs."""


class ExportConnectionError(RuntimeError):
    """Sign-in or session setup failed: `str()` is the one line to print (error code, then the fix)."""


# ------------------------------------------------------------------------------------------
# Loading and rendering the SQL
# ------------------------------------------------------------------------------------------


def parse_header(text: str) -> dict[str, str]:
    """The leading `-- key: value` lines of a check file."""
    fields: dict[str, str] = {}
    key = None
    for line in text.splitlines():
        if not line.startswith("--"):
            break
        m = _HEADER_RE.match(line)
        if m and not line.startswith("--   "):
            key = m.group(1)
            fields[key] = m.group(2).strip()
        elif key and line.startswith("--   "):
            # A continuation line ("--   ...") belongs to the field above it.
            fields[key] = (fields[key] + " " + line[2:].strip()).strip()
    return fields


# --area names, and the check domain each one runs
AREAS = {"cost": "cost", "compute": "compute", "performance": "performance", "pipelines": "jobs_pipelines",
         "storage": "storage", "ai": "serving_ai", "governance": "governance_access"}


def lite_ids(sql_dir: Path = SQL_DIR) -> set[str]:
    """The checks a lite export runs (queries/lite.txt, one id a line); a standard export runs them too."""
    try:
        lines = (sql_dir / "lite.txt").read_text(encoding="utf-8").splitlines()
    except OSError:
        return set()
    return {x.strip() for x in lines if x.strip() and not x.lstrip().startswith("#")}


def parse_areas(areas) -> list[str]:
    """--area performance,cost (or several --area): the names, checked."""
    out = [a.strip().lower() for x in (areas or []) for a in str(x).split(",") if a.strip()]
    unknown = sorted(set(out) - set(AREAS))
    if unknown:
        raise ExportConfigError(f"no area called {', '.join(unknown)}; the areas are {', '.join(AREAS)}")
    return list(dict.fromkeys(out))


def load_checks(sql_dir: Path = SQL_DIR) -> dict[str, str]:
    """{query_id: sql text} for every checks/*.sql file."""
    out = {}
    for path in sorted((sql_dir / "checks").glob("*.sql")):
        text = path.read_text(encoding="utf-8")
        qid = parse_header(text).get("query_id")
        if qid != path.stem:
            raise ExportConfigError(f"{path.name}: header query_id {qid!r} must match the file name")
        out[qid] = text
    return out


def load_fallbacks(sql_dir: Path = SQL_DIR) -> dict[str, str]:
    """{query_id: sql text} for every fallback/*.sql file: the same check read from INFORMATION_SCHEMA,
    run when the role cannot read the check's ACCOUNT_USAGE views. Same columns as the check. A file
    with `-- shim: yes` is the check's own SQL with its views swapped for shims (expand_shims)."""
    out = {}
    for p in sorted((sql_dir / "fallback").glob("*.sql")):
        text = p.read_text(encoding="utf-8")
        out[p.stem] = expand_shims(p.stem, text, sql_dir) if parse_header(text).get("shim") == "yes" else text
    return out


# A string literal, a comment, or an ACCOUNT_USAGE view: only the view is swapped.
_VIEW_TOKEN_RE = re.compile(r"'(?:[^']|'')*'|--[^\n]*|/\*.*?\*/|\bSNOWFLAKE\.ACCOUNT_USAGE\.([A-Z_]+)\b", re.S | re.I)
SHIM_RANGES = {
    # The oldest day the 6-month table functions accept, and the 14-day ones.
    "__SHIM_6_MONTHS__": "DATEADD(day, 1, DATEADD(month, -6, CURRENT_DATE()))",
    "__SHIM_14_DAYS__": "DATEADD(day, -14, CURRENT_DATE())",
}


def load_shims(sql_dir: Path = SQL_DIR) -> dict[str, tuple[dict, str]]:
    """{VIEW: (header, body)} for every shims/*.sql file: an ACCOUNT_USAGE view rebuilt from
    INFORMATION_SCHEMA table functions, with the view's columns (NULL where the function has none)."""
    out = {}
    for p in sorted((sql_dir / "shims").glob("*.sql")):
        text = p.read_text(encoding="utf-8")
        body = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("--")).strip()
        for key, value in SHIM_RANGES.items():
            body = body.replace(key, value)
        out[p.stem.upper()] = (parse_header(text), body)
    return out


def expand_shims(qid: str, stub: str, sql_dir: Path = SQL_DIR) -> str:
    """The check's own SQL, includes pasted in, with each ACCOUNT_USAGE view replaced by __SHIM_<VIEW>__:
    the result of that shim, which the export runs once before the checks (run_shims). The header gets
    the shims' names, reads, needs and notes, and the check's pre-steps."""
    shims = load_shims(sql_dir)
    check = (sql_dir / "checks" / f"{qid}.sql").read_text(encoding="utf-8")
    lines = check.splitlines()
    start = 0
    while start < len(lines) and (lines[start].startswith("--") or not lines[start].strip()):
        start += 1  # the check's header; the fallback gets its own
    body = _INCLUDE_RE.sub(lambda m: (sql_dir / "common" / f"{m.group(1)}.sql").read_text(encoding="utf-8").strip(),
                           "\n".join(lines[start:]))
    used: list[str] = []

    def swap(m):
        view = m.group(1)
        if not view:
            return m.group(0)
        if view.upper() not in shims:
            raise ExportConfigError(f"fallback/{qid}.sql: no shim for ACCOUNT_USAGE.{view.upper()}")
        if view.upper() not in used:
            used.append(view.upper())
        return f"__SHIM_{view.upper()}__"

    body = _VIEW_TOKEN_RE.sub(swap, body)
    heads = [shims[v][0] for v in used]
    stub_head = parse_header(stub)
    notes = [h.get("note") for h in heads if h.get("note")] + ([stub_head["fallback_note"]] if stub_head.get("fallback_note") else [])
    lines = [f"-- query_id: {qid}",
             "-- shims: " + ", ".join(used),
             "-- reads: INFORMATION_SCHEMA table functions " + ", ".join(dict.fromkeys(
                 fn.strip() for h in heads
                 for fn in re.sub(r"INFORMATION_SCHEMA\.|\(table functions?\)", "", h.get("reads", "")).split(","))),
             "-- fallback_note: " + "; ".join(notes)]
    if any("MONITOR USAGE" in h.get("needs", "") for h in heads):
        lines.append("-- needs: MONITOR USAGE")
    if app_registry.by_id(qid).pre:
        lines.append("-- pre: " + "; ".join(app_registry.by_id(qid).pre))
    return "\n".join(lines) + "\n" + body.strip() + "\n"


def uses_query_feed(text: str) -> bool:
    """Whether a fallback reads the shared INFORMATION_SCHEMA query feed, directly or through its shim."""
    return any(t in text for t in ("__INCLUDE_is_query_history__", "__IS_QUERY_HISTORY_SCANS__",
                                   "__SHIM_QUERY_HISTORY__"))


def load_dims(sql_dir: Path = SQL_DIR) -> dict[str, str]:
    return {p.stem: p.read_text(encoding="utf-8") for p in sorted((sql_dir / "dims").glob("*.sql"))}


def load_tag_sources(sql_dir: Path = SQL_DIR) -> dict[str, str]:
    """{name: sql text} for every tag_sources/*.sql file: the raw tag and cost aggregates the loader
    turns into the tags tables (tools/build_tags.py)."""
    return {p.stem: p.read_text(encoding="utf-8") for p in sorted((sql_dir / "tag_sources").glob("*.sql"))}


def params_for(qid: str, thresholds: dict) -> dict:
    """The check's header defaults (period_days aside), overridden by config/thresholds.yml."""
    values = {k: v for k, v in app_registry.by_id(qid).param_defaults().items() if k != "period_days"}
    for name in list(values):
        override = (thresholds.get(qid) or {}).get(name, (thresholds.get("_all") or {}).get(name))
        if override is not None:
            values[name] = override
    return values


EGRESS_CHECK = "sf_cost_data_transfer_egress"


def transfer_rates(params: dict) -> dict:
    """The egress check's $/TB, so cost_lines prices the same bytes at the same rate."""
    return {"transfer_same_cloud_usd_tb": params.get("same_cloud_usd_per_tb"),
            "transfer_other_cloud_usd_tb": params.get("other_cloud_usd_per_tb")}


# The access log reads as far back as the rest of the export: its look-back is the export window.
LOOKBACK_FOLLOWS_WINDOW = {"sf_use_access_log", "sf_use_access_hours"}


def with_window(qid: str, params: dict, windows: int) -> dict:
    return {**params, "lookback_days": int(windows)} if qid in LOOKBACK_FOLLOWS_WINDOW else params


def longest_first(checks: dict, out_dir: Path, thresholds: dict) -> dict:
    """The checks in the order to start them, longest first, so a slow one never starts last while the other
    workers sit idle: by the time each took in the newest earlier export in the same folder, else a long
    lookback (180 days or more) first."""
    took: dict[str, float] = {}
    done = sorted((p for p in out_dir.parent.glob("*/manifest.json") if p.parent != out_dir),
                  key=lambda p: p.stat().st_mtime)
    if done:
        try:
            took = {q: float(f.get("duration_s") or 0) for q, f in json.loads(done[-1].read_text(encoding="utf-8"))["findings"].items()}
        except (OSError, ValueError, KeyError, AttributeError):
            took = {}

    def guess(q: str) -> float:
        if q in took:
            return took[q]
        try:
            return 300.0 if int(params_for(q, thresholds).get("lookback_days") or 0) >= 180 else 0.0
        except (KeyError, ValueError, TypeError):
            return 0.0
    return dict(sorted(checks.items(), key=lambda kv: -guess(kv[0])))


def _rendered(checks: dict, plan, thresholds: dict, ctx: dict, sql_dir: Path, windows: int):
    """Every check as it will run: at the days each window reads (a 90 label filled from 30 days runs at
    30), what the shared reads must cover."""
    for qid, text in checks.items():
        params = with_window(qid, params_for(qid, thresholds), windows)
        for _label, d in window_sources(plan):
            try:
                yield render(text, days=int(d), params=params, ctx=ctx, sql_dir=sql_dir)
            except Exception:  # noqa: BLE001 -- a check that cannot render fails on its own run, not here
                continue


def render(text: str, *, days: int, params: dict, ctx: dict, sql_dir: Path = SQL_DIR) -> str:
    """Resolve includes, context placeholders and :params into one runnable statement."""
    def include(m):
        return (sql_dir / "common" / f"{m.group(1)}.sql").read_text(encoding="utf-8").strip()

    sql = _INCLUDE_RE.sub(include, text)
    values = dict(params, period_days=days)
    sql = _PARAM_RE.sub(lambda m: _literal(values[m.group(1)]) if m.group(1) in values else m.group(0), sql)
    replacements = {
        "__AS_OF_DATE__": f"CAST('{ctx['as_of_date']}' AS DATE)",
        # Today, when the export keeps its partial day: a period comparison leaves it out on both sides.
        "__PARTIAL_DAY__": f"CAST('{ctx['partial_day']}' AS DATE)" if ctx.get("partial_day") else "CAST(NULL AS DATE)",
        "__ACCOUNT_ID__": _literal(ctx["account_id"]),
        "__CLOUD__": _literal(ctx["cloud"]),
        "__CREDIT_PRICE__": _literal(ctx.get("credit_price_usd")),
        "__AI_CREDIT_PRICE__": _literal(ctx.get("ai_credit_price_usd")),
        "__INFO_SCHEMA__": '"' + str(ctx.get("info_schema_db") or "").replace('"', '""') + '".INFORMATION_SCHEMA',
        "__STORAGE_PRICE_TB_MONTH__": _literal(ctx.get("storage_price_usd_tb_month")),
        # the egress check's defaults when the context has none
        "__TRANSFER_SAME_CLOUD_USD_TB__": _literal(ctx.get("transfer_same_cloud_usd_tb") or 20),
        "__TRANSFER_OTHER_CLOUD_USD_TB__": _literal(ctx.get("transfer_other_cloud_usd_tb") or 90),
        "__QUERY_SOURCE__": _literal(app_config.query_source()),
        # Task health checks leave out Snowflake's own tasks (SNOWFLAKE database) unless this is on.
        "__WITH_SNOWFLAKE_TASKS__": _literal(bool(ctx.get("include_snowflake_tasks", False))),
    }
    for key, value in replacements.items():
        sql = sql.replace(key, value)
    if QUERY_FEED_SCANS in sql:
        # The fallback's shared query feed ran before the checks, in slices; read them all.
        if not ctx.get("query_feed_ids"):
            raise ExportConfigError("the INFORMATION_SCHEMA query history did not run: "
                                    + str(ctx.get("query_feed_error") or "not started"))
        sql = sql.replace(QUERY_FEED_SCANS, " UNION ALL ".join(
            f"SELECT * FROM TABLE(RESULT_SCAN({_literal(i)}))" for i in ctx["query_feed_ids"]))
    for view in shims_in(sql):
        # A shim ran once before the checks; read its result.
        if not (ctx.get("shim_ids") or {}).get(view):
            raise ExportConfigError(f"the INFORMATION_SCHEMA stand-in for {view} did not run: "
                                    + str((ctx.get("shim_errors") or {}).get(view) or "not started"))
        sql = sql.replace(f"__SHIM_{view}__", (ctx.get("shim_sql") or {}).get(view)
                          or f"(SELECT * FROM TABLE(RESULT_SCAN({_literal(ctx['shim_ids'][view])})))")
    leftover = _PARAM_RE.findall(_COMMENT_RE.sub("", sql))
    if leftover:
        raise ExportConfigError(f"unresolved parameter(s): {sorted(set(leftover))}")
    return shared_swap(app_config.apply_sources(sql, _SOURCES).strip().rstrip(";"), ctx)


def assert_read_only(sql: str) -> None:
    """Refuse anything but one SELECT/WITH/SHOW statement: the export must never write."""
    body = _COMMENT_RE.sub("", sql).strip().rstrip(";")
    unquoted = re.sub(r"'(?:[^']|'')*'", "''", body)
    if not _READ_ONLY_RE.match(body) or ";" in unquoted:
        raise ExportConfigError("refusing a statement that is not a single SELECT, WITH or SHOW")


# ------------------------------------------------------------------------------------------
# Talking to Snowflake
# ------------------------------------------------------------------------------------------


def _load_env() -> dict:
    env = {k: v for k, v in os.environ.items() if k in ENV_VARS}
    if DOTENV_PATH.exists():
        for raw in DOTENV_PATH.read_text(encoding="utf-8-sig").splitlines():
            key, sep, value = raw.strip().removeprefix("export ").partition("=")
            key = key.strip()
            if sep and key in ENV_VARS and not env.get(key):
                env[key] = value.strip().strip("'\"")
    missing = [k for k in ("SNOWFLAKE_ACCOUNT", "SNOWFLAKE_USER") if not env.get(k)]
    if missing:
        raise ExportConfigError("missing " + ", ".join(missing) + " (environment or .env)")
    return env


_statement_timeout_s = DEFAULT_STATEMENT_TIMEOUT_S


def connect(env: dict | None = None):
    """A connector session pinned to UTC and tagged, so its own queries are easy to find, with a
    per-statement timeout."""
    import snowflake.connector  # only needed for a live export

    env = env or _load_env()
    kwargs = {
        # host: a PrivateLink address, where a network policy blocks the public one
        "account": env["SNOWFLAKE_ACCOUNT"], "host": env.get("SNOWFLAKE_HOST"), "user": env["SNOWFLAKE_USER"],
        "role": env.get("SNOWFLAKE_ROLE"), "warehouse": env.get("SNOWFLAKE_WAREHOUSE"),
        "session_parameters": {"TIMEZONE": "UTC", "QUERY_TAG": app_config.query_source(),
                               "STATEMENT_TIMEOUT_IN_SECONDS": int(_statement_timeout_s)},
        # The client name Snowflake logs per session; the connector wants it to start with a word character.
        "application": re.sub(r"\W+", "_", app_config.brand()["name"]).strip("_") or "Crosshire",
    }
    if env.get("SNOWFLAKE_PRIVATE_KEY_FILE"):
        kwargs["private_key_file"] = env["SNOWFLAKE_PRIVATE_KEY_FILE"]
        if env.get("SNOWFLAKE_PRIVATE_KEY_PASSPHRASE"):
            kwargs["private_key_file_pwd"] = env["SNOWFLAKE_PRIVATE_KEY_PASSPHRASE"]
    elif env.get("SNOWFLAKE_PASSWORD"):
        kwargs["password"] = env["SNOWFLAKE_PASSWORD"]
    else:
        kwargs["authenticator"] = env.get("SNOWFLAKE_AUTHENTICATOR", "externalbrowser")
        # Reuses one browser sign-in across sessions and runs, where the account allows it (ALLOW_ID_TOKEN).
        kwargs["client_store_temporary_credential"] = True
    return snowflake.connector.connect(**{k: v for k, v in kwargs.items() if v is not None})


# Columns the app reads in upper case; everything else is lower case.
UPPER_CASE_COLUMNS = {"access_grants_inventory": {"grantee": "GRANTEE"}}


def run_show(cur, sql: str) -> str | None:
    """Run a `-- pre:` SHOW so the check's RESULT_SCAN can read it, and return its query id. Never
    fetched: the connector refuses fetch_arrow_all on SHOW output, and the check reads it server side."""
    assert_read_only(sql)
    busy(sql)
    try:
        cur.execute(sql)
    finally:
        busy(None)
    return getattr(cur, "sfqid", None)


# Each SHOW runs once per export: RESULT_SCAN reads a result from any of the user's sessions for 24 h,
# and SHOW ... IN ACCOUNT can take minutes on a large account.
_SHOW_IDS: dict[str, str | list[str]] = {}


# SHOW ... IN ACCOUNT walks every schema (12 minutes for external tables on one large account). These run
# per schema instead, only in the schemas ACCOUNT_USAGE.TABLES says hold that kind of table, and the
# check reads the results as one UNION ALL. No such table: one schema that holds none, for the columns.
_SPLIT_SHOWS = {
    "SHOW EXTERNAL TABLES IN ACCOUNT": "table_type = 'EXTERNAL TABLE'",
    "SHOW DYNAMIC TABLES IN ACCOUNT": "UPPER(TO_VARCHAR(is_dynamic)) IN ('YES', 'TRUE')",
    "SHOW ICEBERG TABLES IN ACCOUNT": "UPPER(TO_VARCHAR(is_iceberg)) IN ('YES', 'TRUE')",
}
_MAX_SPLIT = 500  # more schemas than this: one SHOW ... IN ACCOUNT is cheaper
# Snowflake has no account-wide form of this one: it runs per database, then per schema while calls are left.
_FUTURE_GRANTS = "SHOW FUTURE GRANTS IN ACCOUNT"
_SHOW_SPLIT: dict[str, list[str]] = {}


def _ident(name: str) -> str:
    return '"' + str(name).replace('"', '""') + '"'


def split_shows(cur, shows) -> None:
    """Finds, per split SHOW, the schemas that hold its kind of table. TABLES lags up to 90 minutes,
    so a table made since then waits for the next export."""
    _SHOW_SPLIT.clear()
    if not hasattr(cur, "execute_async"):  # the test fake knows only SHOW ... IN ACCOUNT
        return
    if _FUTURE_GRANTS in shows:
        split_future_grants(cur)
    for stmt in [s for s in _SPLIT_SHOWS if s in shows]:
        try:
            rows = run_sql(cur, "SELECT DISTINCT table_catalog AS db, table_schema AS sch FROM SNOWFLAKE.ACCOUNT_USAGE.TABLES "
                                f"WHERE deleted IS NULL AND {_SPLIT_SHOWS[stmt]}").to_pylist()
        except Exception as exc:  # noqa: BLE001 -- no list: the one SHOW ... IN ACCOUNT runs as before
            step(f"  could not list schemas for {stmt} ({short(exc, 80)}); it runs account-wide")
            continue
        if len(rows) > _MAX_SPLIT:
            continue
        where = [f"{_ident(r['db'])}.{_ident(r['sch'])}" for r in rows] or ["SNOWFLAKE.ACCOUNT_USAGE"]
        _SHOW_SPLIT[stmt] = [stmt.replace("IN ACCOUNT", f"IN SCHEMA {w}") for w in where]
        for part in _SHOW_SPLIT[stmt]:
            assert_read_only(part)
        step(f"  {stmt}: {len(rows)} schemas hold one" + ("" if rows else "; none, so nothing to list"))


def split_future_grants(cur) -> None:
    """One SHOW per live database, then per schema, at most _MAX_SPLIT in all."""
    try:
        dbs = run_sql(cur, "SELECT DISTINCT database_name AS db FROM SNOWFLAKE.ACCOUNT_USAGE.DATABASES WHERE deleted IS NULL "
                           "AND UPPER(type) = 'STANDARD' ORDER BY 1").to_pylist()
        schemas = run_sql(cur, "SELECT DISTINCT catalog_name AS db, schema_name AS sch FROM SNOWFLAKE.ACCOUNT_USAGE.SCHEMATA "
                               "WHERE deleted IS NULL AND schema_name <> 'INFORMATION_SCHEMA' ORDER BY 1, 2").to_pylist()
    except Exception as exc:  # noqa: BLE001 -- no list: the check reads as not run
        step(f"  could not list databases for future grants ({short(exc, 80)})")
        return
    names = [r["db"] for r in dbs]
    parts = [f"SHOW FUTURE GRANTS IN DATABASE {_ident(d)}" for d in names]
    parts += [f"SHOW FUTURE GRANTS IN SCHEMA {_ident(r['db'])}.{_ident(r['sch'])}" for r in schemas if r["db"] in names]
    if not parts:
        return
    if len(parts) > _MAX_SPLIT:
        step(f"  future grants: {_MAX_SPLIT} of {len(parts)} databases and schemas are asked")
    _SHOW_SPLIT[_FUTURE_GRANTS] = parts[:_MAX_SPLIT]
    for part in _SHOW_SPLIT[_FUTURE_GRANTS]:
        assert_read_only(part)


def show_id(cur, stmt: str) -> str | list[str] | None:
    """The query id of this SHOW's result (a list for a split SHOW), run now only when this export
    has not run it yet."""
    if stmt not in _SHOW_IDS:
        qid = [run_show(cur, s) for s in _SHOW_SPLIT[stmt]] if stmt in _SHOW_SPLIT else run_show(cur, stmt)
        if qid:
            _SHOW_IDS[stmt] = qid
        return qid
    return _SHOW_IDS[stmt]


_LAST_QUERY_ID = re.compile(r"LAST_QUERY_ID\(\s*(-\d+)?\s*\)", re.IGNORECASE)
_SCAN_OF_LAST = re.compile(r"TABLE\(\s*RESULT_SCAN\(\s*LAST_QUERY_ID\(\s*(-\d+)?\s*\)\s*\)\s*\)", re.IGNORECASE)


def pin_result_scans(sql: str, show_ids: list[str | None]) -> str:
    """Swap LAST_QUERY_ID() / LAST_QUERY_ID(-n) for the SHOW's own query id, so RESULT_SCAN reads
    exactly that SHOW and nothing run in between. Left as is when an id is unknown."""
    def target(m: re.Match):
        n = int(m.group(1) or -1)
        return None if -n > len(show_ids) else show_ids[n]

    def union(m: re.Match) -> str:
        ids = target(m)
        if not isinstance(ids, list) or not any(ids):
            return m.group(0)
        return "(" + " UNION ALL ".join(f"SELECT * FROM TABLE(RESULT_SCAN('{q}'))" for q in ids if q) + ")"

    def swap(m: re.Match) -> str:
        qid = target(m)
        return f"'{qid}'" if qid and not isinstance(qid, list) else m.group(0)
    # a split SHOW: its per-schema results read as one
    sql = _SCAN_OF_LAST.sub(union, sql)
    return _LAST_QUERY_ID.sub(swap, sql)


def run_sql(cur, sql: str, qid: str | None = None) -> pa.Table:
    sql = app_config.apply_sources(sql, _SOURCES)
    assert_read_only(sql)
    busy(f"check {qid}" if qid else " ".join(sql.split())[:100])
    try:
        cur.execute(sql)
        table = cur.fetch_arrow_all()
    finally:
        busy(None)
    if table is None:
        cols = [d[0] for d in cur.description or []]
        table = pa.table({c: pa.array([], pa.null()) for c in cols})
    return normalise(table, UPPER_CASE_COLUMNS.get(qid or "", {}))


def default_workers() -> int:
    """1 with browser sign-in, where each extra session would ask the user to sign in again."""
    try:
        env = _load_env()
    except (ExportConfigError, OSError, UnicodeDecodeError):
        return DEFAULT_WORKERS
    browser = not env.get("SNOWFLAKE_PRIVATE_KEY_FILE") and not env.get("SNOWFLAKE_PASSWORD")         and env.get("SNOWFLAKE_AUTHENTICATOR", "externalbrowser").lower() == "externalbrowser"
    return 1 if browser else DEFAULT_WORKERS


def explain_connection_error(exc: Exception) -> str:
    """One line for a sign-in or session failure: what Snowflake said (with its code), then the fix."""
    text = " ".join(str(exc).split())
    code = error_code(exc)
    low = text.lower()
    if isinstance(exc, ImportError):
        fix = "install the connector: python -m pip install -r requirements.txt"
    elif isinstance(exc, (FileNotFoundError, PermissionError)) or "private key" in low or "pkcs" in low:
        fix = ("check SNOWFLAKE_PRIVATE_KEY_FILE points at the .p8 file "
               "(and SNOWFLAKE_PRIVATE_KEY_PASSPHRASE if it is encrypted)")
    elif code == "390144" or "jwt token is invalid" in low:
        fix = ("the public key on the user does not match this private key: "
               "ALTER USER <user> SET RSA_PUBLIC_KEY='<public key without the BEGIN/END lines>'")
    elif code in ("390100", "390101") or "incorrect username or password" in low:
        fix = "check SNOWFLAKE_USER and the key pair (or password); the user may be disabled or the key not attached"
    elif code in ("390189", "390201", "390186") or ("role" in low and "not granted" in low):
        fix = "the role in SNOWFLAKE_ROLE is not granted to this user: GRANT ROLE <role> TO USER <user>"
    elif code == "606" or "no active warehouse" in low:
        fix = ("set SNOWFLAKE_WAREHOUSE to a warehouse the role can use: "
               "GRANT USAGE ON WAREHOUSE <warehouse> TO ROLE <role>")
    # before the generic connect failure: Snowflake wraps this one in "Failed to connect to DB"
    elif "network policy" in low or code == "390422" or "is not allowed to access" in low:
        fix = ("the network policy blocks this address: behind PrivateLink set SNOWFLAKE_HOST to "
               "<orgname>-<account_name>.privatelink.snowflakecomputing.com, else ask the security admin to allow this IP")
    elif code in ("250001", "250003") or "failed to connect" in low or "could not connect" in low:
        fix = "check SNOWFLAKE_ACCOUNT (orgname-accountname, or locator.region), SNOWFLAKE_HOST and the network or proxy"
    else:
        fix = "check the SNOWFLAKE_* settings in .env"
    label = type(exc).__name__ + (f" {code}" if code else "")
    return f"{label}: {text[:200]} -- fix: {fix}"


def detect_edition(cur) -> dict:
    """The account's edition: read from ORGANIZATION_USAGE.ACCOUNTS when the role can, else inferred from
    features only Enterprise or higher has. {"edition": "STANDARD"|"ENTERPRISE"|...|None, "source",
    "evidence"}. A missing feature never proves Standard, so the fallback reports at most "ENTERPRISE"
    (meaning: at least) or None (unknown)."""
    try:
        rows = run_sql(cur, "SELECT edition FROM SNOWFLAKE.ORGANIZATION_USAGE.ACCOUNTS "
                            "WHERE account_locator = CURRENT_ACCOUNT() AND deleted_on IS NULL").to_pylist()
        edition = app_reasons.normalise_edition(next((r.get("edition") for r in rows if r.get("edition")), None))
        if edition:
            return {"edition": edition, "source": "organization_usage.accounts", "evidence": []}
    except Exception:  # noqa: BLE001 -- no ORGADMIN access is normal; fall back to feature evidence
        pass
    evidence: list[str] = []
    probes = (
        ("multi-cluster warehouse", "SELECT COUNT(*) AS n FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_EVENTS_HISTORY "
                                   "WHERE cluster_number > 1 AND timestamp >= DATEADD(day, -30, CURRENT_TIMESTAMP())"),
        ("masking policy", "SELECT COUNT(*) AS n FROM SNOWFLAKE.ACCOUNT_USAGE.MASKING_POLICIES WHERE deleted IS NULL"),
        ("time travel above 1 day", "SELECT COUNT(*) AS n FROM SNOWFLAKE.ACCOUNT_USAGE.TABLES "
                                    "WHERE retention_time > 1 AND deleted IS NULL"),
    )
    for name, sql in probes:
        try:
            row = run_sql(cur, sql).to_pylist()[0]
            if next(iter(row.values()), 0):
                evidence.append(name)
        except Exception:  # noqa: BLE001 -- a probe the role cannot read proves nothing
            continue
    if evidence:
        return {"edition": "ENTERPRISE", "source": "feature_evidence", "evidence": evidence}
    return {"edition": None, "source": None, "evidence": []}


def account_context(cur, *, as_of: dt.date, credit_price: float | None,
                    storage_price: float | None, ai_credit_price: float | None = None) -> dict:
    """Account id, cloud and the effective prices. Each price is the CLI value, else the invoice view,
    else config/settings.yml, else unpriced, and carries its own source; a price read from the invoice
    is invoice-derived, so a discount what-if never stacks on it. The AI price is for AI credits."""
    row = run_sql(cur, "SELECT CURRENT_ACCOUNT() AS a, CURRENT_REGION() AS r, "
                       "CURRENT_ACCOUNT_NAME() AS n, CURRENT_ORGANIZATION_NAME() AS o").to_pylist()[0]
    region = (row.get("r") or "").upper()
    # AWS_US_WEST_2, or PUBLIC.AWS_US_WEST_2 when the account sits in a region group.
    cloud = next((c for c in ("AWS", "AZURE", "GCP") if region.rsplit(".", 1)[-1].startswith(c)), None)
    try:
        settings = app_config.load_settings()
    except Exception:  # noqa: BLE001 -- a broken settings file must not block the export
        settings = {}
    prices = {"credit": [credit_price, "cli" if credit_price is not None else None],
              "storage": [storage_price, "cli" if storage_price is not None else None],
              "ai": [ai_credit_price, "cli" if ai_credit_price is not None else None]}
    by_type: dict = {}
    sheet: dict = {}
    storage_rate = None
    if any(v[0] is None for v in prices.values()):
        try:
            rates = run_sql(cur, org_rate_sql(row["a"], as_of)).to_pylist()
        except Exception as exc:  # noqa: BLE001 -- no ORGADMIN access is normal; fall back
            print(f"note: no org billing access ({short(exc, 120)}); using the prices in settings", file=sys.stderr)
            rates = []
        by_type = {r.get("usage_kind"): r for r in rates if r.get("rate") is not None}
        try:
            sheet = {r.get("usage_kind"): r for r in run_sql(cur, rate_sheet_sql(row["a"], as_of)).to_pylist()
                     if r.get("rate") is not None}
        except Exception:  # noqa: BLE001 -- the rate sheet is optional; the invoice average stands
            sheet = {}
        try:
            found_rate = run_sql(cur, storage_rate_sql(row["a"], as_of)).to_pylist()[0]
            storage_rate = found_rate if found_rate.get("rate") is not None else None
        except Exception:  # noqa: BLE001 -- no stored-bytes view: storage falls back to the settings price
            storage_rate = None
    invoice = {"credit": "compute", "storage": "storage", "ai": "ai"}
    setting = {"credit": "credit_price_usd", "storage": "storage_price_usd_tb_month", "ai": "ai_credit_price_usd"}
    for key, slot in prices.items():
        if slot[0] is not None:
            continue
        found = by_type.get(invoice[key]) if key != "storage" else storage_rate
        if key != "storage" and sheet.get(invoice[key]) is not None:
            slot[:] = [float(sheet[invoice[key]]["rate"]), "rate_sheet_daily"]
        elif found is not None:
            rate = float(found["rate"])
            slot[:] = [rate, "usage_in_currency_daily"]
        elif settings.get(setting[key]):
            slot[:] = [float(settings[setting[key]]), "settings"]
    # list storage is about $20-40 per TB-month; far outside that, a unit was misread somewhere
    if prices["storage"][0] is not None and not 5 <= prices["storage"][0] <= 100:
        print(f"note: storage price {prices['storage'][0]:.2f} USD per TB-month ({prices['storage'][1]}) is far from "
              "the usual 20-40; check it, or pass --storage-price", file=sys.stderr)
    return {"account_id": row["a"], "account_name": row.get("n") or row["a"], "true_account_name": row.get("n"),
            "organization_name": row.get("o"),
            "region": region,
            "cloud": cloud, "as_of_date": as_of.isoformat(),
            "credit_price_usd": prices["credit"][0], "price_source": prices["credit"][1],
            "storage_price_usd_tb_month": prices["storage"][0], "storage_price_source": prices["storage"][1],
            "ai_credit_price_usd": prices["ai"][0], "ai_price_source": prices["ai"][1],
            "rate_basis": {k: {"days": v.get("days"), "usage": v.get("usage")} for k, v in by_type.items()} or None,
            "include_snowflake_tasks": bool(settings.get("include_snowflake_tasks", False))}


def storage_rate_sql(account_locator: str, as_of: dt.date) -> str:
    """USD per TB-month of storage: the invoice's storage dollars over the TB actually stored on the same
    days (ORGANIZATION_USAGE.STORAGE_DAILY_HISTORY, in bytes). The invoice view's own storage USAGE unit is not documented (TB per
    day or a share of a TB-month), so it is never used; times 30 on it read 30 times too high."""
    end, start = f"CAST('{as_of.isoformat()}' AS DATE)", f"DATEADD(day, -90, CAST('{as_of.isoformat()}' AS DATE))"
    return f"""
WITH c AS (
  SELECT usage_date, SUM(usage_in_currency) AS usd
  FROM SNOWFLAKE.ORGANIZATION_USAGE.USAGE_IN_CURRENCY_DAILY
  WHERE account_locator = {_literal(account_locator)} AND currency = 'USD'
    AND LOWER(rating_type) = 'storage' AND LOWER(billing_type) = 'consumption'
    AND COALESCE(is_adjustment, FALSE) = FALSE AND COALESCE(LOWER(balance_source), '') <> 'overage'
    AND usage_date >= {start} AND usage_date < {end}
  GROUP BY 1
),
s AS (
  -- the org view the bill is made from: the same account and bytes (reader accounts too) as the $ above
  SELECT usage_date, SUM(average_bytes) / POWER(1024, 4) AS tb
  FROM SNOWFLAKE.ORGANIZATION_USAGE.STORAGE_DAILY_HISTORY
  WHERE account_locator = {_literal(account_locator)} AND service_type IN ('STORAGE', 'STORAGE_READER')
    AND usage_date >= {start} AND usage_date < {end}
  GROUP BY 1
)
SELECT SUM(c.usd) / NULLIF(SUM(s.tb), 0) * {DAYS_PER_MONTH} AS rate, COUNT(*) AS days
FROM c JOIN s ON s.usage_date = c.usage_date
"""


def org_rate_sql(account_locator: str, as_of: dt.date) -> str:
    """Effective USD per credit (and per TB-day of storage) over the last 90 days of the invoice view.

    Only priced consumption counts: rating_type compute or storage, billing_type consumption (rebates,
    support and deployment fees are not the price of a credit), not an adjustment, and not overage
    (on-demand overage is billed at another rate). AI service types are left out of the compute rate:
    they and rating_type AI_COMPUTE give the AI rate."""
    return f"""
-- AI service types billed as rating_type compute are AI credits too, at the contract's credit rate
SELECT CASE LOWER(rating_type) WHEN 'ai_compute' THEN 'ai'
         WHEN 'compute' THEN IFF(REGEXP_LIKE(COALESCE(service_type, ''), '(^|.*_)(AI|CORTEX|COCO|COWORK)(_.*|$)'), 'ai', 'compute')
         ELSE LOWER(rating_type) END AS usage_kind,
       SUM(usage_in_currency) / NULLIF(SUM(usage), 0) AS rate,
       SUM(usage) AS usage,
       COUNT(DISTINCT usage_date) AS days
FROM SNOWFLAKE.ORGANIZATION_USAGE.USAGE_IN_CURRENCY_DAILY
WHERE account_locator = {_literal(account_locator)} AND currency = 'USD'
  AND usage_date >= DATEADD(day, -90, CAST('{as_of.isoformat()}' AS DATE))
  AND usage_date < CAST('{as_of.isoformat()}' AS DATE)
  -- the view stores these in upper case (COMPUTE, CONSUMPTION)
  AND LOWER(rating_type) IN ('compute', 'storage', 'ai_compute')
  AND LOWER(billing_type) = 'consumption'
  AND COALESCE(is_adjustment, FALSE) = FALSE
  AND COALESCE(LOWER(balance_source), '') <> 'overage'
GROUP BY 1
"""


# ------------------------------------------------------------------------------------------
# What the role can read
# ------------------------------------------------------------------------------------------

_VIEW_SCHEMAS = {"ACCOUNT_USAGE", "ORGANIZATION_USAGE", "READER_ACCOUNT_USAGE", "DATA_SHARING_USAGE",
                 "TRUST_CENTER", "LOCAL"}


_BUSY: dict = {}  # thread name -> (what it waits on, since); each worker has its own


def busy(what: str | None) -> None:
    """What this thread waits on now; the heartbeat names the longest wait past a minute."""
    name = threading.current_thread().name
    if what is None:
        _BUSY.pop(name, None)
    else:
        _BUSY[name] = (what, time.monotonic())


def _heartbeat(every: int = 60) -> None:
    """Once a minute, while anything has run a minute or more: every busy worker, longest first, and on what."""
    while True:
        time.sleep(every)
        now = time.monotonic()
        waits = sorted(((now - since, name, what) for name, (what, since) in list(_BUSY.items())), reverse=True)
        if waits and waits[0][0] >= every:
            print(f"[{time.strftime('%H:%M:%S')}] still running, longest first:", flush=True)
            for secs, name, what in waits:
                print(f"    {name:<10} {int(secs):>5} s  {what}", flush=True)


def step(msg: str) -> None:
    """One timed progress line, so a long silent stretch says where the export is."""
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def _probe_all(cur, sqls: dict, failed: dict, with_code: bool = True, ids: dict | None = None) -> None:
    """Runs each probe statement and records the ones that fail. Sent all at once where the connector
    allows it: one by one over PrivateLink they took minutes. A cursor without execute_async (the
    test fake) runs them one by one."""
    def note(src: str, exc: Exception) -> None:
        code = error_code(exc)
        failed[src] = f"{short(exc)} (error {code})" if code and with_code else short(exc)

    conn = getattr(cur, "connection", None)
    if not (hasattr(cur, "execute_async") and hasattr(conn, "get_query_status_throw_if_error")):
        for src, sql in sqls.items():
            busy(sql)
            try:
                cur.execute(sql)
                if ids is not None and getattr(cur, "sfqid", None):
                    ids[src] = cur.sfqid
            except Exception as exc:  # noqa: BLE001 -- any error means the check cannot read it
                note(src, exc)
        busy(None)
        return
    pending = {}
    for src, sql in sqls.items():
        try:
            cur.execute_async(sql)
            pending[src] = cur.sfqid
        except Exception as exc:  # noqa: BLE001
            note(src, exc)
    busy(f"{len(pending)} probes")
    for src, qid in pending.items():
        try:
            while conn.is_still_running(conn.get_query_status(qid)):
                time.sleep(0.2)
            conn.get_query_status_throw_if_error(qid)
            if ids is not None:
                ids[src] = qid
        except Exception as exc:  # noqa: BLE001
            note(src, exc)
    busy(None)


def probe_visibility(cur, specs, *, as_of: dt.date) -> dict:
    """Which views and SHOW commands the role can read, before any check runs.

    Every source a check reads is opened with LIMIT 0 (a view) or run without fetching (a SHOW).
    Also compares the warehouses that billed in the last 30 days with those SHOW WAREHOUSES lists:
    SHOW returns only what the role holds a privilege on, so a gap means a partial view.
    Returns {"unreadable": {source: message}, "failed_pre": {statement: message}, "probed": n,
    "warehouses": {...}}.
    """
    views = sorted({(sch, name) for spec in specs for sch, name in spec.sources if sch in _VIEW_SCHEMAS})
    shows = sorted({stmt for spec in specs for stmt in spec.pre})
    out: dict = {"probed": len(views) + len(shows), "unreadable": {}, "failed_pre": {}, "warehouses": None}
    step(f"checking which of {len(views)} views and {len(shows)} SHOW commands the role can read")
    started = time.monotonic()
    _probe_all(cur, {f"{sch}.{name}": app_config.apply_sources(f"SELECT 1 FROM SNOWFLAKE.{sch}.{name} LIMIT 0", _SOURCES)
                     for sch, name in views}, out["unreadable"])
    step(f"  views done in {int(time.monotonic() - started)} s, {len(out['unreadable'])} not readable")
    started = time.monotonic()
    for stmt in shows:
        assert_read_only(stmt)
    split_shows(cur, shows)
    _probe_all(cur, {stmt: stmt for stmt in shows if stmt not in _SHOW_SPLIT}, out["failed_pre"], with_code=False, ids=_SHOW_IDS)
    for stmt, parts in _SHOW_SPLIT.items():
        part_ids, part_failed = {}, {}
        _probe_all(cur, {s: s for s in parts}, part_failed, with_code=False, ids=part_ids)
        if part_ids:  # a schema dropped since TABLES saw it fails alone; the rest still count
            _SHOW_IDS[stmt] = [part_ids[s] for s in parts if s in part_ids]
        else:
            out["failed_pre"][stmt] = next(iter(part_failed.values()), "failed")
    step(f"  SHOW commands done in {int(time.monotonic() - started)} s, {len(out['failed_pre'])} failed")
    if not any("SHOW WAREHOUSES" in st.upper() for st in out["failed_pre"]) and             "ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY" not in out["unreadable"]:
        try:
            step("comparing billed warehouses with SHOW WAREHOUSES")
            show_id = run_show(cur, "SHOW WAREHOUSES")
            row = run_sql(cur, pin_result_scans(f"""
SELECT COUNT(DISTINCT m.warehouse_name) AS metered,
       COUNT(DISTINCT IFF(s."name" IS NULL, m.warehouse_name, NULL)) AS missing_from_show
FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY m
LEFT JOIN TABLE(RESULT_SCAN(LAST_QUERY_ID())) s ON s."name" = m.warehouse_name
WHERE m.start_time >= DATEADD(day, -30, CAST('{as_of.isoformat()}' AS DATE))
  AND m.start_time < CAST('{as_of.isoformat()}' AS DATE)
  AND m.warehouse_name <> 'CLOUD_SERVICES_ONLY'""", [show_id])).to_pylist()[0]
            out["warehouses"] = {"metered": row["metered"], "missing_from_show": row["missing_from_show"]}
        except Exception as exc:  # noqa: BLE001 -- the probe is advice; it must not stop the export
            print(f"note: warehouse visibility probe failed ({short(exc, 100)})", file=sys.stderr)
    return out


def merge_visibility(before: dict, now: dict, specs) -> dict:
    """The last export's probe with this run's on top: what was probed again counts as probed now."""
    asked = {f"{sch}.{name}" for spec in specs for sch, name in spec.sources} | {st for spec in specs for st in spec.pre}
    out = dict(now)
    for k in ("unreadable", "failed_pre"):
        out[k] = {**{s: m for s, m in (before.get(k) or {}).items() if s not in asked}, **now[k]}
    out["probed"] = max(int(before.get("probed") or 0), now["probed"])
    out["warehouses"] = now.get("warehouses") or before.get("warehouses")
    return out


def _read_json(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def unreadable_sources(spec, visibility: dict) -> list[str]:
    """The sources of one check the probe found unreadable (views, and its own `pre` SHOW lines)."""
    bad = [f"{sch}.{name}" for sch, name in spec.sources if f"{sch}.{name}" in visibility["unreadable"]]
    return bad + [stmt for stmt in spec.pre if stmt in visibility["failed_pre"]]


# ------------------------------------------------------------------------------------------
# The export
# ------------------------------------------------------------------------------------------


# A shared block (app/queries/common) used by many checks runs once per export: each of its CTEs that a
# check names is read back with RESULT_SCAN. Only on a real connection; the test fake has no query ids.
_BLOCK_IDS: dict[str, str | None] = {}
_BLOCK_LOCKS: dict[str, threading.Lock] = {}
_BLOCK_GUARD = threading.Lock()
_CTE_NAME = re.compile(r"(?:^|,)\s*([a-z_][a-z0-9_]*)\s+AS\s*\(", re.IGNORECASE | re.MULTILINE)
_NOT_CACHED = ("is_query_history", "is_query_history_feed")  # fallbacks over INFORMATION_SCHEMA


def _block_result(cur, sql: str) -> str | None:
    """The query id of `sql`, run once per export (never fetched: the result stays in Snowflake)."""
    with _BLOCK_GUARD:
        lock = _BLOCK_LOCKS.setdefault(sql, threading.Lock())
    label = " ".join(sql.split())[5:90]
    if lock.locked():
        # another worker is running this block: say this one waits for it, not that it is stuck
        busy(f"waiting for a shared block another worker runs: {label}")
    with lock:
        if sql not in _BLOCK_IDS:
            busy("a shared block: " + label)
            try:
                assert_read_only(sql)
                cur.execute(app_config.apply_sources(sql, _SOURCES))
                _BLOCK_IDS[sql] = getattr(cur, "sfqid", None)
            except Exception:  # noqa: BLE001 -- the check then runs the block inline, as before
                _BLOCK_IDS[sql] = None
            finally:
                busy(None)
        return _BLOCK_IDS[sql]


def cache_blocks(cur, text: str, *, days: int, params: dict, ctx: dict, sql_dir: Path, show_ids: list) -> str:
    """`text` with each shared block swapped for RESULT_SCAN reads of the block's own CTEs the check uses."""
    if not hasattr(cur, "execute_async"):
        return text

    def swap(m: re.Match) -> str:
        name = m.group(1)
        if name in _NOT_CACHED:
            return m.group(0)
        block = (sql_dir / "common" / f"{name}.sql").read_text(encoding="utf-8").strip()
        body = "\n".join(line for line in block.splitlines() if not line.strip().startswith("--"))
        ctes = _CTE_NAME.findall(body)
        # the check plus every other block, expanded: a CTE one block reads from another counts as used
        rest = _INCLUDE_RE.sub(lambda o: " " if o.group(0) == m.group(0) else
                               (sql_dir / "common" / f"{o.group(1)}.sql").read_text(encoding="utf-8"), text)
        used = [c for c in ctes if re.search(rf"\b{re.escape(c)}\b", rest, re.IGNORECASE)] or ctes[-1:]
        # a block that reads another block's CTE (sf_use_query_metrics reads sf_use_ah) runs with that block
        deps = []
        for other in sorted({o.group(1) for o in _INCLUDE_RE.finditer(text)} - {name}):
            other_block = (sql_dir / "common" / f"{other}.sql").read_text(encoding="utf-8").strip()
            if any(re.search(rf"\b{re.escape(c)}\b", body, re.IGNORECASE) for c in _CTE_NAME.findall(other_block)):
                deps.append(other_block)
        rendered = pin_result_scans(render(",\n".join(deps + [block]), days=days, params=params, ctx=ctx,
                                           sql_dir=sql_dir), show_ids)
        reads = []
        for c in used:
            qid = _block_result(cur, f"WITH {rendered}\nSELECT * FROM {c}")
            if not qid:
                return m.group(0)
            reads.append(f"{c} AS (SELECT * FROM TABLE(RESULT_SCAN('{qid}')))")
        return ",\n".join(reads)
    return _INCLUDE_RE.sub(swap, text)


def _run_check(cur, qid: str, text: str, *, labels_days: list[tuple[int, int]], params: dict,
               ctx: dict, max_rows: int, sql_dir: Path, pre: list[str] | None = None) -> tuple[pa.Table, list[int]]:
    """One check over its windows, each cut at max_rows (row_cap gives it); returns the rows and the cut windows."""
    pre = app_registry.by_id(qid).pre if pre is None else pre
    tables, truncated = [], []
    for label, days in labels_days:
        show_ids = [show_id(cur, stmt) for stmt in pre]
        cached = cache_blocks(cur, text, days=days, params=params, ctx=ctx, sql_dir=sql_dir, show_ids=show_ids)
        sql = pin_result_scans(render(cached, days=days, params=params, ctx=ctx, sql_dir=sql_dir), show_ids)
        table = run_sql(cur, f"{sql}\nLIMIT {int(max_rows) + 1}", qid)
        if table.num_rows > max_rows:
            table, truncated = table.slice(0, max_rows), truncated + [label]
        if "window_days" in table.column_names:
            idx = table.column_names.index("window_days")
            table = table.set_column(idx, "window_days", pa.array([label] * table.num_rows, pa.int32()))
        tables.append(blank_unflagged_waste(qid, table))
    return pa.concat_tables(tables, promote_options="permissive"), truncated


def _run_source(cur, name: str, text: str, *, windows: int, ctx: dict, max_rows: int,
                sql_dir: Path, all_windows: bool = False) -> tuple[pa.Table, bool]:
    """One tag source over every window (a `-- windowed: yes` file) or once; window_days carries the label.
    Also returns whether any window was cut at max_rows."""
    windowed = parse_header(text).get("windowed", "no").strip().lower().startswith("yes")
    plan = window_plan(int(windows)) if all_windows else single_window_plan(int(windows))
    labels_days = window_sources(plan) if windowed else [(0, int(windows))]
    tables, cut = [], False
    for label, days in labels_days:
        sql = render(text, days=days, params={}, ctx=ctx, sql_dir=sql_dir)
        table = run_sql(cur, f"{sql}\nLIMIT {int(max_rows) + 1}", name)
        if table.num_rows > max_rows:
            table, cut = table.slice(0, max_rows), True
        if "window_days" in table.column_names:
            idx = table.column_names.index("window_days")
            table = table.set_column(idx, "window_days", pa.array([label] * table.num_rows, pa.int32()))
        tables.append(table)
    return pa.concat_tables(tables, promote_options="permissive"), cut


def access_history_setting() -> str:
    """config/settings.yml's access_history: direct, or shared (ACCESS_HISTORY read once)."""
    try:
        return str(app_config.load_settings()["access_history"])
    except Exception:  # noqa: BLE001 -- an unreadable settings file must not block the export
        return "direct"


def include_today_setting() -> bool:
    """config/settings.yml's include_today: keep today's partial day in the export."""
    try:
        return bool(app_config.load_settings()["include_today"])
    except Exception:  # noqa: BLE001 -- an unreadable settings file must not block the export
        return True


# ACCOUNT_USAGE lags up to 8 h (query attribution), so an hour after midnight the last day is unfinished.
LAG_HOURS = 8


RUN_INFO_FILE = "run.json"
PROGRESS_FILE = "progress.jsonl"
VISIBILITY_FILE = "visibility.json"  # a rerun keeps the last export's probe for the checks it does not run
# A check with one of these is done; a failed or timed-out one runs again on resume.
_DONE_STATUSES = ("ok", "empty", "not_assessed")


def write_run_info(work: Path, *, now: dt.datetime, windows: int, deep: bool, all_windows: bool, total: int,
                   lite: bool = False, areas: list | None = None) -> None:
    """What a resumed run must repeat exactly: the same cut-off, window and checks."""
    (work / RUN_INFO_FILE).write_text(json.dumps({"now": now.isoformat(), "windows": windows, "deep": deep, "lite": lite, "areas": areas or [],
                                                  "all_windows": all_windows, "total": total}), encoding="utf-8")


def read_run_info(work: Path) -> dict | None:
    try:
        return json.loads((work / RUN_INFO_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def resumed_entries(work: Path) -> dict:
    """{qid: entry} of the checks a cut-short run finished; ok/empty only when their file is there."""
    out: dict = {}
    try:
        lines = (work / PROGRESS_FILE).read_text(encoding="utf-8").splitlines()
    except OSError:
        return out
    for line in lines:
        try:
            rec = json.loads(line)
        except ValueError:
            continue  # the last line can be cut off by the stop
        entry = rec.get("entry") or {}
        status = entry.get("status")
        if status in _DONE_STATUSES and (status == "not_assessed" or (work / "findings" / f"{rec['qid']}.parquet").exists()):
            out[rec["qid"]] = entry
        else:
            out.pop(rec.get("qid"), None)
    return out


def _cutoff(now: dt.datetime, include_today: bool) -> dt.date:
    """The first day the export leaves out: the day after the last complete one (now minus the
    lag), or tomorrow when today's partial day is kept."""
    return (now + dt.timedelta(days=1) if include_today else now - dt.timedelta(hours=LAG_HOURS)).date()


def _visibility_lines(visibility: dict | None) -> list[str]:
    """The report's what-the-role-can-see block: unreadable sources and the warehouse gap."""
    if not visibility:
        return []
    lines = [f"role visibility: {visibility['probed']} sources probed, "
             f"{len(visibility['unreadable']) + len(visibility['failed_pre'])} unreadable"]
    lines += [f"- cannot read {src}: {_md_cell(msg, 140)}" for src, msg in visibility["unreadable"].items()]
    lines += [f"- cannot run {stmt}: {_md_cell(msg, 140)}" for stmt, msg in visibility["failed_pre"].items()]
    wh = visibility.get("warehouses")
    if wh and wh.get("missing_from_show"):
        lines.append(f"- {wh['missing_from_show']} of {wh['metered']} warehouses that billed in the last 30 days "
                     "are not in SHOW WAREHOUSES (dropped, or the role cannot see them: grant MONITOR)")
    return lines + [""]


def _md_cell(text, limit: int = 120) -> str:
    s = (text or "").replace("|", "\\|").replace("\n", " ")
    return s[:limit - 3] + "..." if len(s) > limit else s


def _price_line(manifest: dict) -> str:
    """One line: the credit price and where it came from, the edition, and the per-statement timeout."""
    pricing = manifest.get("pricing") or {}
    price = pricing.get("credit_price_usd")
    credit = (f"${price:.4g} per credit ({pricing.get('source')})" if price is not None
              else "no credit price: $ columns are empty")
    edition = (manifest.get("edition") or {}).get("edition") or "unknown"
    return f"price: {credit}  edition: {edition}  statement timeout: {manifest.get('statement_timeout_s')} s"


def load_sources() -> None:
    """Read settings `sources:` into _SOURCES before any statement runs, and say so."""
    global _SOURCES
    try:
        _SOURCES = app_config.load_settings().get("sources")
    except app_config.ConfigError as exc:  # a broken settings file must not block the export
        if getattr(exc, "key", None) == "sources":  # a bad copy name would quietly read the SNOWFLAKE views
            raise ExportConfigError(f"config/settings.yml: {exc}") from exc
        print(f"warning: config/settings.yml: {exc}; reading the SNOWFLAKE views themselves", file=sys.stderr)
        _SOURCES = None
    if _SOURCES:
        print("reading from your copies: " + ", ".join(f"SNOWFLAKE.{k} -> {v}" for k, v in _SOURCES.items()),
              file=sys.stderr)


def _minutes(s: float) -> str:
    return f"{s / 60:.1f} min" if s >= 60 else f"{s:.0f} s"


def _timing_lines(manifest: dict, top: int = 20) -> list[str]:
    """Where the time went: wall time per phase, how busy the workers were, timeouts, the slowest checks."""
    t = manifest.get("timings") or {}
    found = manifest["findings"]
    ran = [(q, f.get("duration_s") or 0.0, f) for q, f in found.items() if (f.get("duration_s") or 0) > 0]
    check_s = sum(s for _, s, _ in ran)
    timeouts = sorted(q for q, f in found.items() if f.get("cause") == "timeout")
    lines = ["## Timings", ""]
    if t:
        workers = t.get("workers") or 1
        lines.append(f"wall: {_minutes(t.get('wall_s') or 0)}  workers: {workers}  "
                     f"worker sign-ins: {_minutes(t.get('worker_sign_ins_s') or 0)}"
                     + (f"  kept from the stopped run: {t['resumed_checks']} checks" if t.get("resumed_checks") else ""))
        pool = (t.get("phases") or {}).get("checks")
        if pool:
            # 100% = every worker ran a check the whole time; low means a long tail or waits between checks.
            lines.append(f"check time: {_minutes(check_s)} over {_minutes(pool)} of checks phase "
                         f"= {check_s / (pool * workers):.0%} of {workers} workers busy")
        lines += ["", "| phase | time |", "|---|---|"]
        lines += [f"| {k} | {_minutes(v)} |" for k, v in (t.get("phases") or {}).items()]
    else:
        lines.append(f"check time: {_minutes(check_s)} (this export has no phase timings)")
    lines += ["", f"timed out ({manifest.get('statement_timeout_s')} s): {len(timeouts)}"
              + (" -- " + ", ".join(timeouts) if timeouts else ""), "",
              f"slowest {min(top, len(ran))} checks:", "", "| check | seconds | status | share of check time |",
              "|---|---|---|---|"]
    for q, s, f in sorted(ran, key=lambda r: -r[1])[:top]:
        lines.append(f"| {q} | {s:.0f} | {f['status']} | {s / check_s:.0%} |")
    lines += run_cost_lines(manifest.get("run_cost"), (manifest.get("pricing") or {}).get("credit_price_usd"))
    return lines + ["", "## Checks", ""]


def render_report(manifest: dict, started: str, finished: str) -> str:
    """report.md: one row per check, failed first, then not assessed, then the rest."""
    def rank(item):
        qid, f = item
        if f["status"] == "failed":
            return (0, qid)
        if f["status"] == "not_assessed":
            return (1, qid)
        rows = f.get("exported_rows") or 0
        return (2 if rows and f.get("not_assessed_rows") == rows else 3, qid)

    entries = sorted(manifest["findings"].items(), key=rank)
    by_status: dict[str, int] = {}
    for _, f in entries:
        by_status[f["status"]] = by_status.get(f["status"], 0) + 1
    lines = [
        "# Snowflake export report", "",
        f"days: {manifest['days']}  as of: {manifest['as_of_date']} "
        f"({'today partial' if manifest['includes_today'] else 'complete days only'})",
        f"started: {started}  finished: {finished}", "",
        _price_line(manifest), "",
    ] + (["read from your copies: " + ", ".join(f"SNOWFLAKE.{k} -> {v}" for k, v in manifest["sources"].items()), ""]
         if manifest.get("sources") else []) + [
        f"**{len(entries)} checks** -- " + ", ".join(f"{k}: {v}" for k, v in sorted(by_status.items())), "",
    ] + _visibility_lines(manifest.get("visibility")) + _timing_lines(manifest) + [
        "| check | domain | status | rows | not assessed rows | seconds | error |",
        "|---|---|---|---|---|---|---|",
    ]
    for qid, f in entries:
        lines.append(f"| {qid} | {f.get('domain')} | {f['status']} | {f.get('exported_rows')} | "
                     f"{f.get('not_assessed_rows')} | {f.get('duration_s')} | {_md_cell(f.get('error'))} |")
    return "\n".join(lines) + "\n"


def finish_folder(work: Path, out_dir: Path) -> None:
    """Moves the finished export into place. On Windows an antivirus or indexer scan of the files just
    written can refuse the rename for a few seconds: retry, then copy, so a finished export is never lost."""
    for _ in range(10):
        try:
            os.rename(work, out_dir)
            return
        except PermissionError:
            time.sleep(2)
    shutil.copytree(work, out_dir)
    shutil.rmtree(work, ignore_errors=True)


def run_export(out_dir: Path, *, windows: int = 30, max_rows: int | None = None,
               credit_price: float | None = None, storage_price: float | None = None,
               ai_credit_price: float | None = None, use_fallbacks: bool = False,
               only: list[str] | None = None, mask: list[str] | None = None, mask_salt: str | None = None,
               connect_fn=None, workers: int = 1,
               include_today: bool = False, progress=None, all_windows: bool = False,
               deep: bool = False, lite: bool = False, areas: list | None = None, resume: bool = False,
               access_history: str = "direct",
               now: dt.datetime | None = None, sql_dir: Path = SQL_DIR) -> dict:
    """Run every check into out_dir; a failed check is recorded, never fatal. `progress(i, n, qid, entry)`
    is called after each check. `workers` sessions run checks at once. `mask` lists the kinds of names to mask (app/core/masking.py); the files
    are kept in memory and written masked, so no real name is written; a masked run that stops starts over."""
    try:
        mask = app_masking.parse_kinds(mask)
    except ValueError as exc:
        raise ExportConfigError(str(exc)) from exc
    now = now or dt.datetime.now(dt.timezone.utc)
    as_of = _cutoff(now, include_today)
    if datasource.inside_repo(out_dir):
        raise ExportConfigError(f"{out_dir} is inside the repository; choose a folder outside it")
    load_sources()
    checks = load_checks(sql_dir)
    if only:
        unknown = sorted(set(only) - set(checks))
        if unknown:
            raise ExportConfigError(f"no Snowflake check for: {unknown}")
        checks = {q: checks[q] for q in only}
    areas = parse_areas(areas)
    if areas:
        doms = {AREAS[a] for a in areas}
        checks = {q: t for q, t in checks.items() if app_registry.by_id(q).domain in doms}
    # Lite runs the checks in lite.txt; standard adds the other standard ones; deep (the default) runs all.
    # Naming checks with --only runs them, whatever the level.
    lite = bool(lite) and not only
    skip_deep = (not deep or lite) and not only
    light = lite_ids(sql_dir)

    def left_out(q: str) -> str | None:
        if lite and q not in light:
            return "lite_check"
        return "deep_check" if skip_deep and q not in light and app_registry.by_id(q).tier == "deep" else None
    thresholds = app_config.load_thresholds()
    plan = window_plan(int(windows)) if all_windows else single_window_plan(int(windows))
    sources = window_sources(plan)
    aliases = window_aliases_map(plan)

    work = out_dir.with_name(out_dir.name + ".tmp")
    held: dict | None = {} if mask else None  # a masked export keeps its results in memory until they are masked
    kept = resumed_entries(work) if resume else {}
    if not resume:
        if work.exists():
            shutil.rmtree(work)
        (work / "findings").mkdir(parents=True)
        (work / "dims").mkdir()
        if not mask:  # a masked run keeps nothing on disk, so there is nothing to resume
            write_run_info(work, now=now, windows=int(windows), deep=not skip_deep, all_windows=all_windows,
                           total=len([q for q in checks if not left_out(q)]), lite=lite, areas=areas)
    elif kept:
        step(f"resuming: {len(kept)} checks already done are kept, the rest run now")

    # Seconds per phase of this run, for report.md: where a slow export spends its time.
    phases: dict[str, float] = {}
    clock = [time.monotonic()]
    run_started = clock[0]

    def lap(name: str) -> None:
        t = time.monotonic()
        phases[name] = round(t - clock[0], 1)
        clock[0] = t

    try:
        _SHOW_IDS.clear()
        _BLOCK_IDS.clear()
        step("signing in (a browser tab opens for SSO)")
        busy("the sign-in (finish it in the browser tab)")
        conn = (connect_fn or connect)()
        cur = conn.cursor()
        busy(None)
        step("signed in")
        lap("sign_in")
    except ExportConfigError:
        if not resume:
            shutil.rmtree(work, ignore_errors=True)
        raise
    except Exception as exc:  # noqa: BLE001 -- sign-in and session setup: one line, never a traceback
        if not resume:
            shutil.rmtree(work, ignore_errors=True)
        raise ExportConnectionError(explain_connection_error(exc)) from exc
    try:
        try:
            step("reading the account and its $ rates")
            ctx = account_context(cur, as_of=as_of, credit_price=credit_price, storage_price=storage_price,
                                  ai_credit_price=ai_credit_price)
            ctx.update(transfer_rates(params_for(EGRESS_CHECK, thresholds)))
            ctx["partial_day"] = (as_of - dt.timedelta(days=1)).isoformat() if include_today else None
            lap("account_and_rates")
        except Exception as exc:  # noqa: BLE001 -- the first statement failing is a session problem
            if not resume:
                shutil.rmtree(work, ignore_errors=True)
            raise ExportConnectionError(explain_connection_error(exc)) from exc
        before = _read_json(work / VISIBILITY_FILE) if kept else None
        # A rerun probes only what it runs; the kept checks keep the last export's probe.
        probe = [q for q in checks if not (before and (q in kept or left_out(q)))]
        visibility = probe_visibility(cur, [app_registry.by_id(q) for q in probe], as_of=as_of)
        if before:
            visibility = merge_visibility(before, visibility, [app_registry.by_id(q) for q in probe])
        lap("visibility_probes")
        step("detecting the edition")
        edition = detect_edition(cur)
        fallbacks = {q: t for q, t in load_fallbacks(sql_dir).items() if q in probe}
        ctx["info_schema_db"] = info_schema_db(cur) if fallbacks else None
        ctx["monitor_usage"] = has_monitor_usage(cur, ctx) if ctx["info_schema_db"] else False
        ctx["account_privileges"] = account_privileges(cur) if ctx["info_schema_db"] else set()
        to_run = [fb for q, fb in fallbacks.items()
                  if use_fallbacks or unreadable_sources(app_registry.by_id(q), visibility)]
        def render7(sql: str) -> str:
            return render(sql, days=7, params={}, ctx=ctx, sql_dir=sql_dir)

        if to_run:
            step(f"preparing fallbacks for {len(to_run)} checks whose views the role cannot read")
        if ctx["info_schema_db"] and any(uses_query_feed(fb) for fb in to_run):
            run_query_feed(cur, ctx, sql_dir, render7, assert_read_only)
        if ctx["info_schema_db"]:
            run_shims(cur, ctx, sorted({v for fb in to_run for v in shims_in(fb)}), load_shims(sql_dir),
                      render7, assert_read_only)
        lap("edition_and_fallbacks")
        # "shared": ACCESS_HISTORY and QUERY_HISTORY are each read once, as far back as the checks need
        # within the export's window, and those checks read that result; a check reading further back, and
        # "direct", read the views.
        if access_history == "shared" and checks:
            step("reading ACCESS_HISTORY and QUERY_HISTORY once for every check")
            run_shared_reads(cur, ctx, shared_needs(_rendered({q: t for q, t in checks.items() if not left_out(q) and q not in kept}, plan, thresholds, ctx, sql_dir, windows), cap=int(windows) + 1),
                             render7, assert_read_only)
            lap("shared_reads")
        findings: dict[str, dict] = {}
        total_checks = len([q for q in checks if q not in kept])  # kept results are not run again, so not counted
        step(f"running {total_checks} checks, {workers} at a time" + (f"; {len(kept)} kept from before" if kept else ""))
        lock = threading.Lock()
        connect_lock = threading.Lock()
        done = [0]
        local = threading.local()
        extra_conns: list = []
        sign_ins: list[float] = []

        def worker_cursor():
            # A SHOW pre-step and its RESULT_SCAN must share a session, so each thread has its own.
            if workers <= 1:
                return cur
            if not hasattr(local, "cur"):
                # One sign-in at a time: parallel browser (SSO) sign-ins block each other.
                with connect_lock:
                    step(f"signing in another session for {threading.current_thread().name}")
                    t0 = time.monotonic()
                    c = (connect_fn or connect)()
                    sign_ins.append(time.monotonic() - t0)
                with lock:
                    extra_conns.append(c)
                local.cur = c.cursor()
            return local.cur

        def run_one(qid: str, text: str) -> None:
            started = time.monotonic()
            spec = app_registry.by_id(qid)
            labels_days = sources if spec.windowed else [(0, int(windows))]
            blocked = unreadable_sources(spec, visibility)
            too_low = (app_reasons.edition_at_least(edition["edition"], "ENTERPRISE") is False
                       and app_reasons.needs_enterprise(spec.requires, spec.empty_if))
            if qid in kept:
                entry = kept[qid]  # done before the run was cut short: kept as it was
            elif left_out(qid):
                # Not run: left out of a lite or standard export on purpose.
                why = left_out(qid)
                entry = {"status": "not_assessed", "exported_rows": None, "truncated": False,
                         "truncated_windows": [], "columns": None, "not_assessed_rows": None,
                         "not_assessed_reason": why, "cause": why, "unreadable": [],
                         "error": "lite_check: not in a lite export; this export ran with --lite" if why == "lite_check"
                                  else "deep_check: a deep check; this export ran with --standard",
                         "duration_s": 0.0, "domain": _domain(qid, text)}
            elif too_low:
                # Not run: the account's edition lacks the feature, and a grant changes nothing.
                entry = {"status": "not_assessed", "exported_rows": None, "truncated": False,
                         "truncated_windows": [], "columns": None, "not_assessed_rows": None,
                         "not_assessed_reason": "edition_too_low", "cause": "edition_too_low",
                         "unreadable": [],
                         "error": f"edition_too_low: needs Enterprise Edition or higher; this account is "
                                  f"{edition['edition']}",
                         "duration_s": 0.0, "domain": _domain(qid, text)}
            elif (blocked or use_fallbacks) and qid in fallbacks and ctx.get("info_schema_db"):
                # The role cannot read ACCOUNT_USAGE here: read the same check from INFORMATION_SCHEMA.
                fb = fallbacks[qid]
                head = parse_header(fb)
                note = head.get("fallback_note")
                feed_gap = query_feed_gap(ctx) if uses_query_feed(fb) else None
                if feed_gap:
                    note = f"{note}; {feed_gap}"
                gaps = shim_gap_note(shims_in(fb), ctx)
                if gaps:
                    note = f"{note}; {gaps}"
                try:
                    blocked_why = fallback_blocked(head, ctx)
                    if blocked_why:
                        raise ExportConfigError(blocked_why)
                    params = with_window(qid, params_for(qid, thresholds), windows)
                    cap = row_cap(params, max_rows, DEFAULT_MAX_ROWS)
                    table, truncated = _run_check(
                        worker_cursor(), qid, fb, labels_days=labels_days, params=params,
                        ctx=ctx, max_rows=cap, sql_dir=sql_dir,
                        pre=[x.strip() for x in head.get("pre", "").split(";") if x.strip()])
                    app_masking.save_table(table, work / "findings" / f"{qid}.parquet", held)
                    entry = {"status": "ok" if table.num_rows else "empty",
                             "exported_rows": table.num_rows, "truncated": bool(truncated),
                             "truncated_windows": truncated, "max_rows": cap, "columns": table.column_names,
                             "not_assessed_rows": not_assessed_rows(table), "error": None}
                except Exception as exc:  # noqa: BLE001 -- the fallback failing: the role gap, or a real failure
                    why = fallback_blocked(head, ctx)
                    cause = "no_access" if why or "role_cannot_see" in str(exc) else app_reasons.classify_error(str(exc), error_code(exc))
                    if cause == "no_access":
                        entry = {"status": "not_assessed", "exported_rows": None, "truncated": False,
                                 "truncated_windows": [], "columns": None, "not_assessed_rows": None,
                                 "not_assessed_reason": "role_cannot_see", "cause": "no_access",
                                 "error": why or f"role_cannot_see; the INFORMATION_SCHEMA fallback failed too: {short(exc, 300)}"}
                    else:  # a timeout or a fault in the fallback is not "the role can't see it"
                        entry = {"status": "failed", "exported_rows": None, "truncated": False,
                                 "truncated_windows": [], "columns": None, "not_assessed_rows": None,
                                 "error": f"the INFORMATION_SCHEMA fallback failed: {short(exc, 300)}",
                                 "error_code": error_code(exc), "cause": cause}
                entry.update({"source": "information_schema", "source_reads": head.get("reads"),
                              "source_note": note, "unreadable": blocked,
                              "duration_s": round(time.monotonic() - started, 3), "domain": _domain(qid, text)})
            elif blocked:
                # Not run: reading it would error, and "nothing found" would be a false all-clear.
                entry = {"status": "not_assessed", "exported_rows": None, "truncated": False,
                         "truncated_windows": [], "columns": None, "not_assessed_rows": None,
                         "not_assessed_reason": "role_cannot_see", "cause": "no_access",
                         "unreadable": blocked,
                         "error": ("role_cannot_see: " + "; ".join(
                             f"{src}: " + {**visibility["unreadable"], **visibility["failed_pre"]}.get(src, "unreadable")
                             for src in blocked))[:500],
                         "duration_s": 0.0, "domain": _domain(qid, text)}
            else:
                try:
                    params = with_window(qid, params_for(qid, thresholds), windows)
                    cap = row_cap(params, max_rows, DEFAULT_MAX_ROWS)
                    table, truncated = _run_check(
                        worker_cursor(), qid, text, labels_days=labels_days, params=params,
                        ctx=ctx, max_rows=cap, sql_dir=sql_dir)
                    app_masking.save_table(table, work / "findings" / f"{qid}.parquet", held)
                    entry = {"status": "ok" if table.num_rows else "empty",
                             "exported_rows": table.num_rows, "truncated": bool(truncated),
                             "truncated_windows": truncated, "max_rows": cap, "columns": table.column_names,
                             "not_assessed_rows": not_assessed_rows(table), "error": None}
                except Exception as exc:  # noqa: BLE001 -- one check's failure must not stop the rest
                    entry = {"status": "failed", "exported_rows": None, "truncated": False,
                             "truncated_windows": [], "columns": None, "not_assessed_rows": None,
                             "error": str(exc)[:500], "error_code": error_code(exc),
                             "cause": app_reasons.classify_error(str(exc), error_code(exc))}
                entry["duration_s"] = round(time.monotonic() - started, 3)
                entry["domain"] = _domain(qid, text)
            with lock:
                findings[qid] = entry
                if qid not in kept and not mask:
                    with open(work / PROGRESS_FILE, "a", encoding="utf-8") as fh:
                        fh.write(json.dumps({"qid": qid, "entry": entry}, default=str) + "\n")
                if qid not in kept:
                    done[0] += 1
                    if progress:
                        progress(done[0], total_checks, qid, entry)

        ordered = longest_first(checks, out_dir, thresholds)
        try:
            if workers <= 1:
                for qid, text in ordered.items():
                    run_one(qid, text)
            else:
                with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="worker") as pool:
                    for f in [pool.submit(run_one, q, t) for q, t in ordered.items()]:
                        f.result()
        finally:
            session_ids = [getattr(conn, "session_id", None)] + [getattr(c, "session_id", None) for c in extra_conns]
            for c in extra_conns:
                try:
                    c.close()
                except Exception:  # noqa: BLE001 -- closing a worker session must not hide the result
                    pass
        lap("checks")
        tag_sources_ok: list[str] = []
        tag_sources_failed: dict[str, str] = {}
        tag_sources_cut: list[str] = []
        (work / "tags_src").mkdir(exist_ok=True)  # a resumed run may have it already
        for name, text in load_tag_sources(sql_dir).items():
            try:
                table, cut = _run_source(cur, name, text, windows=int(windows), ctx=ctx, max_rows=max_rows or DEFAULT_MAX_ROWS, sql_dir=sql_dir,
                                            all_windows=all_windows)
                app_masking.save_table(table, work / "tags_src" / f"{name}.parquet", held)
                tag_sources_ok.append(name)
                if cut:
                    tag_sources_cut.append(name)
                    print(f"warning: tag source {name} was cut at {max_rows or DEFAULT_MAX_ROWS} rows; spend by tag can read low", file=sys.stderr)
            except Exception as exc:  # noqa: BLE001 -- a missing source leaves the tag tables unbuilt, never fatal
                tag_sources_failed[name] = str(exc)[:300]
                print(f"warning: tag source {name} failed: {str(exc)[:200]}", file=sys.stderr)
        lap("tag_sources")
        dims_ok = []
        for name, text in load_dims(sql_dir).items():
            try:
                table = run_sql(cur, render(text, days=int(windows), params={}, ctx=ctx, sql_dir=sql_dir))
                app_masking.save_table(table, work / "dims" / f"{name}.parquet", held)
                dims_ok.append(name)
            except Exception as exc:  # noqa: BLE001 -- a missing dim falls back to the loader's stub
                print(f"warning: dim {name} failed: {str(exc)[:200]}", file=sys.stderr)
        lap("dims")
        # Last, so it sees every statement of this run: INFORMATION_SCHEMA has no lag.
        step("reading what this run cost")
        cost = run_cost(cur, ctx.get("info_schema_db") or info_schema_db(cur), now, app_config.query_source(),
                        session_ids, ctx.get("cloud"))
        lap("run_cost")
    finally:
        conn.close()

    manifest = {
        "tool": "tools/export_results.py", "tool_version": TOOL_VERSION,
        "git_commit": git_commit(),
        "as_of": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        # The first day left out; with includes_today, today up to as_of is in and partial.
        "as_of_date": as_of.isoformat(), "includes_today": include_today, "mode": "query",
        # The last day the windows fully cover, and the lag that set the cut-off.
        "last_complete_day": ((now - dt.timedelta(hours=LAG_HOURS)).date() - dt.timedelta(days=1)).isoformat(),
        "export_date": now.date().isoformat(), "lag_hours": LAG_HOURS, "visibility": visibility,
        "sources": _SOURCES or {},
        "edition": edition, "statement_timeout_s": int(_statement_timeout_s), "deep": not skip_deep, "lite": lite, "areas": areas,
        "monitor_usage": ctx.get("monitor_usage"),
        "manage_grants": bool({"ACCOUNTADMIN", "MANAGE GRANTS"} & (ctx.get("account_privileges") or set())),
        "windows": [w for w, _ in plan], "window_coverage": {str(w): d for w, d in plan},
        "window_aliases": {str(a): str(s) for a, s in aliases.items()}, "days": int(windows),
        "account": {"id": ctx["account_id"], "name": ctx["account_name"], "account_name": ctx.get("true_account_name"),
                    "organization_name": ctx.get("organization_name"), "cloud": ctx["cloud"],
                    "region": ctx["region"]},
        "pricing": {"source": ctx["price_source"], "credit_price_usd": ctx["credit_price_usd"],
                    "storage_price_usd_tb_month": ctx["storage_price_usd_tb_month"],
                    "storage_source": ctx["storage_price_source"],
                    "ai_credit_price_usd": ctx.get("ai_credit_price_usd"), "ai_source": ctx.get("ai_price_source"),
                    "rate_basis": ctx["rate_basis"]},
        "max_rows": max_rows or DEFAULT_MAX_ROWS, "masked": mask, "include_snowflake_tasks": bool(ctx.get("include_snowflake_tasks")),
        "findings": dict(sorted(findings.items())),
        "dims": {"available": dims_ok},
        "tag_sources": {"available": tag_sources_ok, "failed": tag_sources_failed, "truncated": tag_sources_cut},
        # This run only: a resumed export's kept checks keep the seconds of the run that did them.
        "run_cost": cost,
        "timings": {"workers": workers, "wall_s": round(time.monotonic() - run_started, 1), "phases": phases,
                    "worker_sign_ins_s": round(sum(sign_ins), 1), "resumed_checks": len(kept)},
    }
    manifest = app_masking.mask_folder(work, mask, mask_salt, manifest, held)
    (work / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    finished = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    (work / "report.md").write_text(
        render_report(manifest, now.strftime("%Y-%m-%dT%H:%M:%SZ"), finished), encoding="utf-8")
    if out_dir.exists():
        shutil.rmtree(out_dir)
    finish_folder(work, out_dir)
    return manifest


def _source_keys(spec) -> list[str]:
    """A check's sources as the grant table names them: ACCOUNT_USAGE.QUERY_HISTORY, SHOW WAREHOUSES."""
    return [f"SHOW {name}" if sch == "SHOW" else f"{sch}.{name}" for sch, name in spec.sources if sch != "FUNCTION"]


CAUSE_TITLES = {
    "no_access": "The role can't read it",
    "view_missing": "Not in this account",
    "edition_too_low": "Needs a higher Snowflake edition (no grant changes this)",
    "timeout": "Timed out",
}


def run_validate(out_dir: Path, *, windows: int = 7, only: list[str] | None = None,
                 credit_price: float | None = None, storage_price: float | None = None,
                 ai_credit_price: float | None = None,
                 connect_fn=None, include_today: bool = False, now: dt.datetime | None = None,
                 sql_dir: Path = SQL_DIR) -> dict:
    """Run every check and dim with LIMIT 0 (compiles and binds, reads no rows). Each statement is ok,
    unreadable (the role, the account or the edition cannot read a source: not a fault) or failed (a
    real SQL error). Writes validate.json and validate.md into out_dir."""
    now = now or dt.datetime.now(dt.timezone.utc)
    as_of = _cutoff(now, include_today)
    if datasource.inside_repo(out_dir):
        raise ExportConfigError(f"{out_dir} is inside the repository; choose a folder outside it")
    load_sources()
    checks = load_checks(sql_dir)
    if only:
        unknown = sorted(set(only) - set(checks))
        if unknown:
            raise ExportConfigError(f"no Snowflake check for: {unknown}")
        checks = {q: checks[q] for q in only}
    thresholds = app_config.load_thresholds()
    try:
        _SHOW_IDS.clear()
        _BLOCK_IDS.clear()
        step("signing in (a browser tab opens for SSO)")
        busy("the sign-in (finish it in the browser tab)")
        conn = (connect_fn or connect)()
        cur = conn.cursor()
        busy(None)
        step("signed in")
    except ExportConfigError:
        raise  # a missing .env setting is a config error (exit 2), not a connection error
    except Exception as exc:  # noqa: BLE001 -- sign-in and session setup: one line, never a traceback
        raise ExportConnectionError(explain_connection_error(exc)) from exc
    results: dict[str, dict] = {}
    try:
        try:
            step("reading the account and its $ rates")
            ctx = account_context(cur, as_of=as_of, credit_price=credit_price, storage_price=storage_price,
                                  ai_credit_price=ai_credit_price)
            ctx.update(transfer_rates(params_for(EGRESS_CHECK, thresholds)))
        except Exception as exc:  # noqa: BLE001
            raise ExportConnectionError(explain_connection_error(exc)) from exc
        visibility = probe_visibility(cur, [app_registry.by_id(q) for q in checks], as_of=as_of)
        step("detecting the edition")
        edition = detect_edition(cur)
        jobs = [(qid, text, app_registry.by_id(qid).pre, params_for(qid, thresholds)) for qid, text in checks.items()]
        jobs += [(f"dim:{name}", text, [], {}) for name, text in load_dims(sql_dir).items()]
        for qid, text, pre, params in jobs:
            spec = app_registry.by_id(qid) if not qid.startswith("dim:") else None
            try:
                show_ids = [show_id(cur, stmt) for stmt in pre]
                sql = pin_result_scans(render(text, days=int(windows), params=params, ctx=ctx, sql_dir=sql_dir), show_ids)
                assert_read_only(sql)
                cur.execute(f"{sql}\nLIMIT 0")
                results[qid] = {"status": "ok", "cause": None, "error": None, "error_code": None,
                                "sources": [], "grants": []}
            except Exception as exc:  # noqa: BLE001 -- record and go on to the next check
                code = error_code(exc)
                cause = app_reasons.classify_error(str(exc), code)
                if (cause in ("no_access", "view_missing") and spec is not None
                        and app_reasons.edition_at_least(edition["edition"], "ENTERPRISE") is False
                        and app_reasons.needs_enterprise(spec.requires, spec.empty_if, spec.sources)):
                    cause = "edition_too_low"
                sources: list[str] = []
                if spec is not None and cause in ("no_access", "view_missing"):
                    sources = unreadable_sources(spec, visibility) or _source_keys(spec)
                results[qid] = {"status": "failed" if cause == "sql_error" else "unreadable", "cause": cause,
                                "error": str(exc)[:500], "error_code": code, "sources": sources,
                                "grants": app_reasons.grants_for(sources) if cause == "no_access" else []}
    finally:
        conn.close()
    summary = {"as_of_date": as_of.isoformat(), "days": int(windows), "visibility": visibility,
               "edition": edition, "checks": dict(sorted(results.items()))}
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "validate.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    (out_dir / "validate.md").write_text(render_validate(summary), encoding="utf-8")
    return summary


def validate_groups(summary: dict) -> dict:
    """{"ok": [ids], "failed": {id: entry}, "unreadable": {cause: {"checks": [ids], "grants": [lines]}}}."""
    out: dict = {"ok": [], "failed": {}, "unreadable": {}}
    for qid, entry in summary["checks"].items():
        if entry["status"] == "ok":
            out["ok"].append(qid)
        elif entry["status"] == "failed":
            out["failed"][qid] = entry
        else:
            group = out["unreadable"].setdefault(entry["cause"], {"checks": [], "grants": []})
            group["checks"].append(qid)
            for line in entry.get("grants") or []:
                if line not in group["grants"]:
                    group["grants"].append(line)
    return out


def render_validate(summary: dict) -> str:
    """validate.md: real SQL errors first, then the unreadable checks grouped by cause with the one
    GRANT for each, then what the role sees."""
    groups = validate_groups(summary)
    n = len(summary["checks"])
    unreadable = sum(len(g["checks"]) for g in groups["unreadable"].values())
    lines = ["# Snowflake validate report (LIMIT 0)", "",
             f"days: {summary['days']}  as of: {summary['as_of_date']}", "",
             f"**{n} statements**: {len(groups['ok'])} ok, {unreadable} not readable by this role or account, "
             f"{len(groups['failed'])} SQL errors", ""]
    edition = (summary.get("edition") or {}).get("edition")
    if edition:
        lines += [f"edition: {edition}", ""]
    if groups["failed"]:
        lines += ["## SQL errors (a fault in the statement: fix these)", "",
                  "| check | error code | error |", "|---|---|---|"]
        for qid, f in groups["failed"].items():
            lines.append(f"| {qid} | {f.get('error_code') or ''} | {_md_cell(f.get('error'))} |")
        lines.append("")
    for cause, group in groups["unreadable"].items():
        lines += [f"## {CAUSE_TITLES.get(cause, cause)}: {len(group['checks'])} statements", ""]
        if group["grants"]:
            lines += ["```sql", *group["grants"], "```", ""]
        lines += [", ".join(group["checks"]), ""]
    lines += _visibility_lines(summary.get("visibility"))
    return "\n".join(lines) + "\n"


def _domain(qid: str, text: str) -> str:
    return app_registry.by_id(qid).domain


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--out", required=True, type=Path, help="results folder, outside the repo")
    p.add_argument("--windows", type=int, default=30, help="days of history, run once (default 30)")
    p.add_argument("--deep", action="store_true", default=True, help="run the deep checks too: role hierarchy, tags and sensitive data, lineage, who reads what (the default)")
    p.add_argument("--standard", dest="deep", action="store_false", help="leave the deep checks out (role hierarchy, tags and sensitive data, lineage, who reads what): faster on a large account")
    p.add_argument("--access-history", choices=["direct", "shared"], default=None,
                   help="direct: each check reads ACCESS_HISTORY and QUERY_HISTORY (the default); shared: read each once, "
                        "then each check reads that result. Run both ways once to see which is faster on the account")
    p.add_argument("--lite", action="store_true", help="only the checks in queries/lite.txt: cost, waste, performance, storage, pipelines, AI and basic audit; the fastest")
    p.add_argument("--area", action="append", metavar="AREAS", help="run just these areas, comma-separated: " + ", ".join(AREAS))
    p.add_argument("--all-windows", action="store_true",
                   help="also run the shorter windows (7 and 30 days), one run each: slower, every window button filled")
    p.add_argument("--credit-price", type=float, help="USD per credit when the org billing view is not readable")
    p.add_argument("--ai-credit-price", type=float, help="USD per AI credit (Cortex, Copilot), same")
    p.add_argument("--use-fallbacks", action="store_true",
                   help="read the checks that have one from INFORMATION_SCHEMA even when ACCOUNT_USAGE is readable "
                        "(to test the fallbacks)")
    p.add_argument("--storage-price", type=float, help="USD per TB-month of storage")
    p.add_argument("--max-rows", type=int, help="rows kept per check and window (default: each check's own cap, else 50,000)")
    p.add_argument("--statement-timeout", type=int, default=DEFAULT_STATEMENT_TIMEOUT_S, metavar="SECONDS",
                   help="cancel any one statement after this long (default %(default)s)")
    p.add_argument("--timeout-minutes", type=int, default=None, metavar="N",
                   help="the same in minutes, as start.py and first_run.py take it; wins over --statement-timeout")
    p.add_argument("--only", nargs="+", help="run just these check ids")
    p.add_argument("--resume", action="store_true",
                   help="carry on a run that was cut short: keeps the checks <out>.tmp already holds and runs the rest, "
                        "with that run's window, deep setting and cut-off")
    p.add_argument("--workers", type=int, default=None,
                   help=f"checks run at once, each on its own session (default {DEFAULT_WORKERS}, or 1 with browser sign-in; 1 runs them one by one)")
    p.add_argument("--mask", metavar="KINDS", default=None,
                   help="mask these kinds of names, comma-separated: " + ", ".join(app_masking.MASK_KINDS)
                   + " or all (default: privacy.mask_fields in config/settings.yml, which Refresh uses)")
    p.add_argument("--mask-salt", metavar="TEXT",
                   help="salt for the mask tokens, to keep them the same across exports (default: random)")
    p.add_argument("--validate", action="store_true",
                   help="run each check with LIMIT 0 and report ok / not readable / SQL error; exports nothing")
    return p


def _print_progress(index: int, total: int, qid: str, entry: dict) -> None:
    """One line per check, so a long export never looks hung."""
    status = entry["status"]
    if status == "failed":
        detail = f"failed [{entry.get('error_code') or entry.get('cause') or '-'}]"
    elif status == "not_assessed":
        detail = f"not assessed ({entry.get('not_assessed_reason')})"
    else:
        detail = f"{status}, {entry.get('exported_rows')} rows"
    print(f"[{index}/{total}] {qid}: {detail}, {entry.get('duration_s')}s", flush=True)


def mask_kinds(arg: str | None) -> list[str]:
    """--mask when given (an empty string masks nothing), else privacy.mask_fields from settings."""
    try:
        if arg is not None:
            return app_masking.parse_kinds(arg)
        return app_masking.parse_kinds(app_config.load_settings().get("privacy", {}).get("mask_fields") or [])
    except ValueError as exc:
        raise ExportConfigError(str(exc)) from exc


def main(argv: list[str] | None = None) -> int:
    global _statement_timeout_s
    args = build_parser().parse_args(argv)
    _statement_timeout_s = max(int(args.timeout_minutes) * 60 if args.timeout_minutes else int(args.statement_timeout), 1)
    if args.validate:
        try:
            summary = run_validate(args.out, windows=args.windows, only=args.only,
                                   credit_price=args.credit_price, storage_price=args.storage_price,
                                   ai_credit_price=args.ai_credit_price,
                                   include_today=include_today_setting())
        except ExportConfigError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 2
        except ExportConnectionError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        groups = validate_groups(summary)
        unreadable = sum(len(g["checks"]) for g in groups["unreadable"].values())
        print(f"validated {len(summary['checks'])} statements: {len(groups['ok'])} ok, "
              f"{unreadable} not readable by this role or account, {len(groups['failed'])} SQL errors")
        for cause, group in groups["unreadable"].items():
            print(f"{CAUSE_TITLES.get(cause, cause)}: {len(group['checks'])} statements")
            for line in group["grants"]:
                print(f"  {line}")
        for q, f in groups["failed"].items():
            print(f"SQL ERROR {q} [{f.get('error_code') or '-'}]: {_md_cell(f['error'], 160)}")
        print(f"report: {args.out / 'validate.md'}")
        # A source the role cannot read is normal; only a fault in a statement fails the run.
        return 1 if groups["failed"] else 0
    threading.Thread(target=_heartbeat, daemon=True).start()
    resume_now = None
    if args.resume:
        info = read_run_info(args.out.with_name(args.out.name + ".tmp"))
        if not info:
            print(f"error: nothing to resume at {args.out}.tmp (no {RUN_INFO_FILE})", file=sys.stderr)
            return 2
        args.windows, args.deep, args.all_windows = info["windows"], info["deep"], info["all_windows"]
        args.lite, args.area = bool(info.get("lite")), info.get("areas") or None
        resume_now = dt.datetime.fromisoformat(info["now"])
    try:
        manifest = run_export(args.out, windows=args.windows, max_rows=args.max_rows,
                              credit_price=args.credit_price, storage_price=args.storage_price,
                              ai_credit_price=args.ai_credit_price, use_fallbacks=args.use_fallbacks,
                              only=args.only, mask=mask_kinds(args.mask), mask_salt=args.mask_salt,
                              workers=max(int(args.workers or default_workers()), 1), include_today=include_today_setting(), progress=_print_progress,
                              all_windows=args.all_windows, deep=args.deep, lite=args.lite, areas=args.area,
                              access_history=args.access_history or access_history_setting(),
                              resume=bool(args.resume), now=resume_now)
    except ExportConfigError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    except ExportConnectionError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    counts: dict[str, int] = {}
    for entry in manifest["findings"].values():
        counts[entry["status"]] = counts.get(entry["status"], 0) + 1
    print(f"wrote {args.out}: " + ", ".join(f"{n} {s}" for s, n in sorted(counts.items())))
    if manifest["pricing"]["credit_price_usd"] is None:
        print("note: no credit price, so $ columns are empty; pass --credit-price or set credit_price_usd "
              "in config/settings.yml", file=sys.stderr)
    print(f"next: python tools/load_results.py {args.out} --db PATH")
    return 0


if __name__ == "__main__":
    sys.exit(main())
