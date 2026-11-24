"""The real_shapes fake account (tests/fake_snowflake/demo_real_shapes.py): the patterns a real export
showed, each pinned to the result it once got wrong."""
import pyarrow.compute as pc
import pyarrow.parquet as pq
import pytest
from fastapi.testclient import TestClient

from app.core.finding_columns import money_column
from tools import load_results, sql_smoke

CHECKS = ["sf_wh_idle_minutes", "sf_wh_auto_suspend_tuning", "sf_query_failed_by_error",
          "sf_ai_spend_by_feature_reconciled", "sf_sec_admin_role_holders", "sf_obj_udfs_procedures", "sf_cost_invoice_vs_metered"]


@pytest.fixture(scope="module")
def export(tmp_path_factory):
    out = tmp_path_factory.mktemp("real_shapes") / "export"
    result = sql_smoke.run_smoke(scenario="real_shapes", only=CHECKS, export_to=out)
    return out, result["manifest"]


def _table(export, qid):
    return pq.read_table(export[0] / "findings" / f"{qid}.parquet")


def test_the_export_ran_as_a_real_one_does(export):
    manifest = export[1]
    # one 30-day run; the 90-day label reuses its rows and there is no 7-day one
    assert 7 not in manifest["windows"] and manifest["window_coverage"]["90"] == 30 and manifest["includes_today"] is True


def test_resumes_count_when_only_started_events_are_logged(export):
    # idle waste takes 60 s off per resume: zero resumes overstated it
    assert pc.sum(_table(export, "sf_wh_idle_minutes")["resumes"]).as_py() > 0
    assert pc.sum(_table(export, "sf_wh_auto_suspend_tuning")["observed_resumes"]).as_py() > 0


def test_one_error_code_is_one_row(export):
    codes = [c for c in _table(export, "sf_query_failed_by_error")["error_code"].to_pylist() if c is not None]
    numeric = [c for c in codes if str(c).isdigit()]
    assert numeric and all(len(str(c)) == 6 for c in numeric)


def test_ai_features_above_the_ai_services_line_show_as_a_negative_gap(export):
    t = _table(export, "sf_ai_spend_by_feature_reconciled").to_pylist()
    total = [r for r in t if r["is_total_row"]]
    assert total and total[0]["unexplained_credits"] < 0


def test_upper_case_invoice_types_still_tie_to_metering(export):
    rows = _table(export, "sf_cost_invoice_vs_metered").to_pylist()
    lines = [r for r in rows if r["usage_type"] != "ALL CREDITS"]
    total = [r for r in rows if r["usage_type"] == "ALL CREDITS"]
    assert lines and all(r["rating_type"].isupper() for r in lines)
    assert any(r["rating_type"] == "COMPUTE" and r["status"] == "OK" for r in lines)
    assert total[0]["invoice_usage"] > 0 and total[0]["effective_rate"] > 0


def test_sso_admins_are_not_password_users_without_mfa(export):
    rows = _table(export, "sf_sec_admin_role_holders").to_pylist()
    sso = [r for r in rows if r["has_password"] is False and not r["has_mfa"]]
    assert sso and all(not r["password_without_mfa"] for r in sso)


def test_a_repeated_per_row_figure_is_never_a_headline():
    assert money_column(["app_name", "est_warehouse_usd_list"]) is None


def test_functions_with_bracketed_signatures_are_counted(export, tmp_path, monkeypatch):
    db = tmp_path / "real_shapes.duckdb"
    load_results.load_folder(export[0], db)
    monkeypatch.setenv("AUDIT_DB", str(db))
    from app.api.app import app
    body = TestClient(app).get("/api/findings", params={"window": 30}).json()
    f = next(x for x in body["findings"] if x["query_id"] == "sf_obj_udfs_procedures")
    rows = _table(export, "sf_obj_udfs_procedures").num_rows
    assert rows > 0 and f["affected"]["total"] > 0, f["affected"]
