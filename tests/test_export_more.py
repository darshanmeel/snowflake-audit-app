"""The export's own behaviour: how it prices, reads the edition, reports a sign-in failure, shows
progress, and how --validate groups what the role cannot read. A connector-shaped fake cursor stands in
for Snowflake; nothing here talks to a network.
"""
from __future__ import annotations

import datetime as dt
import json
import re
from pathlib import Path

import pyarrow as pa
import pytest

from app.core import datasource, reasons, registry
from tools import export_results as ex
from tools import first_run

NOW = dt.datetime(2026, 9, 21, 12, 0, tzinfo=dt.timezone.utc)
CHECK = "sf_wh_idle_minutes"
ENTERPRISE_CHECK = next(s.query_id for s in registry.load_registry()
                        if reasons.needs_enterprise(s.requires, s.empty_if) and not s.pre)


class SnowflakeError(Exception):
    def __init__(self, message: str, errno: int | None = None):
        super().__init__(message)
        self.errno = errno


class Cursor:
    """execute() logs and may raise; fetch_arrow_all() answers the export's own probes by their text."""

    def __init__(self, deny: dict[str, int] | None = None, edition: str | None = None, rates: list | None = None):
        self.deny, self.edition, self.rates = deny or {}, edition, rates
        self.log: list[str] = []
        self.last = ""

    def execute(self, sql: str):
        body = ex._COMMENT_RE.sub("", sql).strip()
        self.log.append(body)
        for needle, errno in self.deny.items():
            if needle in body:
                if errno == 904:
                    raise SnowflakeError(f"SQL compilation error: error line 1 at position 7 invalid identifier '{needle}'", errno)
                raise SnowflakeError(f"SQL compilation error: {needle} does not exist or not authorized.", errno)
        self.last = body
        return self

    def fetch_arrow_all(self) -> pa.Table:
        last = self.last
        if last.upper().startswith("SHOW"):
            raise RuntimeError("fetch_arrow_all is not supported for SHOW results")
        if "CURRENT_ACCOUNT()" in last and "AS a," in last:
            return pa.table({"A": ["ABC12345"], "R": ["AWS_US_EAST_1"], "N": ["ACCT"]})
        if "ORGANIZATION_USAGE.ACCOUNTS" in last:
            if self.edition is None:
                raise SnowflakeError("ORGANIZATION_USAGE.ACCOUNTS does not exist or not authorized.", 2003)
            return pa.table({"EDITION": [self.edition]})
        if "STORAGE_DAILY_HISTORY" in last and "AS rate" in last:
            # storage: invoice dollars over the TB actually stored, already per TB-month
            return pa.table({"RATE": [23.3], "DAYS": [90]})
        if "USAGE_IN_CURRENCY_DAILY" in last:
            return pa.table({"USAGE_KIND": ["compute", "storage"], "RATE": [3.0, 0.75],
                             "USAGE": [1000.0, 40.0], "DAYS": [90, 90]}) if self.rates is None else pa.table(self.rates)
        if "missing_from_show" in last:
            return pa.table({"METERED": [4], "MISSING_FROM_SHOW": [1]})
        if last.startswith("SELECT COUNT(*) AS n"):
            return pa.table({"N": [0]})
        return pa.table({"WINDOW_DAYS": [30], "STATUS": ["OK"]})

    @property
    def description(self):
        return None


class Conn:
    def __init__(self, cursor):
        self._c = cursor

    def cursor(self):
        return self._c

    def close(self):
        pass


def _export(tmp_path, cursor, **kw):
    kw.setdefault("only", [CHECK])
    return ex.run_export(tmp_path / "out", windows=30, connect_fn=lambda: Conn(cursor), now=NOW, **kw)


# ---- price: the effective rate, and where it came from ---------------------------------------------


def test_the_rate_sql_prices_only_consumption_and_leaves_out_ai_overage_and_rebates():
    sql = ex.org_rate_sql("ABC12345", NOW.date())
    assert "WHEN 'ai_compute' THEN 'ai'" in sql and "LOWER(billing_type) = 'consumption'" in sql
    assert "COALESCE(is_adjustment, FALSE) = FALSE" in sql
    assert "'overage'" in sql and "(AI|CORTEX|COCO|COWORK)" in sql
    assert "usage_type ILIKE" not in sql, "the rate no longer guesses from the usage_type text"
    pattern = re.compile(r"(^|.*_)(AI|CORTEX|COCO|COWORK)(_.*|$)")
    assert pattern.search("CORTEX_FUNCTIONS") and pattern.search("AI_SERVICES") and not pattern.search("CLOUD_SERVICES")
    assert not pattern.search("WAREHOUSE_METERING") and not pattern.search("SNOWPIPE_STREAMING")


def test_invoice_prices_are_marked_invoice_derived_with_their_basis(tmp_path):
    manifest = _export(tmp_path, Cursor())
    pricing = manifest["pricing"]
    assert pricing["source"] == "usage_in_currency_daily" and pricing["credit_price_usd"] == 3.0
    assert pricing["storage_source"] == "usage_in_currency_daily"
    # never the invoice view's own storage unit times 30: that read 30 times too high
    assert pricing["storage_price_usd_tb_month"] == pytest.approx(23.3)
    assert pricing["rate_basis"]["compute"] == {"days": 90, "usage": 1000.0}


def test_a_cli_price_wins_and_the_invoice_still_fills_the_other(tmp_path):
    pricing = _export(tmp_path, Cursor(), credit_price=4.0)["pricing"]
    assert pricing["source"] == "cli" and pricing["credit_price_usd"] == 4.0
    assert pricing["storage_source"] == "usage_in_currency_daily"
    both = _export(tmp_path, Cursor(), credit_price=4.0, storage_price=20.0)["pricing"]
    assert both["storage_source"] == "cli" and both["storage_price_usd_tb_month"] == 20.0


def test_the_invoice_beats_a_settings_price_and_settings_fill_in_without_one(tmp_path, monkeypatch):
    real = ex.app_config.load_settings
    monkeypatch.setattr(ex.app_config, "load_settings",
                        lambda: {**real(), "credit_price_usd": 2.5, "storage_price_usd_tb_month": 21.0})
    pricing = _export(tmp_path, Cursor())["pricing"]
    assert (pricing["source"], pricing["credit_price_usd"]) == ("usage_in_currency_daily", 3.0)
    assert pricing["storage_source"] == "usage_in_currency_daily"
    pricing = _export(tmp_path, Cursor(deny={"USAGE_IN_CURRENCY_DAILY": 2003}))["pricing"]
    assert (pricing["source"], pricing["credit_price_usd"]) == ("settings", 2.5)
    assert (pricing["storage_source"], pricing["storage_price_usd_tb_month"]) == ("settings", 21.0)


def test_no_price_anywhere_is_unpriced_never_zero(tmp_path, monkeypatch):
    real = ex.app_config.load_settings
    monkeypatch.setattr(ex.app_config, "load_settings",
                        lambda: {**real(), "credit_price_usd": None, "storage_price_usd_tb_month": None})
    cur = Cursor(deny={"USAGE_IN_CURRENCY_DAILY": 2003})
    pricing = _export(tmp_path, cur)["pricing"]
    assert pricing["credit_price_usd"] is None and pricing["source"] is None


def test_the_report_header_names_price_edition_and_timeout(tmp_path):
    _export(tmp_path, Cursor(edition="ENTERPRISE"))
    head = (tmp_path / "out" / "report.md").read_text(encoding="utf-8")
    assert "price: $3 per credit (usage_in_currency_daily)" in head and "edition: ENTERPRISE" in head
    assert f"statement timeout: {ex.DEFAULT_STATEMENT_TIMEOUT_S} s" in head


# ---- edition ---------------------------------------------------------------------------------------


def test_the_edition_is_read_from_the_organization_accounts_view():
    assert ex.detect_edition(Cursor(edition="Business Critical")) == {
        "edition": "BUSINESS_CRITICAL", "source": "organization_usage.accounts", "evidence": []}


def test_without_org_access_the_edition_is_inferred_from_features_or_unknown():
    unknown = ex.detect_edition(Cursor())
    assert unknown["edition"] is None, "a missing feature never proves Standard"

    class WithMasking(Cursor):
        def fetch_arrow_all(self):
            if "MASKING_POLICIES" in self.last:
                return pa.table({"N": [3]})
            return super().fetch_arrow_all()

    inferred = ex.detect_edition(WithMasking())
    assert inferred == {"edition": "ENTERPRISE", "source": "feature_evidence", "evidence": ["masking policy"]}


def test_an_enterprise_check_on_a_standard_account_is_edition_too_low_and_not_run(tmp_path):
    cur = Cursor(edition="STANDARD")
    manifest = _export(tmp_path, cur, only=[ENTERPRISE_CHECK, "cost_by_hour_of_day"])
    entry = manifest["findings"][ENTERPRISE_CHECK]
    assert entry["status"] == "not_assessed" and entry["not_assessed_reason"] == "edition_too_low"
    assert entry["cause"] == "edition_too_low" and "Enterprise" in entry["error"]
    assert not (tmp_path / "out" / "findings" / f"{ENTERPRISE_CHECK}.parquet").exists()
    assert manifest["findings"]["cost_by_hour_of_day"]["status"] != "not_assessed"
    assert manifest["edition"]["edition"] == "STANDARD"
    same = _export(tmp_path, Cursor(edition="ENTERPRISE"), only=[ENTERPRISE_CHECK])
    assert same["findings"][ENTERPRISE_CHECK]["status"] != "not_assessed" or \
        same["findings"][ENTERPRISE_CHECK]["not_assessed_reason"] != "edition_too_low"


def test_the_reason_is_carried_into_the_run_results_and_the_api_vocabulary(tmp_path, monkeypatch):
    from tools import load_results
    monkeypatch.setattr(load_results, "_load_tags", lambda *a, **k: None)  # the fake cursor has no tag sources
    manifest = _export(tmp_path, Cursor(edition="STANDARD"), only=[ENTERPRISE_CHECK])
    assert manifest["findings"][ENTERPRISE_CHECK]["cause"] == "edition_too_low"
    summary = load_results.load_folder(tmp_path / "out", tmp_path / "t.duckdb")
    sidecar = json.loads(datasource.sidecar(tmp_path / "t.duckdb", "run_results").read_text(encoding="utf-8"))
    row = next(r for r in sidecar["results"] if r["query_id"] == ENTERPRISE_CHECK)
    assert row["status"] == "failed" and row["reason"] == "edition_too_low"
    assert summary["failed_in_export"][ENTERPRISE_CHECK].startswith("edition_too_low")


# ---- errors: one line with a code and the fix ------------------------------------------------------


@pytest.mark.parametrize("exc,code,fix", [
    (SnowflakeError("JWT token is invalid.", 390144), "390144", "RSA_PUBLIC_KEY"),
    (SnowflakeError("Incorrect username or password was specified.", 390100), "390100", "SNOWFLAKE_USER"),
    (SnowflakeError("Role 'X' specified in the connect string is not granted to this user.", 390189), "390189", "GRANT ROLE"),
    (SnowflakeError("No active warehouse selected in the current session.", 606), "606", "SNOWFLAKE_WAREHOUSE"),
    (SnowflakeError("Failed to connect to DB: abc.snowflakecomputing.com:443", 250001), "250001", "SNOWFLAKE_ACCOUNT"),
    (SnowflakeError("Failed to connect to DB: abc.snowflakecomputing.com:443. Incoming request with IP/Token 192.0.2.1 "
                    "is not allowed to access Snowflake.", 250001), "250001", "SNOWFLAKE_HOST"),
    (FileNotFoundError("[Errno 2] No such file or directory: 'rsa_key.p8'"), None, "SNOWFLAKE_PRIVATE_KEY_FILE"),
    (ImportError("DLL load failed"), None, "pip install"),
])
def test_a_connection_error_is_one_line_with_its_code_and_the_fix(exc, code, fix):
    line = ex.explain_connection_error(exc)
    assert "\n" not in line and "Traceback" not in line and fix in line
    if code:
        assert code in line


def test_a_failed_sign_in_raises_the_one_line_error_and_leaves_no_temp_folder(tmp_path):
    def boom():
        raise SnowflakeError("JWT token is invalid.", 390144)

    with pytest.raises(ex.ExportConnectionError) as info:
        ex.run_export(tmp_path / "out", windows=30, only=[CHECK], connect_fn=boom, now=NOW)
    assert "390144" in str(info.value) and "\n" not in str(info.value)
    assert not (tmp_path / "out.tmp").exists() and not (tmp_path / "out").exists()


def test_a_failure_on_the_first_statement_is_a_connection_error_too(tmp_path):
    with pytest.raises(ex.ExportConnectionError) as info:
        ex.run_export(tmp_path / "out", windows=30, only=[CHECK], now=NOW,
                      connect_fn=lambda: Conn(Cursor(deny={"CURRENT_ACCOUNT()": 606})))
    assert "606" in str(info.value)
    assert not (tmp_path / "out.tmp").exists()


def test_main_prints_the_line_and_exits_1_for_a_sign_in_failure(tmp_path, monkeypatch, capsys):
    def boom(*a, **k):
        raise SnowflakeError("Incorrect username or password was specified.", 390100)

    monkeypatch.setattr(ex, "connect", boom)
    rc = ex.main(["--out", str(tmp_path / "o"), "--only", CHECK])
    err = capsys.readouterr().err
    assert rc == 1 and err.startswith("error: ") and "390100" in err and "Traceback" not in err


# ---- progress and the timeout ----------------------------------------------------------------------


def test_progress_is_reported_after_every_check(tmp_path):
    seen = []
    _export(tmp_path, Cursor(), only=[CHECK, "cost_by_hour_of_day"], progress=lambda i, n, q, e: seen.append((i, n, q, e["status"])))
    assert [(i, n, q) for i, n, q, _ in seen] == [(1, 2, CHECK), (2, 2, "cost_by_hour_of_day")]


def test_the_progress_line_names_the_check_its_rows_and_time(capsys):
    ex._print_progress(3, 10, CHECK, {"status": "ok", "exported_rows": 12, "duration_s": 1.5})
    ex._print_progress(4, 10, "x", {"status": "failed", "error_code": "904", "duration_s": 0.2})
    ex._print_progress(5, 10, "y", {"status": "not_assessed", "not_assessed_reason": "edition_too_low", "duration_s": 0.0})
    out = capsys.readouterr().out.splitlines()
    assert out[0] == f"[3/10] {CHECK}: ok, 12 rows, 1.5s"
    assert out[1] == "[4/10] x: failed [904], 0.2s" and "edition_too_low" in out[2]


def test_the_session_carries_a_statement_timeout(monkeypatch):
    seen = {}

    class FakeConnector:
        @staticmethod
        def connect(**kwargs):
            seen.update(kwargs)
            return object()

    import sys
    import types
    module = types.ModuleType("snowflake.connector")
    module.connect = FakeConnector.connect
    package = types.ModuleType("snowflake")
    package.connector = module
    monkeypatch.setitem(sys.modules, "snowflake", package)
    monkeypatch.setitem(sys.modules, "snowflake.connector", module)
    monkeypatch.setattr(ex, "_statement_timeout_s", 321)
    ex.connect({"SNOWFLAKE_ACCOUNT": "a", "SNOWFLAKE_USER": "u", "SNOWFLAKE_PASSWORD": "p"})
    assert seen["session_parameters"]["STATEMENT_TIMEOUT_IN_SECONDS"] == 321
    assert seen["session_parameters"]["TIMEZONE"] == "UTC"


def test_a_timeout_is_recorded_as_a_timeout_and_the_rest_go_on(tmp_path):
    cur = Cursor()
    real = cur.execute

    def execute(sql):
        if "WAREHOUSE_METERING_HISTORY" in sql and "RESULT_SCAN" in sql:
            raise SnowflakeError("Statement reached its statement or warehouse timeout of 900 second(s) and was canceled.", 630)
        return real(sql)

    cur.execute = execute
    manifest = _export(tmp_path, cur, only=[CHECK, "cost_by_hour_of_day"])
    assert manifest["findings"][CHECK]["status"] == "failed" and manifest["findings"][CHECK]["cause"] == "timeout"
    assert manifest["findings"]["cost_by_hour_of_day"]["status"] in ("ok", "empty")


# ---- --validate: grouped by cause, one GRANT each ---------------------------------------------------


def _validate(tmp_path, cursor, only):
    return ex.run_validate(tmp_path / "v", windows=7, only=only, credit_price=3.0,
                           connect_fn=lambda: Conn(cursor), now=NOW)


def test_validate_separates_unreadable_from_failed_and_gives_the_grant(tmp_path):
    cur = Cursor(deny={"ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY": 2003, "ACCOUNT_USAGE.ACCESS_HISTORY": 3001,
                       "credits_billed": 904})
    only = [CHECK, "cost_by_hour_of_day", "sf_lin_blast_radius"]
    summary = _validate(tmp_path, cur, only)
    groups = ex.validate_groups(summary)
    unreadable = groups["unreadable"]["no_access"]
    assert CHECK in unreadable["checks"]
    assert unreadable["grants"][0] == "GRANT IMPORTED PRIVILEGES ON DATABASE SNOWFLAKE TO ROLE <audit_role>;"
    assert len(unreadable["grants"]) == len(set(unreadable["grants"])), "one GRANT each"
    assert summary["checks"][CHECK]["status"] == "unreadable" and summary["checks"][CHECK]["cause"] == "no_access"
    assert all(e["status"] != "failed" for e in summary["checks"].values() if e["cause"] == "no_access")
    text = (tmp_path / "v" / "validate.md").read_text(encoding="utf-8")
    assert "The role can't read it" in text and "GRANT IMPORTED PRIVILEGES" in text and CHECK in text


def test_a_real_sql_error_is_failed_and_only_it_fails_the_run(tmp_path, monkeypatch, capsys):
    only = ["cost_by_hour_of_day"]
    summary = _validate(tmp_path, Cursor(deny={"usage_date": 904}), only)
    entry = summary["checks"]["cost_by_hour_of_day"]
    assert entry["status"] == "failed" and entry["cause"] == "sql_error" and entry["error_code"] == "904"
    assert "## SQL errors" in (tmp_path / "v" / "validate.md").read_text(encoding="utf-8")
    monkeypatch.setattr(ex, "connect", lambda *a, **k: Conn(Cursor(deny={"usage_date": 904})))
    assert ex.main(["--out", str(tmp_path / "v2"), "--validate", "--only", *only, "--credit-price", "3"]) == 1
    assert "SQL ERROR cost_by_hour_of_day [904]" in capsys.readouterr().out


def test_unreadable_sources_alone_exit_0(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(ex, "connect", lambda *a, **k: Conn(Cursor(deny={"ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY": 2003})))
    rc = ex.main(["--out", str(tmp_path / "v"), "--validate", "--only", CHECK, "--credit-price", "3"])
    out = capsys.readouterr().out
    assert rc == 0 and "0 SQL errors" in out and "The role can't read it" in out and "GRANT IMPORTED" in out


def test_a_standard_edition_check_is_edition_too_low_in_validate(tmp_path):
    cur = Cursor(edition="STANDARD", deny={"ACCOUNT_USAGE": 2003})
    summary = _validate(tmp_path, cur, [ENTERPRISE_CHECK])
    assert summary["checks"][ENTERPRISE_CHECK]["cause"] == "edition_too_low"
    assert summary["checks"][ENTERPRISE_CHECK]["status"] == "unreadable"
    assert "higher Snowflake edition" in (tmp_path / "v" / "validate.md").read_text(encoding="utf-8")


# ---- the shared vocabulary -------------------------------------------------------------------------


@pytest.mark.parametrize("message,code,cause", [
    ("SQL compilation error: Object 'X' does not exist or not authorized.", 2003, "no_access"),
    ("Insufficient privileges to operate on view 'X'", 3001, "no_access"),
    ("SQL compilation error: invalid identifier 'FOO'", 904, "sql_error"),
    ("Statement reached its statement or warehouse timeout of 900 second(s) and was canceled.", 630, "timeout"),
    ("SQL compilation error: this feature is not supported in your edition. Enterprise Edition is required.", None, "edition_too_low"),
    ("SQL compilation error: no such view 'A.B' in this account", None, "view_missing"),
])
def test_classify_error(message, code, cause):
    assert reasons.classify_error(message, code) == cause


def test_every_source_the_checks_read_has_a_grant_or_says_none_is_needed():
    for spec in registry.load_registry():
        for schema, name in spec.sources:
            key = f"SHOW {name}" if schema == "SHOW" else f"{schema}.{name}"
            line = reasons.grant_for(key)
            assert schema == "FUNCTION" or line, key
            assert schema == "FUNCTION" or "<audit_role>" in line or line.startswith("Use a role"), key


def test_trust_center_budgets_and_auth_policies_have_their_own_grant():
    assert "TRUST_CENTER_VIEWER" in reasons.grant_for("TRUST_CENTER.FINDINGS")
    assert "BUDGET_VIEWER" in reasons.grant_for("SHOW SNOWFLAKE.CORE.BUDGET INSTANCES")
    assert "APPLY AUTHENTICATION POLICY" in reasons.grant_for("SHOW AUTHENTICATION POLICIES")
    assert "APPLY PASSWORD POLICY" in reasons.grant_for("SHOW PASSWORD POLICIES")
    assert "ORGANIZATION_BILLING_VIEWER" in reasons.grant_for("ORGANIZATION_USAGE.RATE_SHEET_DAILY")
    assert "ORGANIZATION_USAGE_VIEWER" in reasons.grant_for("ORGANIZATION_USAGE.LOGIN_HISTORY")


# ---- first_run and refresh: prices and folder names ---------------------------------------------------


def test_first_run_passes_the_prices_to_the_export():
    args = first_run.parse_args(["--windows", "90", "--credit-price", "3.5", "--storage-price", "23"])
    cmd = first_run.export_argv(Path("out"), args)
    assert cmd[-5:] == ["--credit-price", "3.5", "--storage-price", "23.0", "--deep"]
    assert "--credit-price" not in first_run.export_argv(Path("out"), first_run.parse_args([]))


def test_first_run_and_refresh_name_the_folder_the_same_way_and_newest_is_last(tmp_path):
    stamp = first_run._stamp(NOW)
    assert stamp == datasource.results_stamp(NOW) == "20260921T120000Z"
    for name in ("20260920T101500Z", "20260921-090000", "20260921T120000Z", "20260101T000000Z"):
        (tmp_path / "results" / name).mkdir(parents=True)
    assert [p.name for p in datasource.results_folders(tmp_path)] == [
        "20260921T120000Z", "20260921-090000", "20260920T101500Z", "20260101T000000Z"]


def test_refresh_uses_the_export_default_row_cap_and_the_shared_stamp():
    source = (Path(__file__).resolve().parent.parent / "app" / "api" / "refresh.py").read_text(encoding="utf-8")
    assert "--max-rows" not in source.split("def _run", 1)[1].split("def _remove_old_dbs", 1)[0].replace(
        "# No --max-rows: the export's own default", "")
    assert "datasource.results_stamp()" in source
    assert 'strftime("%Y%m%d-%H%M%S")' not in source


def test_refresh_passes_on_a_typed_price_but_reads_an_invoice_storage_price_again(tmp_path):
    from app.api import refresh
    folder = tmp_path / "results" / "20260921T120000Z"
    folder.mkdir(parents=True)
    (folder / "manifest.json").write_text(json.dumps({"pricing": {
        "source": "cli", "credit_price_usd": 4.0, "storage_price_usd_tb_month": 22.5,
        "storage_source": "usage_in_currency_daily"}}), encoding="utf-8")
    assert refresh._last_prices(tmp_path) == ["--credit-price", "4.0"]
    (folder / "manifest.json").write_text(json.dumps({"pricing": {
        "source": "cli", "credit_price_usd": 4.0, "storage_price_usd_tb_month": 22.5, "storage_source": "cli"}}),
        encoding="utf-8")
    assert refresh._last_prices(tmp_path) == ["--credit-price", "4.0", "--storage-price", "22.5"]


def test_the_settings_price_keys_validate():
    from app.core import config
    assert config.DEFAULT_SETTINGS["credit_price_usd"] is None
    ok = config._validate_settings({"credit_price_usd": 3.2, "storage_price_usd_tb_month": 23})
    assert ok["credit_price_usd"] == 3.2
    for bad in ({"credit_price_usd": 0}, {"credit_price_usd": "3"}, {"storage_price_usd_tb_month": -1}):
        with pytest.raises(config.SettingsError):
            config._validate_settings(bad)


# ---- the README states no fixed count ---------------------------------------------------------------


def test_the_readme_names_what_a_run_needs():
    text = (Path(__file__).resolve().parent.parent / "README.md").read_text(encoding="utf-8")
    assert not re.search(r"It runs \d+ SQL checks", text)
    assert "[12/" in text and "openssl genrsa 2048" in text and "TRUST_CENTER_VIEWER" in text
    assert "BUDGET_VIEWER" in text and "APPLY AUTHENTICATION POLICY" in text and "Download ZIP" in text
    assert "source .venv/bin/activate" in text and r".venv\Scripts\Activate.ps1" in text
    assert not re.search(r"[A-Za-z]:\\Users\\", text), "no absolute local path in the README"


def test_a_standard_export_marks_deep_checks_not_assessed_and_deep_runs_them(tmp_path):
    from app.core import registry
    deep_check = next(s.query_id for s in registry.load_registry()
                      if s.tier == "deep" and s.executable and s.query_id not in ex.lite_ids())
    every = [q for q in ex.load_checks() if q in (CHECK, deep_check)]
    # no --only: a standard export; a fake load_checks keeps it to these two checks
    real = ex.load_checks
    ex.load_checks = lambda *a, **k: {q: t for q, t in real(*a, **k).items() if q in every}
    try:
        std = ex.run_export(tmp_path / "std", windows=30, connect_fn=lambda: Conn(Cursor()), now=NOW)
        full = ex.run_export(tmp_path / "deep", windows=30, connect_fn=lambda: Conn(Cursor()), now=NOW, deep=True)
    finally:
        ex.load_checks = real
    assert std["findings"][deep_check]["not_assessed_reason"] == "deep_check" and not std["deep"]
    assert full["findings"][deep_check].get("not_assessed_reason") != "deep_check" and full["deep"]


def _run_few(tmp_path, ids, name, **kw):
    """run_export with no --only, kept to these checks by a fake load_checks."""
    real = ex.load_checks
    ex.load_checks = lambda *a, **k: {q: t for q, t in real(*a, **k).items() if q in ids}
    try:
        return ex.run_export(tmp_path / name, windows=30, connect_fn=lambda: Conn(Cursor()), now=NOW, **kw)
    finally:
        ex.load_checks = real


def test_the_lite_list_names_real_checks_and_holds_the_core():
    light, specs = ex.lite_ids(), {s.query_id: s for s in registry.load_registry()}
    assert light and light <= set(specs)
    assert CHECK in light and "sf_obj_broken_views" in light and "sf_dt_cost" in light
    assert {specs[q].domain for q in light} == set(ex.AREAS.values())


def test_lite_leaves_out_the_rest_and_standard_holds_lite(tmp_path):
    light = ex.lite_ids()
    other = next(s.query_id for s in registry.load_registry()
                 if s.tier == "standard" and s.executable and s.query_id not in light)
    deep_lite = next(s.query_id for s in registry.load_registry() if s.tier == "deep" and s.query_id in light)
    lite = _run_few(tmp_path, {CHECK, other, deep_lite}, "lite", lite=True)
    assert lite["lite"] and not lite["deep"]
    assert lite["findings"][other]["not_assessed_reason"] == "lite_check"
    assert lite["findings"][CHECK].get("not_assessed_reason") != "lite_check"
    std = _run_few(tmp_path, {other, deep_lite}, "std")
    assert not std["lite"] and std["findings"][deep_lite].get("not_assessed_reason") != "deep_check"
    assert std["findings"][other].get("not_assessed_reason") != "lite_check"


def test_an_area_export_runs_just_those_areas(tmp_path):
    perf = next(s.query_id for s in registry.load_registry() if s.domain == "performance" and s.executable)
    out = _run_few(tmp_path, {CHECK, perf}, "area", areas=["performance"])
    assert set(out["findings"]) == {perf} and out["areas"] == ["performance"]
    assert ex.parse_areas(["performance,cost", "ai", "cost"]) == ["performance", "cost", "ai"]
    with pytest.raises(ex.ExportConfigError, match="no area called nope"):
        ex.parse_areas(["nope"])


def test_the_kit_knows_the_same_lite_checks_and_areas():
    from tools.export_kit import run_export as kit
    index = json.loads((Path(ex.ROOT) / "tools" / "export_kit" / "queries" / "index.json").read_text(encoding="utf-8"))
    assert {q for q, m in index["checks"].items() if m.get("lite")} == ex.lite_ids()
    assert kit.AREAS == ex.AREAS


def test_the_standard_admin_checks_walk_up_from_the_admin_roles_only():
    checks = ex.load_checks()
    ctx = {"as_of_date": "2026-09-21", "account_id": "A", "cloud": "AWS"}
    for qid in ("sf_sec_admin_role_holders", "sf_sec_users_without_mfa", "sf_sec_stale_users",
                "sf_sec_network_policy_coverage", "sf_audit_admin_sessions", "sf_audit_admin_signins",
                "sf_sec_new_login_sources", "sf_sec_privatelink_bypass", "sf_secx_key_and_password_age",
                "sf_secx_key_pair_age", "sf_secx_pat_hygiene", "sf_secx_session_policy_coverage",
                "sf_secx_user_auth_state"):
        sql = ex.render(checks[qid], days=30, params=ex.params_for(qid, {}), ctx=ctx)
        # every depth, but only the admin roles' ancestors: never the walk down from every role
        assert "FROM sf_sec_admin_reach r" in sql and "sf_sec_role_reach" not in sql, qid


def _undefined_ctes(sql: str, block_ctes: set) -> set:
    import sqlglot
    from sqlglot import exp
    tree = sqlglot.parse_one(sql, read="snowflake")
    defined = {c.alias_or_name.lower() for c in tree.find_all(exp.CTE)}
    used = {t.name.lower() for t in tree.find_all(exp.Table) if not t.db}
    return (used & block_ctes) - defined


def test_block_reuse_never_leaves_a_cte_undefined():
    # A real connection runs each shared block once; a block that reads a CTE it lacks fails there.
    block_ctes = {n.lower() for p in (ex.SQL_DIR / "common").glob("*.sql")
                  for n in ex._CTE_NAME.findall(p.read_text(encoding="utf-8"))}

    class Async:
        n = 0

        def execute(self, sql):
            if _undefined_ctes(sql, block_ctes):
                fell_back.append(sql.rsplit("FROM", 1)[-1].strip())
                raise SnowflakeError("Object does not exist or not authorized.", 2003)
            Async.n += 1
            self.sfqid = f"q{Async.n}"

        def execute_async(self, sql):
            self.execute(sql)

    fell_back = []
    from app.core import config
    ctx = {"as_of_date": "2026-09-21", "account_id": "A", "cloud": "AWS", "credit_price_usd": 3.0}
    thresholds = config.load_thresholds()
    bad = {}
    for qid, text in ex.load_checks().items():
        if "__INCLUDE_" not in text:
            continue
        ex._BLOCK_IDS.clear()
        params = ex.params_for(qid, thresholds)
        cached = ex.cache_blocks(Async(), text, days=30, params=params, ctx=ctx, sql_dir=ex.SQL_DIR,
                                 show_ids=["s1", "s2"])
        sql = ex.pin_result_scans(ex.render(cached, days=30, params=params, ctx=ctx), ["s1", "s2"])
        missing = _undefined_ctes(sql, block_ctes)
        if missing:
            bad[qid] = missing
    assert not bad, bad
    # every block runs on its own (with the blocks it reads), so none falls back to inline
    assert not fell_back, sorted(set(fell_back))


def test_a_split_show_reads_as_one_union_and_a_plain_show_by_its_id():
    sql = ("SELECT * FROM TABLE(RESULT_SCAN(LAST_QUERY_ID(-2))) a "
           "JOIN TABLE(RESULT_SCAN(LAST_QUERY_ID())) b ON a.x = b.x")
    out = ex.pin_result_scans(sql, [["p1", "p2"], "w1"])
    assert "(SELECT * FROM TABLE(RESULT_SCAN('p1')) UNION ALL SELECT * FROM TABLE(RESULT_SCAN('p2'))) a" in out
    assert "TABLE(RESULT_SCAN('w1')) b" in out


def test_the_admin_walk_returns_the_same_admin_rows_as_the_full_walk():
    import duckdb
    from tools import sql_smoke
    con = duckdb.connect()
    con.execute("ATTACH ':memory:' AS snowflake")
    con.execute("CREATE SCHEMA snowflake.account_usage")
    con.execute("CREATE TABLE snowflake.account_usage.roles (name VARCHAR, deleted_on TIMESTAMP)")
    con.execute("CREATE TABLE snowflake.account_usage.grants_to_roles (name VARCHAR, grantee_name VARCHAR, "
                "granted_on VARCHAR, granted_to VARCHAR, privilege VARCHAR, table_catalog VARCHAR, deleted_on TIMESTAMP)")
    con.execute("CREATE TABLE snowflake.account_usage.grants_to_users (grantee_name VARCHAR, role VARCHAR, deleted_on TIMESTAMP)")
    roles = ["ACCOUNTADMIN", "SECURITYADMIN", "SYSADMIN", "USERADMIN", "ORGADMIN", "PLATFORM", "TEAM", "ANALYST"]
    con.executemany("INSERT INTO snowflake.account_usage.roles VALUES (?, NULL)", [[r] for r in roles])
    # child, parent: the parent holds the child. TEAM > PLATFORM > ACCOUNTADMIN is two hops above a user.
    edges = [("PLATFORM", "TEAM"), ("ACCOUNTADMIN", "PLATFORM"), ("SYSADMIN", "ACCOUNTADMIN"),
             ("SECURITYADMIN", "ACCOUNTADMIN"), ("USERADMIN", "SECURITYADMIN"), ("ANALYST", "SYSADMIN")]
    con.executemany("INSERT INTO snowflake.account_usage.grants_to_roles VALUES (?, ?, 'ROLE', 'ROLE', 'USAGE', NULL, NULL)", edges)
    con.executemany("INSERT INTO snowflake.account_usage.grants_to_users VALUES (?, ?, NULL)",
                    [("U1", "TEAM"), ("U2", "ANALYST"), ("U3", "SYSADMIN"), ("U4", "SECURITYADMIN")])
    common = ex.SQL_DIR / "common"
    admins = "('ACCOUNTADMIN', 'SECURITYADMIN', 'ORGADMIN', 'USERADMIN', 'SYSADMIN')"
    cols = "user_name, granted_role, role_name, depth, path"
    full = (f"WITH {(common / 'sf_sec_user_roles.sql').read_text(encoding='utf-8')} "
            f"SELECT {cols} FROM sf_sec_user_roles WHERE role_name IN {admins}")
    walk = f"WITH {(common / 'sf_sec_admin_user_roles.sql').read_text(encoding='utf-8')} SELECT {cols} FROM sf_sec_admin_user_roles"
    got = [sorted(con.execute(sql_smoke.to_duckdb(q, [])).fetchall()) for q in (full, walk)]
    assert got[0] == got[1]
    assert ("U1", "TEAM", "ACCOUNTADMIN", 2, "TEAM > PLATFORM > ACCOUNTADMIN") in got[1]


# ---- resume: a cut-short export carries on where it stopped ------------------------------------------


def test_resume_keeps_the_checks_already_done_and_runs_the_rest(tmp_path, monkeypatch):
    two = [CHECK, "sf_wh_oversized"]
    calls: list[str] = []
    real = ex._run_check

    def stop_on_second(cur, qid, *a, **k):
        calls.append(qid)
        if qid == two[1]:
            raise KeyboardInterrupt  # the user's Ctrl+C after the first check
        return real(cur, qid, *a, **k)

    monkeypatch.setattr(ex, "_run_check", stop_on_second)
    with pytest.raises(KeyboardInterrupt):
        ex.run_export(tmp_path / "out", windows=30, only=two, connect_fn=lambda: Conn(Cursor()), now=NOW)
    work = tmp_path / "out.tmp"
    assert ex.read_run_info(work)["windows"] == 30 and set(ex.resumed_entries(work)) == {CHECK}

    calls.clear()
    monkeypatch.setattr(ex, "_run_check", real)
    seen: list[str] = []
    monkeypatch.setattr(ex, "_run_check", lambda cur, qid, *a, **k: (seen.append(qid), real(cur, qid, *a, **k))[1])
    shown: list[tuple] = []
    manifest = ex.run_export(tmp_path / "out", windows=30, only=two, connect_fn=lambda: Conn(Cursor()), now=NOW, resume=True,
                             progress=lambda i, n, qid, e: shown.append((i, n, qid)))
    assert seen == [two[1]], "only the check the stop cut off runs again"
    assert shown == [(1, 1, two[1])], "a kept check is neither counted nor shown as run"
    assert set(manifest["findings"]) == set(two) and (tmp_path / "out").is_dir() and not work.exists()


def test_rerun_probes_only_what_it_runs_and_keeps_the_last_probe(tmp_path, monkeypatch):
    two = [CHECK, "sf_wh_oversized"]
    real = ex._run_check

    def stop_on_second(cur, qid, *a, **k):
        if qid == two[1]:
            raise KeyboardInterrupt
        return real(cur, qid, *a, **k)

    monkeypatch.setattr(ex, "_run_check", stop_on_second)
    with pytest.raises(KeyboardInterrupt):
        ex.run_export(tmp_path / "out", windows=30, only=two, connect_fn=lambda: Conn(Cursor()), now=NOW)
    work = tmp_path / "out.tmp"
    before = {"probed": 9, "unreadable": {"KEPT.ONLY_VIEW": "no access"}, "failed_pre": {}, "warehouses": None}
    (work / ex.VISIBILITY_FILE).write_text(json.dumps(before), encoding="utf-8")
    monkeypatch.setattr(ex, "_run_check", real)
    asked: list[list[str]] = []
    probe = ex.probe_visibility
    monkeypatch.setattr(ex, "probe_visibility", lambda cur, specs, **k: (asked.append([s.query_id for s in specs]), probe(cur, specs, **k))[1])
    manifest = ex.run_export(tmp_path / "out", windows=30, only=two, connect_fn=lambda: Conn(Cursor()), now=NOW, resume=True)
    assert asked == [[two[1]]], "only the check that runs is probed"
    assert manifest["visibility"]["unreadable"]["KEPT.ONLY_VIEW"] == "no access"
