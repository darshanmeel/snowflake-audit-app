"""app/api/profile.py -- the object profile's search: any table, view, procedure, stage, pipe, task, app,
query shape, query tag, warehouse, user, role or database the export names, by part of its name.

    GET /api/profile/search?q=&window=   up to 25 matches: {kind, id, name, sub}
    GET /api/profile/checks?match=col:val&window=
                                         every check with rows for that object or shape: up to 20 rows each,
                                         priced and masked the way GET /api/finding/{id} returns them
    GET /api/profile/calls?name=&window= a procedure's calls: who, per day, and each call with its cost

kind is table, object (anything else with a full name), shape (a query_parameterized_hash), tag (a query
tag), warehouse, user, role or database. Each source is a check table; a check missing from the export adds nothing. Names only, never text.
"""
from __future__ import annotations

import duckdb
from fastapi import APIRouter, Query

from app.api import access_log, service
from app.core import config as app_config
from app.core import data as app_core_data
from app.core import identity as app_identity
from app.core import pricing as app_pricing
from app.core import registry

router = APIRouter()
LIMIT = 25
# Where the names with their own story page are read from; more than one check, so a missing one is made up for.
NAMED = (
    ("warehouse", "f_sf_wh_config_current", "warehouse_name"), ("warehouse", "f_sf_wh_last_activity", "warehouse_name"),
    ("user", "f_sf_secx_user_auth_state", "user_name"), ("user", "f_sf_use_user_activity", "user_name"),
    ("role", "f_sf_gov_role_hygiene", "role_name"), ("role", "f_sf_chg_by_role", "role_name"),
    ("database", "f_sf_use_database_activity", "database_name"), ("database", "f_sf_storage_monthly_by_type", "database_name"),
)


def _window(con, table: str, window: int) -> int | None:
    """The requested window when the check has it, else its longest."""
    ws = [r[0] for r in con.execute(f"SELECT DISTINCT window_days FROM findings.{table}").fetchall()]
    return window if window in ws else (max(ws) if ws else None)


def _rows(con, table: str, window: int, sql: str, params: list) -> list[tuple]:
    try:
        w = _window(con, table, window)
        if w is None:
            return []
        return con.execute(sql.format(t=f"findings.{table}"), [w, *params]).fetchall()
    except duckdb.Error:
        return []


def kind_word(sub, kind) -> str:
    """'sql' + PROCEDURE -> 'sql procedure'; 'base table' + TABLE -> 'base table'."""
    s, k = str(sub or "").lower().replace("_", " "), str(kind or "object").lower().replace("_", " ")
    return s if s and k in s else f"{s} {k}".strip()


@router.get("/api/profile/search")
def search(q: str = Query(min_length=2, max_length=200), window: int = Query(default=30)) -> dict:
    like = f"%{q.strip()}%"
    out: list[dict] = []
    named: set[tuple[str, str]] = set()
    con = app_core_data._connect()
    try:
        for fqn, ttype in _rows(con, "f_sf_use_table_activity", window,
                                "SELECT DISTINCT table_fqn, table_type FROM {t} WHERE window_days = ? AND row_level = 'table' "
                                "AND table_fqn ILIKE ? LIMIT 200", [like]):
            out.append({"kind": "table", "id": fqn, "name": fqn, "sub": str(ttype or "table").lower().replace("_", " ")})
        tables = {o["id"].upper() for o in out}
        for fqn, kind, sub in _rows(con, "f_sf_use_last_active", window,
                                    "SELECT DISTINCT object_fqn, object_kind, object_subtype FROM {t} WHERE window_days = ? "
                                    "AND NOT COALESCE(is_total_row, FALSE) AND object_fqn ILIKE ? LIMIT 200", [like]):
            if fqn and fqn.upper() not in tables:
                out.append({"kind": "table" if str(kind).lower() == "table" else "object", "id": fqn, "name": fqn,
                            "sub": kind_word(sub, kind)})
        seen = {o["id"].upper() for o in out}
        # Streamlit apps: listed by SHOW, shared, or opened
        for table, col, more in (("f_sf_obj_streamlit_notebooks", "app_fqn", "AND app_type ILIKE '%streamlit%'"),
                                 ("f_sf_acc_streamlit_shares", "app_name", ""), ("f_sf_use_streamlit_access", "app_name", "")):
            for (name,) in _rows(con, table, window, f"SELECT DISTINCT {col} FROM {{t}} WHERE window_days = ? AND {col} ILIKE ? {more} LIMIT 100", [like]):
                if name and name.upper() not in seen:
                    seen.add(name.upper())
                    out.append({"kind": "object", "id": name, "name": name, "sub": "streamlit app"})
        for (name,) in _rows(con, "f_sf_use_table_procedures", window,
                             "SELECT DISTINCT procedure_name FROM {t} WHERE window_days = ? AND procedure_name ILIKE ? LIMIT 50", [like]):
            if name and not name.startswith("(") and name.upper() not in seen:
                out.append({"kind": "object", "id": name, "name": name, "sub": "procedure"})
        for kind, table, col in NAMED:
            # A masked account lists each person by the masked name, the one its story page opens on.
            mask = kind == "user" and app_identity.masking_enabled()
            for (name,) in _rows(con, table, window, f"SELECT DISTINCT {col} FROM {{t}} WHERE window_days = ? AND {col} IS NOT NULL"
                                 + ("" if mask else f" AND {col} ILIKE ?") + " LIMIT " + ("20000" if mask else "100"), [] if mask else [like]):
                name = app_identity.format_identity(name) if mask else str(name)
                if name.startswith("(") or (kind, name.upper()) in named or (mask and q.strip().lower() not in name.lower()):
                    continue
                named.add((kind, name.upper()))
                out.append({"kind": kind, "id": name, "name": name, "sub": kind})
        for tag, n in _rows(con, "f_sf_query_shape_names", window,
                            "SELECT main_query_tag, COUNT(*) FROM {t} WHERE window_days = ? AND main_query_tag ILIKE ? "
                            "GROUP BY 1 ORDER BY 2 DESC LIMIT 50", [like]):
            out.append({"kind": "tag", "id": tag, "name": tag, "sub": f"query tag · {n} shape{'' if n == 1 else 's'}"})
        for h, qtype, wh in _rows(con, "f_sf_query_shape_names", window,
                                  "SELECT query_parameterized_hash, query_type, warehouse_name FROM {t} WHERE window_days = ? "
                                  "AND query_parameterized_hash ILIKE ? ORDER BY credits DESC LIMIT 20", [f"{q.strip()}%"]):
            out.append({"kind": "shape", "id": h, "name": f"{qtype or 'statement'} #{h[:8]}", "sub": f"query shape · {wh or 'no warehouse'}"})
    finally:
        con.close()
    needle = q.strip().upper()
    # Whole-name hits first, then names that start with it, then the shortest.
    out.sort(key=lambda o: (o["name"].upper().split(".")[-1] != needle, not o["name"].upper().split(".")[-1].startswith(needle), len(o["name"])))
    return {"q": q, "matches": out[:LIMIT], "more": max(0, len(out) - LIMIT)}


# The checks whose rows the profile page draws; every other check sends only its summary.
ROW_IDS = {
    "sf_use_table_activity", "sf_use_last_active", "sf_use_object_activity", "sf_storage_unread_table_writes",
    "sf_storage_table_compute_cost", "sf_use_table_procedures", "sf_use_table_readers", "sf_use_table_daily",
    "sf_use_table_columns", "sf_use_top_query_shapes", "sf_use_related_tables", "sf_lin_declared_links",
    "sf_lin_copied_links", "sf_lin_table_flows", "sf_query_shape_names", "query_top_by_cost", "sf_query_shape_daily",
    "sf_obj_streamlit_notebooks",
}


@router.get("/api/profile/checks")
def checks(match: list[str] = Query(default=[]), window: int = Query(default=30), limit: int = Query(default=20, ge=1, le=500)) -> dict:
    """Every check with rows for the object. Money, status counts and the worst object come from the same
    summary as GET /api/findings (flagged rows, floors, the discount), so the $ agrees with every page."""
    pairs = [tuple(m.split(":", 1)) for m in match if ":" in m]
    cols = {c for c, _ in pairs}
    specs = {s.query_id: s for s in registry.load_registry()}
    have = app_core_data.finding_columns_batch(list(specs))
    ids = sorted(q for q, names in have.items() if cols & set(names))
    wins = {q: service.window_for(specs[q], window) for q in ids}
    summary = app_core_data.finding_window_counts([(q, wins[q]) for q in ids], match=pairs) if ids else {}
    discount = app_core_data.discount_info(app_config.load_settings()["discount_pct"])["effective"]
    out = []
    for qid in ids:
        sm = summary.get(qid) or {}
        if not sm.get("rows_total"):
            continue
        rows: list = []
        if qid in ROW_IDS:
            try:
                o = service.load_outcome(qid, window, limit=limit, match=pairs)
                if o.outcome == service.OUTCOME_OK_ROWS:
                    df = app_identity.mask_dataframe(app_pricing.apply(o.df, discount))
                    rows = service.records(df, service.classify_columns(list(df.columns), discount))
            except Exception:  # noqa: BLE001 -- one unreadable check never hides the others
                rows = []
        head = service.substitute_header_params(specs[qid], wins[qid])
        # The column that named the object, so a link can open the check narrowed to it.
        match_col = next((c for c, _ in pairs if c in have[qid]), None)
        out.append({"query_id": qid, "title": specs[qid].title, "actions": head.get("actions"), "window_days": wins[qid], "match_col": match_col,
                    "rows_total": sm.get("rows_total"), "status_counts": sm.get("status_counts"), "money": sm.get("money"),
                    "affected": sm.get("affected"), "rows": rows})
    return {"match": [list(p) for p in pairs], "checks": out}


@router.get("/api/profile/calls")
def calls(name: str, window: int = Query(default=30)) -> dict:
    """A procedure's calls. Who and per day come from the access log (a CALL names its procedure; overloads
    together); each call and its cost from sf_use_procedure_calls. None where the check is not in the export."""
    start, end = access_log._range(window)
    d = app_core_data.discount_info(app_config.load_settings()["discount_pct"])["effective"]
    out: dict = {"name": name, "who": None, "days": None, "calls": None, "totals": None}
    where = (f"FROM {access_log.LOG} WHERE object_domain = 'PROCEDURE' AND read_queries > 0 "
             "AND upper(regexp_replace(object_fqn, '[(].*$', '')) = upper(?) AND bucket_start >= ? AND bucket_start < ?")
    try:
        who = access_log._rows(f"SELECT user_name, role_name, client, via, SUM(read_queries) AS calls, "
                               f"MAX(last_at) AS last_at {where} GROUP BY 1, 2, 3, 4 ORDER BY calls DESC", [name, start, end])
        for w in who:
            w["user_name"] = access_log._who(w["user_name"])
        out["days"] = access_log._rows(f"SELECT CAST(CAST(bucket_start AS DATE) AS VARCHAR) AS day, SUM(read_queries) AS v "
                                       f"{where} GROUP BY 1 ORDER BY 1", [name, start, end])
        out["who"] = who
    except duckdb.Error:
        pass
    try:
        w = service.window_for(registry.by_id("sf_use_procedure_calls"), window)
        base = "FROM findings.f_sf_use_procedure_calls WHERE window_days = ? AND upper(procedure_name) = upper(?)"
        # a nested call's cost sits inside its outer call's: the two bases stay apart
        totals = access_log._rows(
            f"SELECT cost_basis, COUNT(*) AS calls, COUNT(est_usd_list) AS priced, SUM(est_usd_list) * (1 - ?) AS usd, "
            f"MAX(est_usd_list) * (1 - ?) AS max_usd {base} GROUP BY 1 ORDER BY 2 DESC", [d, d, w, name])
        rows = access_log._rows(
            f"SELECT query_id, started_at, user_name, role_name, warehouse_name, elapsed_s, called_from, cost_basis, "
            f"est_usd_list * (1 - ?) AS usd {base} ORDER BY started_at DESC LIMIT 100", [d, w, name])
        for r in rows:
            r["user_name"] = access_log._who(r["user_name"])
        out.update(totals=totals, calls=rows, truncated=app_core_data.truncation_info("sf_use_procedure_calls", w)["truncated"])
    except (duckdb.Error, KeyError):
        pass
    return out


@router.get("/api/profile/tables")
def tables() -> dict:
    """Every table the export names, for the Table filter: from table activity, else last active."""
    con = app_core_data._connect()
    try:
        names: set[str] = set()
        for sql in ("SELECT DISTINCT table_fqn FROM findings.f_sf_use_table_activity WHERE row_level = 'table'",
                    "SELECT DISTINCT object_fqn FROM findings.f_sf_use_last_active WHERE lower(object_kind) = 'table'"):
            try:
                names.update(r[0] for r in con.execute(sql).fetchall() if r[0])
            except duckdb.Error:
                pass
    finally:
        con.close()
    return {"tables": sorted(names)[:100000]}


@router.get("/api/profile/top")
def top(window: int = Query(default=30), n: int = Query(default=15, ge=1, le=50)) -> dict:
    """The costliest tables, for the profile before an object is picked: by compute that read or wrote them
    in the window, and by what they cost to store a month. Two lists, never added together."""
    d = app_core_data.discount_info(app_config.load_settings()["discount_pct"])["effective"]
    con = app_core_data._connect()
    out: dict = {"window": window, "compute": [], "storage": []}
    try:
        name = "database_name || '.' || schema_name || '.' || table_name"
        for key, col in (("compute", "est_compute_usd_list"), ("storage", "est_storage_usd_month")):
            try:
                rows = con.execute(
                    f"SELECT {name} AS fqn, {col} * (1 - ?) AS usd, read_queries, write_queries, storage_gb "
                    f"FROM findings.f_sf_storage_table_compute_cost WHERE row_level = 'table' AND NOT COALESCE(table_dropped, FALSE) "
                    f"AND window_days = (SELECT MAX(window_days) FROM findings.f_sf_storage_table_compute_cost WHERE window_days <= ?) "
                    f"AND {col} > 0 ORDER BY {col} DESC LIMIT ?", [d, window, n]).fetchall()
            except duckdb.Error:
                out[key] = None  # the check is not in this export
                continue
            out[key] = [{"fqn": r[0], "usd": r[1], "read_queries": r[2], "write_queries": r[3], "storage_gb": r[4]} for r in rows]
        # Tables by how they were used in the history the export has (up to a year): the biggest of each kind.
        try:  # the export's own $ per TB a month, as the compute-cost check priced storage
            price = con.execute("SELECT SUM(est_storage_usd_month) / NULLIF(SUM(storage_gb), 0) * 1024 "
                                "FROM findings.f_sf_storage_table_compute_cost WHERE row_level = 'table'").fetchone()[0]
        except duckdb.Error:
            price = None
        try:
            groups = con.execute(
                "SELECT use_pattern, COUNT(*), SUM(storage_gb) FROM findings.f_sf_use_last_active "
                "WHERE row_level = 'object' AND object_kind = 'TABLE' AND use_pattern IS NOT NULL GROUP BY 1").fetchall()
            out["patterns"] = []
            for pat, cnt, gb in groups:
                rows = con.execute(
                    "SELECT object_fqn, storage_gb, last_read_at, last_write_at, days_since_active FROM findings.f_sf_use_last_active "
                    "WHERE row_level = 'object' AND object_kind = 'TABLE' AND use_pattern = ? ORDER BY storage_gb DESC NULLS LAST, object_fqn LIMIT ?",
                    [pat, n]).fetchall()
                out["patterns"].append({"pattern": pat, "tables": cnt, "storage_gb": gb,
                                        "usd_month": gb / 1024 * price * (1 - d) if gb is not None and price else None,
                                        "top": [{"fqn": r[0], "storage_gb": r[1], "last_read_at": r[2], "last_write_at": r[3],
                                                 "days_since_active": r[4]} for r in rows]})
        except duckdb.Error:
            out["patterns"] = None
    finally:
        con.close()
    return out
