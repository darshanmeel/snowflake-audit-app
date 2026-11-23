"""app/api/fixes.py -- fixes marked done, so Cost > Before & after can set the days before a fix against
the days after it. Kept on this machine only, next to the settings (config/fixes.local.json, git-ignored);
nothing is written to Snowflake.

    GET    /api/fixes          every fix marked done
    POST   /api/fixes          mark one: {check_id, title, object, object_column, usd, kind, done_on, note}
    DELETE /api/fixes/{id}     unmark one
"""
from __future__ import annotations

import datetime as dt
import json
import uuid

from fastapi import APIRouter, Body, HTTPException

from app.core import config as app_config

router = APIRouter()
FIELDS = ("check_id", "title", "object", "object_column", "usd", "kind", "done_on", "note")


def _path():
    return app_config._config_dir() / "fixes.local.json"


def _read(strict: bool = False) -> list[dict]:
    """The fixes; a missing file is none. A file that will not parse reads empty for a list, but a write
    refuses it (strict) so it is never overwritten and lost."""
    try:
        return json.loads(_path().read_text(encoding="utf-8")).get("fixes", [])
    except FileNotFoundError:
        return []
    except (OSError, ValueError):
        if strict:
            raise HTTPException(409, f"{_path().name} could not be read; fix or move it, then try again")
        return []


def _write(fixes: list[dict]) -> None:
    p = _path()
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps({"fixes": fixes}, indent=1), encoding="utf-8")
    tmp.replace(p)


@router.get("/api/fixes")
def list_fixes() -> dict:
    return {"fixes": _read()}


@router.post("/api/fixes")
def add_fix(body: dict = Body(...)) -> dict:
    if not body.get("check_id"):
        raise HTTPException(422, "check_id is required")
    try:
        done = dt.date.fromisoformat(str(body.get("done_on") or dt.date.today().isoformat())[:10])
    except ValueError:
        raise HTTPException(422, "done_on must be a date, YYYY-MM-DD")
    fix = {k: body.get(k) for k in FIELDS}
    fix.update({"id": uuid.uuid4().hex[:10], "done_on": done.isoformat(), "note": str(body.get("note") or "")[:500]})
    _write(_read(strict=True) + [fix])
    return fix


@router.delete("/api/fixes/{fix_id}")
def delete_fix(fix_id: str) -> dict:
    fixes = _read(strict=True)
    left = [f for f in fixes if f.get("id") != fix_id]
    if len(left) == len(fixes):
        raise HTTPException(404, "no such fix")
    _write(left)
    return {"deleted": fix_id}
