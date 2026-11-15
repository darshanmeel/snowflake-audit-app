"""The per-check row cap (:row_cap): both runners keep cap rows per window, mark the window cut, and the
manifest records the cap each check was cut at; an explicit --max-rows wins over it."""
from __future__ import annotations

import importlib.util

import pyarrow as pa

from tools import export_results as ex
from tools import export_shared, make_export_kit
from tests import test_export_more as tm

CAP = 3
CTX = {"as_of_date": "2026-09-21", "account_id": "ABC12345", "cloud": "AWS"}


class CapCursor(tm.Cursor):
    """Answers the export's probes like test_export_more; a check reads cap + 1 rows."""

    def fetch_arrow_all(self) -> pa.Table:
        table = super().fetch_arrow_all()
        if table.column_names == ["WINDOW_DAYS", "STATUS"]:
            return pa.table({"WINDOW_DAYS": [30] * (CAP + 1), "STATUS": ["OK"] * (CAP + 1)})
        return table

    @property
    def description(self):
        return None


def test_the_cap_rule():
    assert export_shared.row_cap({"row_cap": CAP}, None, 50_000) == CAP
    assert export_shared.row_cap({"row_cap": CAP}, 2, 50_000) == 2, "an explicit --max-rows wins"
    assert export_shared.row_cap({}, None, 50_000) == 50_000


def test_the_export_keeps_cap_rows_and_records_the_cap(tmp_path, monkeypatch):
    real = ex.params_for
    monkeypatch.setattr(ex, "params_for", lambda qid, thresholds: {**real(qid, thresholds), "row_cap": CAP})
    manifest = tm._export(tmp_path, CapCursor())
    entry = manifest["findings"][tm.CHECK]
    windows = len(entry["truncated_windows"])
    assert entry["max_rows"] == CAP and entry["truncated"] and windows
    assert entry["exported_rows"] == CAP * windows
    assert manifest["max_rows"] == ex.DEFAULT_MAX_ROWS


def test_the_kit_keeps_cap_rows(monkeypatch):
    spec = importlib.util.spec_from_file_location("kit_run_export", make_export_kit.KIT / "run_export.py")
    kit = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(kit)
    cur = CapCursor()
    table, truncated = kit.run_windows(cur, "x", "SELECT 30 AS window_days, 'OK' AS status",
                                       labels_days=[(7, 7), (30, 30)], params={}, pre=[], ctx=CTX,
                                       max_rows=CAP, check=True)
    assert table.num_rows == 2 * CAP and truncated == [7, 30]
    assert f"LIMIT {CAP + 1}" in cur.log[-1]
