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


def test_an_id_gets_the_name_beside_it(rows, tmp_path, monkeypatch):
    mask(tmp_path, monkeypatch, False)
    con, cols = rows
    assert app_data._worst_label(con, "f", "warehouse_id", cols, "9") == "WH_ONE"
    assert app_data._worst_label(con, "f", "user_id", cols, "7") == "P_ONE"
    assert app_data._worst_label(con, "f", "user_name", cols, "P_ONE") is None


def test_a_masked_person_is_never_named(rows, tmp_path, monkeypatch):
    mask(tmp_path, monkeypatch, True)
    con, cols = rows
    assert app_data._worst_label(con, "f", "user_id", cols, "7") is None
    assert app_data._worst_label(con, "f", "warehouse_id", cols, "9") == "WH_ONE"
