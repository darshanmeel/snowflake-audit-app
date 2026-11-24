"""tests/test_access_log.py: the access log routes (overview, one object, one person) on the fake account's test DB."""
from __future__ import annotations

import sys
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.api import access_log  # noqa: E402
from app.api.app import app  # noqa: E402

client = TestClient(app)


def test_objects_are_busiest_first_and_flag_sensitive_tables():
    body = client.get("/api/access/log/objects", params={"window": 30}).json()
    busy = [o["reads"] + o["writes"] + o["ddl"] for o in body["objects"]]
    assert busy == sorted(busy, reverse=True) and body["truncated"] is False
    sens = client.get("/api/access/log/objects", params={"window": 30, "sensitive": True}).json()["objects"]
    assert sens and all(o["sensitive"] in ("tagged", "suggested") for o in sens)


def test_one_object_stays_in_the_window_and_its_parts_add_up():
    name = client.get("/api/access/log/objects", params={"window": 7}).json()["objects"][0]["object_fqn"]
    body = client.get("/api/access/log", params={"object": name, "window": 7, "split": "client"}).json()
    t = body["tiles"]
    total = t["reads"] + t["writes"] + t["ddl"]
    days = {d for s in body["per_day"]["series"] for d in s["values"]}
    assert days and all(body["start"] <= d < body["end"] for d in days)
    assert sum(v for s in body["per_day"]["series"] for v in s["values"].values()) == total
    assert sum(r["reads"] + r["writes"] + r["ddl"] for r in body["who"]) == total
    # three kinds of access, each counting only its own queries
    kinds = {s["k"]: s for s in body["statements"]}
    assert set(kinds) <= {"SELECT", "DML", "DDL"}
    assert all(s["writes"] == 0 and s["ddl"] == 0 for k, s in kinds.items() if k == "SELECT")
    assert all(s["reads"] == 0 and s["ddl"] == 0 for k, s in kinds.items() if k == "DML")
    # off hours are judged for people only
    assert all(w["off_hours"] is None for w in body["who"] if not w["is_person"])


def test_off_hours_counts_people_only_and_follow_the_offset():
    base = client.get("/api/access/overview", params={"window": 30, "offset": 0}).json()
    people = {r["user_name"] for r in client.get("/api/access/people", params={"window": 30}).json()["people"] if r["is_person"]}
    assert base["off_hours"] and {p["user_name"] for p in base["off_hours"]} <= people
    shifted = client.get("/api/access/overview", params={"window": 30, "offset": 6}).json()
    assert sum(p["off_hours"] for p in shifted["off_hours"]) != sum(p["off_hours"] for p in base["off_hours"])
    # the heatmap reads None (shown "–") where the person has no grant path to the object
    assert any(v is None for r in base["heat"] for v in r["cells"])


def test_a_person_has_hours_of_use_and_a_service_user_none():
    body = client.get("/api/access/person", params={"user": "ANALYST_DAN", "window": 30}).json()
    assert body["tiles"]["is_person"] and len(body["hours"]["on"]) == 24 and body["objects"]
    assert client.get("/api/access/person", params={"user": "SYSTEM", "window": 30}).json()["hours"] is None


def test_settings_default_to_utc_business_hours():
    assert client.get("/api/access/settings").json() == {"offset": 0, "start": 7, "end": 19}


def test_a_missing_log_reads_503(monkeypatch):
    monkeypatch.setattr(access_log, "LOG", "findings.f_no_such_table")
    assert client.get("/api/access/log/objects").status_code == 503


def test_the_overview_breaks_all_objects_down_and_the_heatmap_can_show_every_object():
    sens = client.get("/api/access/overview", params={"window": 30}).json()
    allo = client.get("/api/access/overview", params={"window": 30, "heat": "all"}).json()
    total = sum(r["reads"] + r["writes"] + r["ddl"] for r in sens["by"]["client"])
    assert total == sens["queries"] == sum(s["queries"] for s in sens["statements"])
    assert set(sens["heat_objects"]) <= set(allo["heat_objects"]) and len(allo["heat_objects"]) >= len(sens["heat_objects"])


def test_rollup_counts_every_kind_and_the_kind_filter_finds_procedures():
    db = client.get("/api/access/rollup", params={"window": 30, "level": "database"}).json()["rows"]
    analytics = next(r for r in db if r["k"] == "ANALYTICS_DB")
    assert analytics["procedures"] >= 1 and analytics["functions"] >= 1 and analytics["tables"] >= 1
    procs = client.get("/api/access/log/objects", params={"window": 30, "kind": "procedure"}).json()["objects"]
    assert {o["object_fqn"] for o in procs} == {"ANALYTICS_DB.PUBLIC.LOAD_ORDERS_SP", "ANALYTICS_DB.PUBLIC.NIGHTLY_SP", "ANALYTICS_DB.CORE.LOAD_ORDERS(VARCHAR)"}
    scoped = client.get("/api/access/log/objects", params={"window": 30, "prefix": "ANALYTICS_DB.MARTS"}).json()["objects"]
    assert scoped and all(o["object_fqn"].startswith("ANALYTICS_DB.MARTS.") for o in scoped)


def test_a_procedure_shows_what_its_queries_did_and_rows_name_it_as_via():
    body = client.get("/api/access/log", params={"object": "ANALYTICS_DB.PUBLIC.LOAD_ORDERS_SP", "window": 30}).json()
    did = {r["object_fqn"]: r for r in body["did"]}
    assert body["kind"] == "PROCEDURE" and did["ANALYTICS_DB.CORE.ORDERS"]["writes"] > 0 and did["RAW_DB.LANDING.ORDERS_RAW"]["reads"] > 0
    orders = client.get("/api/access/log", params={"object": "ANALYTICS_DB.CORE.ORDERS", "window": 30}).json()
    assert any("LOAD_ORDERS_SP" in (w["via"] or "") for w in orders["who"])
    # a nested CALL: the MERGE names the inner procedure; the outer one only did the inner CALL
    outer = {r["object_fqn"] for r in client.get("/api/access/log", params={
        "object": "ANALYTICS_DB.PUBLIC.NIGHTLY_SP", "window": 30}).json()["did"]}
    assert outer == {"ANALYTICS_DB.PUBLIC.LOAD_ORDERS_SP"}
    assert did["ANALYTICS_DB.CORE.ORDERS"]["writes"] == 7


def test_a_prefix_is_a_name_not_a_like_pattern():
    assert client.get("/api/access/log/objects", params={"window": 30, "prefix": "ANALYTICS_D_"}).json()["objects"] == []


def test_a_cut_export_is_complete_from_the_bucket_after_the_oldest(monkeypatch):
    monkeypatch.setattr(access_log.app_core_data, "truncation_info", lambda q, *a: {"truncated": True, "max_rows": 10})
    cut = access_log._cut()
    days = sorted({str(r["b"])[:10] for r in access_log._rows(f"SELECT DISTINCT bucket_start AS b FROM {access_log.LOG}", [])})
    hours = sorted({(str(r["d"]), r["h"]) for r in access_log._rows(
        f"SELECT DISTINCT usage_date AS d, hour_utc AS h FROM {access_log.HOURS}", [])})
    d, h = hours[1]
    assert cut["truncated"] and cut["complete_from"] == days[1]
    assert cut["hours_truncated"] and cut["hours_complete_from"] == (d[:10] if h == 0 else f"{d[:10]} {h:02d}:00")
    for route, q in (("/api/access/overview", {}), ("/api/access/person", {"user": "ANALYST_DAN"}), ("/api/access/flags", {})):
        body = client.get(route, params={"window": 30, **q}).json()
        assert body["hours_truncated"] and body["hours_complete_from"] == cut["hours_complete_from"], route


def test_masking_on_keeps_every_real_user_name_out_of_every_access_route(monkeypatch):
    raw = {r["u"] for r in access_log._rows(f"SELECT DISTINCT user_name AS u FROM {access_log.LOG} "
                                             f"WHERE user_name IS NOT NULL", [])}
    monkeypatch.setattr(access_log.identity, "masking_enabled", lambda: True)
    dan = access_log.identity.format_identity("ANALYST_DAN")
    routes = [("/api/access/log/objects", {}), ("/api/access/overview", {"heat": "all"}),
              ("/api/access/log", {"object": "ANALYTICS_DB.CORE.CUSTOMERS"}), ("/api/access/rollup", {}),
              ("/api/access/apps", {}), ("/api/access/flags", {}), ("/api/access/people", {}),
              ("/api/access/person", {"user": dan}), ("/api/access/person", {"role": "ANALYST_ROLE"}),
              ("/api/access/tags", {})]
    tags = client.get("/api/access/tags").json()["tags"]
    routes += [("/api/access/tag", {"tag": t["tag_fqn"]}) for t in tags[:3]]

    def strings(v, key=""):
        if isinstance(v, dict):
            for k, x in v.items():
                yield from strings(x, k)
        elif isinstance(v, list):
            for x in v:
                yield from strings(x, key)
        elif isinstance(v, str) and not key.startswith("object") and key != "heat_objects":  # a user stage is named after its user
            yield from v.split(", ")

    for route, q in routes:
        r = client.get(route, params={"window": 30, **q})
        assert r.status_code == 200, route
        leaked = raw & set(strings(r.json()))
        assert not leaked, (route, q, leaked)
    assert client.get("/api/access/person", params={"user": dan, "window": 30}).json()["tiles"]["objects"]


def test_streamlit_apps_list_who_opened_them_and_what_they_read():
    body = client.get("/api/access/apps", params={"window": 30}).json()
    assert body["app"] == "ANALYTICS_DB.APPS.SALES_DASH"
    assert {w["user_name"] for w in body["who"]} == {"ANALYST_CARA", "ANALYST_DAN", "ADMIN_ALICE", "ANALYST_EVA"}
    assert [o["object_fqn"] for o in body["objects"]] == ["ANALYTICS_DB.CORE.CUSTOMERS"]


def test_a_streamlit_app_shows_shares_who_can_open_who_opened_from_where_and_what_it_ran_as():
    body = client.get("/api/access/apps", params={"window": 30, "app": "ANALYTICS_DB.APPS.SALES_DASH"}).json()
    shares = {(r["grantee_name"], r["privilege"]): r for r in body["shares"]}
    assert shares[("PUBLIC", "USAGE")]["revoked_at"] and not shares[("ANALYST_ROLE", "USAGE")]["revoked_at"]
    assert "ANALYST_CARA" in body["can_open"]
    cara = next(w for w in body["who"] if w["user_name"] == "ANALYST_CARA")
    assert cara["client_ips"] == "203.0.113.21" and cara["runs"] == 4
    assert {(r["user_name"], r["role_name"]) for r in body["runs_as"]} == {("SVC_BI", "BI_ROLE")}


def test_a_role_lists_its_users_and_a_user_lists_kinds_and_apps():
    role = client.get("/api/access/person", params={"role": "ETL_ROLE", "window": 30}).json()
    assert role["role"] == "ETL_ROLE" and role["tiles"]["users"] >= 1 and role["hours"] is None
    user = client.get("/api/access/person", params={"user": "ANALYST_CARA", "window": 30}).json()
    assert {k["kind"] for k in user["kinds"]} >= {"table"} and user["apps"][0]["app_name"] == "ANALYTICS_DB.APPS.SALES_DASH"


def test_each_viewer_shows_the_role_used_and_the_grant_path_to_the_app():
    who = {w["user_name"]: w for w in client.get("/api/access/apps", params={"window": 30}).json()["who"]}
    assert who["ANALYST_CARA"]["roles"] == "ANALYST_ROLE"
    assert ["ANALYST_CARA", "ANALYST_ROLE"] in who["ANALYST_CARA"]["access_paths"]


def test_an_app_with_callers_rights_runs_as_each_viewer_and_a_view_read_by_an_insert_is_its_source():
    body = client.get("/api/access/apps", params={"window": 30, "app": "ANALYTICS_DB.APPS.MARKETING_APP"}).json()
    assert body["rights"] == "caller" and all(w["app_queries"] for w in body["who"])
    assert client.get("/api/access/apps", params={"window": 30, "app": "ANALYTICS_DB.APPS.SALES_DASH"}).json()["rights"] == "owner"
    views = client.get("/api/access/log/objects", params={"window": 30, "kind": "view"}).json()["objects"]
    for v in views:
        kinds = [s["k"] for s in client.get("/api/access/log", params={"object": v["object_fqn"], "window": 30}).json()["statements"]]
        assert "DML" not in kinds, (v["object_fqn"], kinds)


def test_look_into_first_flags_admin_roles_app_risks_and_service_logins_high_first():
    body = client.get("/api/access/flags", params={"window": 30}).json()
    kinds = {f["kind"] for f in body["flags"]}
    assert {"admin_role", "admin_app", "service_ui"} <= kinds
    sev = [f["severity"] for f in body["flags"]]
    assert sev == sorted(sev, key=lambda s: s != "high") and body["high"] + body["medium"] == len(sev)
    assert any(f["kind"] == "admin_app" and f["role"] == "ACCOUNTADMIN" for f in body["flags"])


def test_owner_and_who_can_share_an_app_or_grant_on_a_table():
    app = client.get("/api/access/apps", params={"window": 30, "app": "ANALYTICS_DB.APPS.SALES_DASH"}).json()["control"]
    assert app["owner"] == "BI_ROLE" and {"role": "BI_ROLE", "why": "owner"} in app["granters"]
    assert any(g["why"] == "manage grants" for g in app["granters"]) and app["granter_users"]
    assert client.get("/api/access/log", params={"window": 30, "object": "ANALYTICS_DB.CORE.CUSTOMERS"}).json()["control"]["owner"]


def test_flags_narrow_to_one_object_one_type_or_apps():
    get = lambda **q: client.get("/api/access/flags", params={"window": 30, **q}).json()["flags"]
    one = get(object="ANALYTICS_DB.CORE.ORDERS")
    assert one and all(f.get("object") == "ANALYTICS_DB.CORE.ORDERS" for f in one)
    assert all(f["kind"] in ("admin_app", "app_public", "app_owner_admin") for f in get(kind="streamlit"))
    assert not {"admin_app", "app_public", "app_owner_admin"} & {f["kind"] for f in get(kind="table")}
