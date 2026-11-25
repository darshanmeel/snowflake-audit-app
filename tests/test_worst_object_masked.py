"""The worst object of a check: a person is masked when masking is on, and only then."""
from __future__ import annotations

import sys
from pathlib import Path

import duckdb
import pytest

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.core import data as app_data  # noqa: E402


@pytest.fixture
def rows():
    con = duckdb.connect()
    con.execute("CREATE TABLE f AS SELECT 7 AS user_id, 'P_ONE' AS user_name, 9 AS warehouse_id, 'WH_ONE' AS warehouse_name")
    yield con, ["user_id", "user_name", "warehouse_id", "warehouse_name"]
    con.close()


def mask(tmp_path, monkeypatch, on: bool):
    monkeypatch.setenv("AUDIT_CONFIG_DIR", str(tmp_path))
    (tmp_path / "settings.yml").write_text(f"privacy:\n  mask_user_identities: {str(on).lower()}\n", encoding="utf-8")


def label(rows, col):
    con, cols = rows
    sql = app_data._label_sql(col, cols)
    return sql and con.execute(f"SELECT {sql} FROM f").fetchone()[0]


def test_an_id_gets_the_name_beside_it(rows, tmp_path, monkeypatch):
    mask(tmp_path, monkeypatch, False)
    assert label(rows, "warehouse_id") == "WH_ONE"
    assert label(rows, "user_id") == "P_ONE"
    assert label(rows, "user_name") is None


def test_a_masked_person_is_never_named(rows, tmp_path, monkeypatch):
    mask(tmp_path, monkeypatch, True)
    assert label(rows, "user_id") is None
    assert label(rows, "warehouse_id") == "WH_ONE"
