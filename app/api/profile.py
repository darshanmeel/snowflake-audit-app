"""app/api/profile.py -- the object profile's search: any table, view, procedure, stage, pipe, task, app,
query shape or query tag the export names, by part of its name.

    GET /api/profile/search?q=&window=   up to 25 matches: {kind, id, name, sub}
    GET /api/profile/checks?match=col:val&window=
                                         every check with rows for that object or shape: up to 20 rows each,
                                         priced and masked the way GET /api/finding/{id} returns them

kind is table, object (anything else with a full name), shape (a query_parameterized_hash) or tag (a query
tag). Each source is a check table; a check missing from the export adds nothing. Names only, never text.
"""
from __future__ import annotations

import duckdb
from fastapi import APIRouter, Query

from app.api import service
from app.core import config as app_config
from app.core import data as app_core_data
from app.core import identity as app_identity
from app.core import pricing as app_pricing
from app.core import registry

router = APIRouter()
LIMIT = 25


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


@router.get("/api/profile/search")
def search(q: str = Query(min_length=2, max_length=200), window: int = Query(default=30)) -> dict:
    like = f"%{q.strip()}%"
    out: list[dict] = []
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
                            "sub": str(sub or kind or "object").lower().replace("_", " ")})
        seen = {o["id"].upper() for o in out}
        for (name,) in _rows(con, "f_sf_use_table_procedures", window,
                             "SELECT DISTINCT procedure_name FROM {t} WHERE window_days = ? AND procedure_name ILIKE ? LIMIT 50", [like]):
            if name and not name.startswith("(") and name.upper() not in seen:
                out.append({"kind": "object", "id": name, "name": name, "sub": "procedure"})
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


@router.get("/api/profile/checks")
def checks(match: list[str] = Query(default=[]), window: int = Query(default=30), limit: int = Query(default=20, ge=1, le=200)) -> dict:
    pairs = [tuple(m.split(":", 1)) for m in match if ":" in m]
    cols = {c for c, _ in pairs}
    have = app_core_data.finding_columns_batch([s.query_id for s in registry.load_registry()])
    discount = app_core_data.discount_info(app_config.load_settings()["discount_pct"])["effective"]
    out = []
    for qid, names in sorted(have.items()):
        if not cols & set(names):
            continue
        try:
            o = service.load_outcome(qid, window, limit=limit, match=pairs)
        except Exception:  # noqa: BLE001 -- one unreadable check never hides the others
            continue
        if o.outcome != service.OUTCOME_OK_ROWS:
            continue
        df = app_identity.mask_dataframe(app_pricing.apply(o.df, discount))
        head = service.substitute_header_params(o.spec, o.window_days)
        out.append({"query_id": qid, "title": o.spec.title, "actions": head.get("actions"), "rows_total": o.rows_total,
                    "window_days": o.window_days, "rows": service.records(df, service.classify_columns(list(df.columns), discount))})
    return {"match": [list(p) for p in pairs], "checks": out}
