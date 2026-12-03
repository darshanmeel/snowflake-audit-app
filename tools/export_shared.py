"""tools/export_shared.py -- the export helpers tools/export_results.py and the export kit share.

tools/make_export_kit.py copies this file (without its docstring and imports) into
tools/export_kit/run_export.py, which must run without the repository: edit it here, never in the kit.
Standard library and pyarrow only."""
from __future__ import annotations

import datetime as dt
import re
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pyarrow as pa
import pyarrow.compute as pc


_SHIM_TOKEN_RE = re.compile(r"__SHIM_([A-Z_]+)__")


def shims_in(text: str) -> list[str]:
    """The shims a fallback reads."""
    return sorted(set(_SHIM_TOKEN_RE.findall(text)))


def info_schema_db(cur) -> str | None:
    """A database whose INFORMATION_SCHEMA the role can call table functions from: the session's own,
    else the first one SHOW DATABASES lists outside SNOWFLAKE (which needs IMPORTED PRIVILEGES)."""
    try:
        cur.execute("SELECT CURRENT_DATABASE()")
        current = cur.fetchone()[0]
        if current:
            return current
        cur.execute("SHOW TERSE DATABASES")
        rows = cur.fetchall()
        # A standard database first: a shared or application one may not run the table functions.
        names = ([r[1] for r in rows if len(r) > 2 and str(r[2] or "").upper() == "STANDARD"]
                 + [r[1] for r in rows])
    except Exception:  # noqa: BLE001 -- no database to use means no fallback, never a failed export
        return None
    return next((n for n in names if n.upper() != "SNOWFLAKE"), names[0] if names else None)


def has_monitor_usage(cur, ctx: dict) -> bool:
    """Whether the role sees account-wide usage in INFORMATION_SCHEMA (ACCOUNTADMIN or MONITOR USAGE).
    Every database has a storage row a day, and the table function returns none without the grant."""
    info = '"' + str(ctx.get("info_schema_db") or "").replace('"', '""') + '".INFORMATION_SCHEMA'
    try:
        cur.execute(f"SELECT COUNT(*) FROM TABLE({info}.DATABASE_STORAGE_USAGE_HISTORY("
                    f"DATE_RANGE_START => DATEADD(day, -3, CURRENT_DATE())))")
        return bool(cur.fetchone()[0])
    except Exception:  # noqa: BLE001 -- unreadable reads as no grant, never a failed export
        return False


def account_privileges(cur) -> set[str]:
    """The account-level privileges of the roles in this session, or {"ACCOUNTADMIN"} when it is one of
    them. MANAGE GRANTS is what lets SHOW list every user, role, grant and policy."""
    try:
        cur.execute("SELECT f.value::STRING FROM TABLE(FLATTEN(PARSE_JSON(CURRENT_AVAILABLE_ROLES()))) f "
                    "WHERE IS_ROLE_IN_SESSION(f.value::STRING)")
        roles = [r[0] for r in cur.fetchall()]
    except Exception:  # noqa: BLE001 -- unreadable reads as no privileges, never a failed export
        return set()
    if "ACCOUNTADMIN" in roles:
        return {"ACCOUNTADMIN"}
    privileges = {"MANAGE GRANTS"} if "SECURITYADMIN" in roles else set()
    # SHOW GRANTS ON ACCOUNT is quick; SHOW GRANTS TO ROLE can take a minute on a role with many grants.
    rows = show_rows(cur, ["SHOW GRANTS ON ACCOUNT"], "account privileges")[0] or []
    return privileges | {str(r.get("privilege")).upper() for r in rows
                         if str(r.get("granted_to")).upper() == "ROLE" and r.get("grantee_name") in roles}


def fallback_blocked(head: dict, ctx: dict) -> str | None:
    """Why a fallback cannot give a true answer for this role, or None. A table function that needs
    MONITOR USAGE returns no rows without it, and SHOW without MANAGE GRANTS lists only the objects the
    role holds a privilege on; either would read as "nothing found"."""
    needs = [n.strip().upper() for n in head.get("needs", "").split(",") if n.strip()]
    privileges = ctx.get("account_privileges") or set()
    missing = [n for n in needs if "ACCOUNTADMIN" not in privileges and not (
        ctx.get("monitor_usage") if n == "MONITOR USAGE" else n in privileges)]
    if missing:
        return (f"role_cannot_see: the INFORMATION_SCHEMA fallback ({head.get('reads')}) needs ACCOUNTADMIN "
                f"or the {' and '.join(missing)} privilege{'s' if len(missing) > 1 else ''}, and without it "
                f"returns only part or nothing")
    return None


def _literal(value) -> str:
    if value is None:
        return "CAST(NULL AS DOUBLE)"
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, (int, float)):
        return repr(value)
    return "'" + str(value).replace("'", "''") + "'"


RUN_ALL_IN_FLIGHT = 40  # statements one session keeps running at once


def run_all(cur, sqls: list[str], label: str) -> list[tuple[str | None, str | None]]:
    """Run the statements at once (async on a live session, at most RUN_ALL_IN_FLIGHT running), each
    under the session's statement timeout. Returns (query id, None) or (None, error) per statement, in
    order. Rows are not fetched: they stay in Snowflake's result cache for RESULT_SCAN."""
    out: list[tuple[str | None, str | None]] = []
    if not hasattr(cur, "execute_async"):
        for sql in sqls:
            try:
                cur.execute(sql)
                out.append((cur.sfqid, None))
            except Exception as exc:  # noqa: BLE001 -- one statement failing drops only its own part
                out.append((None, short(exc, 200)))
        return out
    conn = cur.connection
    done: dict[int, tuple[str | None, str | None]] = {}
    running: dict[int, str] = {}
    nxt = 0
    last_report = time.monotonic()
    while len(done) < len(sqls):
        while nxt < len(sqls) and len(running) < RUN_ALL_IN_FLIGHT:
            try:
                cur.execute_async(sqls[nxt])
                running[nxt] = cur.sfqid
            except Exception as exc:  # noqa: BLE001 -- e.g. a compile error on submit
                done[nxt] = (None, short(exc, 200))
            nxt += 1
        for i, sfqid in list(running.items()):
            try:
                if not conn.is_still_running(conn.get_query_status_throw_if_error(sfqid)):
                    done[i] = (sfqid, None)
                    del running[i]
            except Exception as exc:  # noqa: BLE001 -- one statement failing drops only its own part
                done[i] = (None, short(exc, 200))
                del running[i]
        if len(done) < len(sqls):
            if time.monotonic() - last_report > 10:
                print(f"{label}: {len(done)} of {len(sqls)} done", flush=True)
                last_report = time.monotonic()
            time.sleep(0.5 if len(sqls) > 1 else 1)
    return [done[i] for i in range(len(sqls))]


def _ident(name: str) -> str:
    return '"' + str(name).replace('"', '""') + '"'


def show_rows(cur, sqls: list[str], label: str) -> list[list[dict] | None]:
    """Run SHOW statements at once and fetch their rows as {column: value}; None for one that failed."""
    out: list[list[dict] | None] = []
    for sql, (sfqid, _err) in zip(sqls, run_all(cur, sqls, label)):
        if not sfqid:
            out.append(None)
            continue
        try:
            if hasattr(cur, "get_results_from_sfqid") and hasattr(cur, "execute_async"):
                cur.get_results_from_sfqid(sfqid)
            else:
                cur.execute(sql)
            rows = cur.fetchall()
            names = [c[0] for c in cur.description]  # set only once the rows are fetched
            out.append([dict(zip(names, row)) for row in rows])
        except Exception:  # noqa: BLE001 -- unreadable reads as not listed
            out.append(None)
    return out


_POLICY_KINDS = ("MASKING", "ROW ACCESS", "PROJECTION", "AGGREGATION")


def shim_items(cur, kind: str, ctx: dict) -> list[tuple[str, ...]]:
    """The objects an `each:` shim makes one call for, as name parts: the role's own databases (not
    shared or application ones), its warehouses, account roles, database roles, or data policies."""
    cache = ctx.setdefault("shim_items", {})
    if kind in cache:
        return cache[kind]
    if kind == "database":
        rows = show_rows(cur, ["SHOW TERSE DATABASES"], "databases")[0] or []
        items = [(r["name"],) for r in rows if str(r.get("kind") or "").upper() == "STANDARD"]
    elif kind == "warehouse":
        items = [(r["name"],) for r in show_rows(cur, ["SHOW WAREHOUSES"], "warehouses")[0] or []]
    elif kind == "role":
        items = [(r["name"],) for r in show_rows(cur, ["SHOW ROLES"], "roles")[0] or []]
    elif kind == "database_role":
        dbs = shim_items(cur, "database", ctx)
        lists = show_rows(cur, [f"SHOW DATABASE ROLES IN DATABASE {_ident(db)}" for (db,) in dbs], "database roles")
        items = [(db, r["name"]) for (db,), rows in zip(dbs, lists) for r in rows or []]
    elif kind == "policy":
        lists = show_rows(cur, [f"SHOW {k} POLICIES IN ACCOUNT" for k in _POLICY_KINDS], "policies")
        items = [(r["database_name"], r["schema_name"], r["name"]) for rows in lists for r in rows or []]
    else:
        raise ValueError(f"unknown shim item kind {kind!r}")
    cache[kind] = items
    return items


def _item_sql(text: str, kind: str, parts: tuple[str, ...]) -> str:
    """A shim's statement for one object: its quoted name, name as a string, and SHOW keyword."""
    ident = ".".join(_ident(p) for p in parts)
    return (text.replace("__ITEM_LITERAL__", _literal(ident)).replace("__ITEM_NAME__", _literal(parts[-1]))
            .replace("__ITEM_DB__", _literal(parts[0])).replace("__ITEM_KIND__", kind.upper().replace("_", " "))
            .replace("__ITEM__", ident))


def _empty_sql(columns: str) -> str:
    """A typed empty result from a shim's `columns:` header ("NAME TYPE, ...")."""
    cols = re.findall(r"([A-Za-z0-9_]+) ([A-Za-z_]+(?:\(\d+(?:,\s*\d+)?\))?)", columns)
    return "SELECT " + ", ".join(f'CAST(NULL AS {t}) AS "{n}"' for n, t in cols) + " WHERE FALSE"


def shim_gap_note(views: list[str], ctx: dict) -> str | None:
    """The note a fallback adds when a shim it reads (views) lost some of its parts."""
    gaps = [f"{v}: {ctx['shim_gaps'][v]}" for v in views if (ctx.get("shim_gaps") or {}).get(v)]
    return "; ".join(gaps) or None


SHIM_INLINE_ROWS = 5000


_SHIM_TYPES = {0: "NUMBER(38, {scale})", 1: "FLOAT", 2: "VARCHAR", 3: "DATE", 6: "TIMESTAMP_LTZ",
               7: "TIMESTAMP_LTZ", 8: "TIMESTAMP_LTZ", 13: "BOOLEAN"}


def _value_literal(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, (dt.datetime, dt.date)):
        return "'" + value.isoformat() + "'"
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, (int, float)) or type(value).__name__ == "Decimal":
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def shim_rows_sql(cur, sfqid: str) -> str:
    """How the checks read a shim's result: its rows as literal VALUES when it is small, else RESULT_SCAN.
    Snowflake aborts with an internal error (300010) when a statement reads table-function rows through
    a CTE used twice; literal rows avoid that."""
    scan = f"(SELECT * FROM TABLE(RESULT_SCAN({_literal(sfqid)})))"
    try:
        cur.execute(f"SELECT * FROM TABLE(RESULT_SCAN({_literal(sfqid)})) LIMIT {SHIM_INLINE_ROWS + 1}")
        rows = cur.fetchall()
        types = [_SHIM_TYPES[c.type_code].format(scale=c.scale or 0) for c in cur.description]
        names = [c.name for c in cur.description]
    except Exception:  # noqa: BLE001 -- an unknown type or a test cursor: read the result as is
        return scan
    if len(rows) > SHIM_INLINE_ROWS:
        return scan
    if not rows:
        return "(SELECT " + ", ".join(f'CAST(NULL AS {t}) AS "{n}"' for t, n in zip(types, names)) + " WHERE FALSE)"
    cols = ", ".join(f'CAST(column{i + 1} AS {t}) AS "{n}"' for i, (t, n) in enumerate(zip(types, names)))
    values = ", ".join("(" + ", ".join(_value_literal(v) for v in row) + ")" for row in rows)
    return f"(SELECT {cols} FROM VALUES {values})"


def query_feed_gap(ctx: dict) -> str | None:
    """The note a feed-reading fallback adds when some slices failed."""
    missing = ctx.get("query_feed_missing") or 0
    if not missing or not ctx.get("query_feed_ids"):
        return None
    return (f"{missing * 6} of the last 168 hours are missing (a six-hour slice of the query history "
            f"failed or timed out: {ctx.get('query_feed_error')})")


def normalise(table: pa.Table, renames: dict[str, str] | None = None) -> pa.Table:
    """Lower-case names (Snowflake upper-cases them) and turn NUMBER into int64/float64."""
    renames = renames or {}
    cols, names = [], []
    for field in table.schema:
        col = table.column(field.name)
        if pa.types.is_decimal(field.type):
            col = pc.cast(col, pa.int64() if field.type.scale == 0 else pa.float64())
        cols.append(col)
        names.append(renames.get(field.name.lower(), field.name.lower()))
    return pa.Table.from_arrays(cols, names=names)


def rate_sheet_sql(account_locator: str, as_of: dt.date) -> str:
    """The contract's latest USD rate per credit (warehouse compute) and per AI credit from the rate
    sheet: exact, where the invoice view's daily amounts are rounded to cents."""
    return f"""
SELECT kind AS usage_kind, MAX_BY(effective_rate, "DATE") AS rate
FROM (
  SELECT IFF(LOWER(rating_type) = 'ai_compute' OR REGEXP_LIKE(COALESCE(service_type, ''), '(^|.*_)(AI|CORTEX|COCO|COWORK)(_.*|$)'), 'ai', 'compute') AS kind, "DATE", effective_rate
  FROM SNOWFLAKE.ORGANIZATION_USAGE.RATE_SHEET_DAILY
  WHERE account_locator = {_literal(account_locator)} AND currency = 'USD'
    AND "DATE" < CAST('{as_of.isoformat()}' AS DATE)
    AND LOWER(billing_type) = 'consumption' AND COALESCE(is_adjustment, FALSE) = FALSE
    AND (LOWER(rating_type) = 'ai_compute'
         OR (LOWER(rating_type) = 'compute' AND (service_type = 'WAREHOUSE_METERING'
                                                  OR REGEXP_LIKE(COALESCE(service_type, ''), '(^|.*_)(AI|CORTEX|COCO|COWORK)(_.*|$)'))))
)
GROUP BY kind
"""


def short(exc: Exception, limit: int = 160) -> str:
    return " ".join(str(exc).split())[:limit]


def error_code(exc: Exception) -> str | None:
    """The Snowflake error number (or SQLSTATE) on a connector exception, for the report."""
    code = getattr(exc, "errno", None) or getattr(exc, "sqlstate", None)
    return str(code) if code else None


def not_assessed_rows(table: pa.Table) -> int:
    """Rows whose status column reads NOT_ASSESSED (the check could not look, which is not clean)."""
    if "status" not in table.column_names:
        return 0
    return sum(1 for v in table.column("status").to_pylist() if str(v or "").upper() == "NOT_ASSESSED")


def row_cap(params: dict, max_rows: int | None, default: int) -> int:
    """Rows kept per check and window: --max-rows when given, else the check's own :row_cap, else the default."""
    return int(max_rows or params.get("row_cap") or default)


QUERY_FEED_SCANS = "__IS_QUERY_HISTORY_SCANS__"
QUERY_FEED_SLICES = 28  # six-hour slices over the 7 days QUERY_HISTORY keeps


# What one call of an `each:` shim is made for, listed with SHOW.
SHIM_ITEM_KINDS = {"database": "database", "warehouse": "warehouse", "role": "role",
                   "database_role": "database role", "policy": "policy"}


SHIM_SHOW_CHUNK = 50  # reads of SHOW results joined into one statement
SHIM_UNION_CHUNK = 100  # results joined per statement when one shim ran in parts


def run_query_feed(cur, ctx: dict, queries: Path, render: Callable[[str], str],
                   check: Callable[[str], None]) -> None:
    """Read the fallbacks' INFORMATION_SCHEMA query history once, as 28 six-hour slices run at once, and
    keep their query ids in ctx, so each fallback check reads them with RESULT_SCAN. A slice that fails
    or times out drops only its six hours; the checks that read the feed say how many are missing.
    render fills a statement for 7 days (each runner has its own); check refuses anything but a read."""
    started = time.monotonic()
    text = (queries / "common" / "is_query_history_feed.sql").read_text(encoding="utf-8")
    # One fixed end for every slice; the oldest starts 5 minutes inside the 7-day limit when it runs.
    base = "'" + dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S") + "'::TIMESTAMP_LTZ"
    sqls = []
    for i in range(QUERY_FEED_SLICES):
        start = f"DATEADD(hour, -{6 * (i + 1)}, {base})"
        if i == QUERY_FEED_SLICES - 1:
            start = f"GREATEST({start}, DATEADD(minute, -10075, CURRENT_TIMESTAMP()))"
        end = base if i == 0 else f"DATEADD(hour, -{6 * i}, {base})"
        sql = render(text.replace("__SLICE_START__", start).replace("__SLICE_END__", end))
        check(sql)
        sqls.append(sql)
    try:
        results = run_all(cur, sqls, "query history for the INFORMATION_SCHEMA fallbacks")
    except Exception as exc:  # noqa: BLE001 -- the fallback checks then read "role can't see" with this reason
        results = [(None, short(exc, 200))] * QUERY_FEED_SLICES
    ids = [i for i, _ in results if i]
    errors = [e for _, e in results if e]
    ctx["query_feed_ids"] = ids
    ctx["query_feed_missing"] = len(errors)
    if errors:
        ctx["query_feed_error"] = errors[0]
        print(f"warning: {len(errors)} of {QUERY_FEED_SLICES} six-hour slices of the INFORMATION_SCHEMA query "
              f"history failed: {errors[0]}", file=sys.stderr)
    print(f"query history for the INFORMATION_SCHEMA fallbacks: {len(ids)} of {QUERY_FEED_SLICES} six-hour "
          f"slices, {time.monotonic() - started:.1f}s", flush=True)


# Large views a check can read from one saved result: the view and the time column it is cut on. A
# statement that reads QUERY_TEXT stays on the view, so no saved result ever holds query text.
SHARED_VIEWS = {"SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY": "query_start_time",
                "SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY": "start_time"}
SHARED_TIERS = (30, 90)  # smaller results cut from the first one, when it reads at least twice as far back
# where one read of a view ends: its WHERE stops at the next FROM, GROUP BY, QUALIFY, UNION or closing line
_VIEW_END = re.compile(r"\bFROM\b|\bGROUP\s+BY\b|\bQUALIFY\b|\bUNION\b|\n\)", re.IGNORECASE)
_DAYS_BACK_RE = re.compile(r"DATEADD\(\s*'?(day|week|month|hour)'?\s*,\s*-\s*([0-9+\-*\s]+?)\s*,", re.IGNORECASE)
_PER_DAY = {"day": 1.0, "week": 7.0, "month": 31.0, "hour": 1 / 24}


def days_needed(sql: str) -> int | None:
    """How many days back a rendered statement reads: the furthest DATEADD back it holds. None when it
    holds none (it may read every row)."""
    need = None
    for unit, expr in _DAYS_BACK_RE.findall(sql):
        if not re.fullmatch(r"[0-9+\-*\s]+", expr):
            return None
        days = eval(expr, {"__builtins__": {}}) * _PER_DAY[unit.lower()]  # digits and + - * only, checked above
        need = max(need or 0, int(days) + 1)
    return need


def view_days(view: str, sql: str) -> int | None:
    """How many days back a statement reads this view: the furthest DATEADD in the WHERE after each FROM of
    it, not elsewhere (a year of metering in the same statement says nothing about it). None when one read
    of it has no date bound that can be told: it then reads the view itself."""
    body = re.sub(r"--[^\n]*", "", sql)  # a header comment names the view too
    need = 0
    for m in re.finditer(re.escape(view), body, re.IGNORECASE):
        days = days_needed(_VIEW_END.split(body[m.end():], maxsplit=1)[0])
        if days is None:
            return None
        need = max(need, days)
    return need or None


def _shareable(view: str, sql: str) -> bool:
    up = sql.upper()
    return view in up and not (view.endswith("QUERY_HISTORY") and "QUERY_TEXT" in up)


def shared_needs(sqls, cap: int) -> dict[str, int]:
    """Per shared view, the most days any of these rendered statements reads from it, at most cap (the
    export's window): one check reading a year must not make every check wait on a year. A statement that
    reads further back, or has no date bound, reads the view itself."""
    out: dict[str, int] = {}
    for sql in sqls:
        for view in SHARED_VIEWS:
            days = view_days(view, sql) if _shareable(view, sql) else None
            if days is not None and days <= cap:
                out[view] = max(out.get(view, 0), days)
    return out


def run_shared_reads(cur, ctx: dict, needs: dict[str, int], render: Callable[[str], str],
                     check: Callable[[str], None]) -> None:
    """Read each view once for the days the checks need, then cut SHARED_TIERS from that result, not
    from the view, and keep each result's query id in ctx["shared"][view] as (days, id). A check reads
    the smallest that covers it (shared_swap). The views are read at the same time, then all their cuts.
    When a view's first read fails, its checks read the view."""
    ctx["shared"] = {}
    started, views = time.monotonic(), list(needs)
    since = lambda view, n: f"{SHARED_VIEWS[view]} >= DATEADD(day, -{n}, __AS_OF_DATE__)"  # noqa: E731
    base_sqls = [render(f"SELECT {'* EXCLUDE (query_text)' if v.endswith('QUERY_HISTORY') else '*'} FROM {v} WHERE {since(v, needs[v])}")
                 for v in views]
    for x in base_sqls:
        check(x)
    bases = dict(zip(views, run_all(cur, base_sqls, "ACCESS_HISTORY and QUERY_HISTORY, read once")))
    for view, (base_id, err) in bases.items():
        if not base_id:
            print(f"warning: the shared {view.rsplit('.', 1)[1]} read failed, so its checks read the view: {err}", file=sys.stderr)
    # a cut pays only when it is much smaller than the first read: 30 days out of 31 saves nothing
    cuts = [(v, n) for v in views if bases[v][0] for n in SHARED_TIERS if 2 * n <= needs[v]]
    cut_sqls = [render(f"SELECT * FROM TABLE(RESULT_SCAN('{bases[v][0]}')) WHERE {since(v, n)}") for v, n in cuts]
    for x in cut_sqls:
        check(x)
    cut_ids = run_all(cur, cut_sqls, "smaller cuts") if cut_sqls else []
    for view in views:
        if not bases[view][0]:
            continue
        tiers = [(n, i) for (v, n), (i, _) in zip(cuts, cut_ids) if v == view and i]
        ctx["shared"][view] = sorted(tiers) + [(needs[view], bases[view][0])]
        print(f"{view.rsplit('.', 1)[1]} read once for {needs[view]} days, {('cut to ' + ', '.join(str(n) for n, _ in tiers) + ' days') if tiers else 'no smaller cut'}, "
              f"{time.monotonic() - started:.1f}s", flush=True)


def shared_swap(sql: str, ctx: dict) -> str:
    """Point each shared view the statement reads at the smallest saved result that covers its days. A
    statement that reads further back than the first read, or whose days cannot be read, stays on the view."""
    for view, feed in (ctx.get("shared") or {}).items():
        if not _shareable(view, sql):
            continue
        need = view_days(view, sql)
        if need is None:
            continue
        qid = next((i for n, i in feed if n >= need), None)
        if qid:
            sql = re.sub(re.escape(view), f"(SELECT * FROM TABLE(RESULT_SCAN('{qid}')))", sql, flags=re.IGNORECASE)
    return sql


def run_shims(cur, ctx: dict, views: list[str], shims: dict[str, tuple[dict, str]],
              render: Callable[[str], str], check: Callable[[str], None]) -> None:
    """Run each shim the fallbacks need once, all at once, and keep its query id in ctx["shim_ids"], so
    every fallback reads it instead of calling the table functions again. A shim with `each:` runs once
    per database, warehouse, role or policy (after its `show:` statement when it has one), and the parts
    are joined; a part that fails drops only that object, and ctx["shim_gaps"] says how many. A shim
    that needs a privilege the role lacks is not run; a failure is kept and named by each check."""
    for key in ("shim_ids", "shim_errors", "shim_gaps", "shim_sql"):
        ctx.setdefault(key, {})
    started = time.monotonic()
    plans: dict[str, tuple[dict, str, list]] = {}
    for view in views:
        head, body = shims[view]
        why = fallback_blocked(head, ctx)
        if why:
            ctx["shim_errors"][view] = why  # each check that needs it names the missing privilege
            continue
        try:
            items: list = [None]
            if head.get("each"):
                items = [(k, parts) for k in (x.strip() for x in head["each"].split(","))
                         for parts in shim_items(cur, k, ctx)]
            plans[view] = (head, body, items)
        except Exception as exc:  # noqa: BLE001 -- the listing failing reads as the role gap
            ctx["shim_errors"][view] = short(exc, 200)
    if not plans:
        return
    # 1. The SHOW statements, all at once.
    show_jobs = [(view, i, _item_sql(head["show"], *item) if item else head["show"])
                 for view, (head, _b, items) in plans.items() if head.get("show") for i, item in enumerate(items)]
    for *_, sql in show_jobs:
        check(sql)
    show_ids = dict(zip([(v, i) for v, i, _ in show_jobs],
                        run_all(cur, [s for *_, s in show_jobs], "SHOW for the INFORMATION_SCHEMA stand-ins")))
    # 2. The bodies: one statement per object, or one per chunk of SHOW reads.
    jobs: list[tuple[str, str, int]] = []
    failed: dict[str, list[str]] = {}
    lost: dict[str, int] = {}
    for view, (head, body, items) in plans.items():
        parts = []
        for i, item in enumerate(items):
            sql = _item_sql(body, *item) if item else body
            if head.get("show"):
                sfqid, err = show_ids[(view, i)]
                if not sfqid:
                    failed.setdefault(view, []).append(err or "failed")
                    lost[view] = lost.get(view, 0) + 1
                    continue
                sql = sql.replace("__SHOW__", f"TABLE(RESULT_SCAN({_literal(sfqid)}))")
            try:
                sql = render(sql)
                check(sql)
            except Exception as exc:  # noqa: BLE001 -- e.g. the query feed it reads did not run
                failed.setdefault(view, []).append(short(exc, 200))
                lost[view] = lost.get(view, 0) + 1
                continue
            parts.append(sql)
        if head.get("show"):
            jobs += [(view, " UNION ALL ".join(f"SELECT * FROM ({p})" for p in parts[k:k + SHIM_SHOW_CHUNK]),
                      len(parts[k:k + SHIM_SHOW_CHUNK])) for k in range(0, len(parts), SHIM_SHOW_CHUNK)]
        else:
            jobs += [(view, p, 1) for p in parts]
    results = run_all(cur, [sql for _, sql, _n in jobs], "INFORMATION_SCHEMA stand-ins for the fallbacks") if jobs else []
    ids: dict[str, list[str]] = {view: [] for view in plans}
    for (view, _sql, n), (sfqid, err) in zip(jobs, results):
        if sfqid:
            ids[view].append(sfqid)
        else:
            failed.setdefault(view, []).append(err or "failed")
            lost[view] = lost.get(view, 0) + n
    # 3. Join the parts of each shim, a hundred results a statement, until one is left.
    while any(len(v) > 1 for v in ids.values()):
        joins = [(view, " UNION ALL ".join(f"SELECT * FROM TABLE(RESULT_SCAN({_literal(i)}))"
                                             for i in v[k:k + SHIM_UNION_CHUNK]))
                 for view, v in ids.items() if len(v) > 1 for k in range(0, len(v), SHIM_UNION_CHUNK)]
        for view in {v for v, _ in joins}:
            ids[view] = []
        for (view, _sql), (sfqid, err) in zip(joins, run_all(cur, [s for _, s in joins], "joining the stand-ins")):
            if sfqid:
                ids[view].append(sfqid)
            else:
                ids[view] = [None]  # a join failing loses the whole shim
                failed.setdefault(view, []).append(err or "failed")
        for view in [v for v, x in ids.items() if None in x]:
            ids[view] = []
    for view, (head, _b, items) in plans.items():
        errs = failed.get(view) or []
        if ids[view]:
            ctx["shim_ids"][view] = ids[view][0]
            ctx["shim_sql"][view] = shim_rows_sql(cur, ids[view][0])
        elif items == [] and head.get("columns"):
            ctx["shim_ids"][view] = "empty"
            ctx["shim_sql"][view] = "(" + _empty_sql(head["columns"]) + ")"
        else:
            ctx["shim_errors"][view] = errs[0] if errs else "nothing to read"
            print(f"warning: the INFORMATION_SCHEMA stand-in for {view} failed: {ctx['shim_errors'][view]}",
                  file=sys.stderr)
            continue
        if lost.get(view) and head.get("each"):
            kinds = " or ".join(SHIM_ITEM_KINDS.get(k.strip(), k.strip()) for k in head["each"].split(","))
            ctx["shim_gaps"][view] = f"{lost[view]} of {len(items)} ({kinds}) could not be read: {errs[0]}"
    print(f"INFORMATION_SCHEMA stand-ins: {len(ctx['shim_ids'])} of {len(views)} ran, "
          f"{time.monotonic() - started:.1f}s", flush=True)


# Standard credits per hour by QUERY_HISTORY's WAREHOUSE_SIZE (upper case, dashes and spaces dropped).
_SIZE_CREDITS = {"XSMALL": 1, "SMALL": 2, "MEDIUM": 4, "LARGE": 8, "XLARGE": 16, "XXLARGE": 32,
                 "2XLARGE": 32, "X2LARGE": 32, "XXXLARGE": 64, "3XLARGE": 64, "X3LARGE": 64,
                 "4XLARGE": 128, "X4LARGE": 128, "5XLARGE": 256, "X5LARGE": 256, "6XLARGE": 512, "X6LARGE": 512}
RUN_COST_LIMIT = 10000  # QUERY_HISTORY_BY_USER's most rows
_SNOWPARK_RATE = {"MEMORY_1X_X86": 1.1, "MEMORY_16X": 1.5, "MEMORY_16X_X86": 1.5625, "MEMORY_64X": 1.875,
                  "MEMORY_64X_X86": 2.0}


def rate_multiplier(wtype, constraint, generation, interactive, cloud) -> float | None:
    """A warehouse's rate against a Gen1 standard one of the same size, as app/queries/common/warehouse_config.sql
    reads it (Service Consumption Table 1(b)-1(d)); None for an adaptive warehouse, which has no fixed rate."""
    t, c = str(wtype or "").upper(), str(constraint or "").upper()
    if t == "ADAPTIVE":
        return None
    if t == "SNOWPARK-OPTIMIZED":
        return _SNOWPARK_RATE.get(c or "MEMORY_16X", 1.0)  # MEMORY_16X is the documented default
    if t == "INTERACTIVE" or str(interactive).lower() in ("true", "y"):
        return 0.6
    if c == "STANDARD_GEN_2" or str(generation) == "2":
        return 1.25 if str(cloud).upper() == "AZURE" else 1.35
    return 1.0


def _warehouse_kinds(cur) -> dict:
    """{name: (type, resource_constraint, generation, is_interactive)} from SHOW WAREHOUSES; {} when it fails.
    Query history has the type but not the generation or resource constraint."""
    try:
        cur.execute("SHOW WAREHOUSES")
        cols = [str(d[0]).lower() for d in cur.description]
        rows = [dict(zip(cols, r)) for r in cur.fetchall()]
    except Exception:  # noqa: BLE001 -- without it the rate falls back to the type from query history
        return {}
    return {r.get("name"): (r.get("type"), r.get("resource_constraint"), r.get("generation"), r.get("is_interactive"))
            for r in rows}


def _busy_seconds(spans: list) -> float:
    """Seconds covered by the union of (start, end) spans: statements running side by side count once."""
    total, end = 0.0, None
    for s, e in sorted(spans):
        if end is None or s > end:
            total += (e - s).total_seconds()
            end = e
        elif e > end:
            total += (e - end).total_seconds()
            end = e
    return total


def run_cost(cur, db: str | None, since: dt.datetime, query_tag: str, session_ids: list, cloud=None) -> dict:
    """This run's own statements, read at the end from INFORMATION_SCHEMA, which has no lag (ACCOUNT_USAGE
    has up to 45 min, so cost_audit_self_usage never sees the run in progress). Never fails the export."""
    if not db:
        return {"error": "no database to call INFORMATION_SCHEMA from"}
    ids = [int(i) for i in session_ids if i is not None]
    sql = ("SELECT warehouse_name, warehouse_size, warehouse_type, cluster_number, start_time, end_time, "
           "credits_used_cloud_services "
           f"FROM TABLE({_ident(db)}.INFORMATION_SCHEMA.QUERY_HISTORY_BY_USER("
           f"END_TIME_RANGE_START => TO_TIMESTAMP_LTZ({_literal(since.strftime('%Y-%m-%d %H:%M:%S +0000'))}), "
           f"RESULT_LIMIT => {RUN_COST_LIMIT})) WHERE query_tag = {_literal(query_tag)}"
           + (f" AND session_id IN ({', '.join(map(str, ids))})" if ids else ""))
    spans: dict = {}
    count: dict = {}
    types: dict = {}
    cs_credits = 0.0
    try:
        cur.execute(sql)
        rows = cur.fetchall()
        for wh, size, wtype, cluster, start, end, cs in rows:
            cs_credits += float(cs or 0)
            if wh and start and end:
                spans.setdefault((wh, size or "", cluster), []).append((start, end))
                count[wh] = count.get(wh, 0) + 1
                types[wh] = wtype
    except Exception as exc:  # noqa: BLE001 -- the run's cost is a note, never a failed export
        return {"error": short(exc, 200)}
    kinds = _warehouse_kinds(cur) if spans else {}
    warehouses: dict = {}
    for (wh, size, _), sp in spans.items():
        secs = _busy_seconds(sp)
        kind = kinds.get(wh)
        mult = rate_multiplier(*(kind or (types.get(wh), None, None, None)), cloud)
        base = _SIZE_CREDITS.get(re.sub(r"[-\s]", "", str(size)).upper())
        rate = None if base is None or mult is None else base * mult
        w = warehouses.setdefault(wh, {"warehouse": wh, "size": size, "type": (kind or (types.get(wh),))[0],
                                       "rate_multiplier": mult,
                                       "rate_basis": "SHOW WAREHOUSES" if kind else "query history type only",
                                       "statements": count[wh], "busy_s": 0.0, "est_credits": 0.0})
        w["busy_s"] = round(w["busy_s"] + secs, 1)
        w["est_credits"] = None if rate is None or w["est_credits"] is None else w["est_credits"] + secs / 3600 * rate
    for w in warehouses.values():
        w["est_credits"] = None if w["est_credits"] is None else round(w["est_credits"], 4)
    return {"statements": len(rows), "at_limit": len(rows) >= RUN_COST_LIMIT, "sessions": len(ids),
            "no_warehouse": len(rows) - sum(count.values()), "cloud_services_credits": round(cs_credits, 4),
            "warehouses": sorted(warehouses.values(), key=lambda w: -w["busy_s"])}


def run_cost_lines(cost: dict | None, credit_price: float | None) -> list[str]:
    """report.md: what this run itself cost, from run_cost()."""
    lines = ["", "### This run's own cost", ""]
    if not cost:
        return lines + ["not read (an older export)"]
    if cost.get("error"):
        return lines + [f"could not read INFORMATION_SCHEMA.QUERY_HISTORY_BY_USER: {cost['error']}"]
    whs = cost.get("warehouses") or []
    credits = [w["est_credits"] for w in whs]
    total = None if None in credits else sum(credits)
    usd = f" = ${total * credit_price:,.2f}" if total is not None and credit_price is not None else ""
    lines += [f"statements: {'at least ' if cost.get('at_limit') else ''}{cost['statements']} in "
              f"{cost.get('sessions') or '?'} sessions ({cost.get('no_warehouse', 0)} ran without a warehouse)",
              "warehouse: " + (f"~{total:.2f} credits{usd}" if total is not None else "a size or type without a known rate")
              + " (busy time x the warehouse's rate for its size, generation and type; others on the same "
              "warehouse make it lower, the idle time before auto-suspend higher)",
              f"cloud services: {cost.get('cloud_services_credits', 0):.4f} credits before the 10% adjustment "
              "(usually billed at $0)"]
    if whs:
        lines += ["", "| warehouse | size | rate | statements | busy | est. credits |", "|---|---|---|---|---|---|"]
        lines += [f"| {w['warehouse']} | {w['size']} | "
                  f"{'-' if w.get('rate_multiplier') is None else 'x' + format(w['rate_multiplier'], 'g')}"
                  f"{'' if w.get('rate_basis', 'SHOW WAREHOUSES') == 'SHOW WAREHOUSES' else ' (type only)'} | "
                  f"{w['statements']} | {w['busy_s'] / 60:.1f} min | "
                  f"{'-' if w['est_credits'] is None else format(w['est_credits'], '.2f')} |" for w in whs]
    return lines
