"""The shapes of a large real export (tests/fake_snowflake/demo_real_export.py), each pinned to the right result."""
import pyarrow.parquet as pq
import pytest
from fastapi.testclient import TestClient

from tools import load_results, sql_smoke

CHECKS = ["sf_use_procedure_calls", "sf_lin_declared_links", "sf_lin_copied_links", "sf_lin_unused_views",
          "sf_use_object_activity", "sf_use_table_activity"]
CORE, RAW, VIEW = "CORE.PROJECT_TASKS", "STAGING.PROJECT_TASKS_RAW", "REPORTING.SALES.V_TASK_UPDATES"


@pytest.fixture(scope="module")
def export(tmp_path_factory):
    out = tmp_path_factory.mktemp("real_export") / "export"
    with pytest.MonkeyPatch.context() as m:
        m.setenv("DEMO_ONLY", "real_export")
        sql_smoke.run_smoke(windows=30, demo=True, only=CHECKS, export_to=out)
    return out


@pytest.fixture(scope="module")
def client(export, tmp_path_factory):
    db = tmp_path_factory.mktemp("real_export_db") / "real_export.duckdb"
    load_results.load_folder(export, db)
    with pytest.MonkeyPatch.context() as m:
        m.setenv("AUDIT_DB", str(db))
        from app.api.app import app
        yield TestClient(app)


def _rows(export, qid, window=30):
    return [r for r in pq.read_table(export / "findings" / f"{qid}.parquet").to_pylist() if r["window_days"] in (0, window)]


def test_a_call_carries_everything_it_ran_and_a_nested_call_only_its_own(export):
    calls = [r for r in _rows(export, "sf_use_procedure_calls") if r["procedure_name"].startswith("SHOP_P.CORE.")]
    inner = [r for r in calls if r["procedure_name"].endswith(".LOAD_TASKS")]
    outer = [r for r in calls if r["procedure_name"].endswith(".NIGHTLY")]
    assert len(inner) == 12 and len(outer) == 3
    assert {(r["is_nested"], r["cost_basis"]) for r in inner} == {(False, "whole_call"), (True, "own_statements")}
    nested = sorted((r for r in inner if r["is_nested"]), key=lambda r: r["started_at"])
    assert all(r["called_from"] == "SHOP_P.CORE.NIGHTLY" for r in nested)
    # NIGHTLY only makes the inner call, so its whole cost is what that call ran
    whole = [r["credits"] for r in sorted(outer, key=lambda r: r["started_at"])]
    assert whole == pytest.approx([r["credits"] for r in nested]) and min(whole) > 0


def test_a_call_nothing_was_attributed_to_has_no_cost_rather_than_zero(export):
    inner = [r for r in _rows(export, "sf_use_procedure_calls") if r["procedure_name"] == "SHOP_P.CORE.LOAD_TASKS"]
    newest = max(inner, key=lambda r: r["started_at"])
    assert newest["credits"] is None and newest["est_usd_list"] is None
    assert all(r["credits"] for r in inner if r is not newest)


def test_links_stay_with_the_copy_that_has_them(export):
    copied = {(r["source_fqn"], r["target_fqn"]) for r in _rows(export, "sf_lin_copied_links")}
    built = {(r["source_fqn"], r["target_fqn"]) for r in _rows(export, "sf_lin_declared_links")}
    assert (f"SHOP_P.{RAW}", f"SHOP_P.{CORE}") in copied and (f"SHOP_P.{CORE}", VIEW) in built
    for db in ("SHOP_Q", "SHOP_D"):
        assert not [x for x in copied | built if f"{db}.{CORE}" in x]
    tables = {r["table_fqn"] for r in _rows(export, "sf_use_table_activity")}
    assert {f"{db}.{CORE}" for db in ("SHOP_P", "SHOP_Q", "SHOP_D")} <= tables


def test_links_cover_more_than_tables_and_views(export):
    kinds = {r["target_kind"] for r in _rows(export, "sf_lin_declared_links")} | {r["source_kind"] for r in _rows(export, "sf_lin_declared_links")}
    assert {"STAGE", "EXTERNAL TABLE", "STREAM", "FUNCTION", "TASK", "MATERIALIZED VIEW"} <= kinds


def test_a_view_created_again_is_judged_on_its_newest_row(export):
    unused = [r["view_fqn"] for r in _rows(export, "sf_lin_unused_views")]
    assert "REPORTING.SALES.V_RECREATED" not in unused
    assert not [v for v in unused if v.endswith(".V_TASK_UPDATES")]
    # case makes two views, not one listed twice
    assert sum(v.endswith(".V_STOCK") for v in unused) == 2


def test_the_unused_views_check_is_not_out_of_itself(client):
    f = next(x for x in client.get("/api/findings", params={"window": 30}).json()["findings"] if x["query_id"] == "sf_lin_unused_views")
    a = f["affected"]
    assert a.get("listed_only") or a["total"] > a["flagged"], a


def test_run_in_snowflake_covers_only_the_picked_object(client):
    params = {"match": ["procedure_name:SHOP_P.CORE.LOAD_TASKS"]}
    one = client.get("/api/guide/sql/sf_use_procedure_calls", params=params).json()
    every = client.get("/api/guide/sql/sf_use_procedure_calls").json()
    assert one["narrowed"] is True and "= 'SHOP_P.CORE.LOAD_TASKS'" in one["sql"]
    assert every["narrowed"] is None and "LOAD_TASKS" not in every["sql"]
    none = client.get("/api/guide/sql/sf_use_procedure_calls", params={"match": ["no_such_column:X"]}).json()
    assert none["narrowed"] is False and none["sql"] == every["sql"]


def test_a_quote_in_a_picked_name_stays_inside_the_literal(client):
    sql = client.get("/api/guide/sql/sf_use_procedure_calls", params={"match": ["procedure_name:A'B"]}).json()["sql"]
    assert "'A''B'" in sql
