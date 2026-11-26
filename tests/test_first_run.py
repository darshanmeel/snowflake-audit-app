"""Tests for tools/first_run.py: the wrapper that chains tools/export_results.py ->
tools/load_results.py into one command, so the documented first-run flow is
"python tools/first_run.py" then "python -m app.api" (open http://127.0.0.1:8010/) instead of
two separate commands (README.md).

The subprocess layer is fully faked: tools/first_run.py's main() takes an injectable `run`
parameter (the same shape as subprocess.run) that every test replaces with FakeRun below, which
records every call and returns a scripted exit code -- no network, no real export, no load, ever.
tools/first_run.py is loaded by file path (the same importlib.util.spec_from_file_location
technique other test files use), so this runs correctly under a plain
`pytest tests/test_first_run.py -q` regardless of pytest's rootdir/sys.path behaviour.
"""
from __future__ import annotations

import datetime as dt
import importlib.util
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "tools" / "first_run.py"
NOW = dt.datetime(2026, 9, 28, 10, 30, 0, tzinfo=dt.timezone.utc)


def _load_module():
    spec = importlib.util.spec_from_file_location("first_run_under_test", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


# Loading this module at collection time is itself a guarantee: the Snowflake connector need not be
# installed to import tools/first_run.py, which spawns tools/export_results.py as a subprocess
# instead of importing it.
first_run = _load_module()


class FakeResult:
    def __init__(self, returncode: int):
        self.returncode = returncode


class FakeRun:
    """Stands in for subprocess.run: records every (cmd, kwargs) call and returns a scripted
    returncode per call index (0 once the script runs out), so tests can assert exact argv,
    ordering, and exit-code propagation without ever spawning a real process."""

    def __init__(self, returncodes=None):
        self.calls: list[dict] = []
        self._returncodes = list(returncodes) if returncodes is not None else []

    def __call__(self, cmd, **kwargs):
        self.calls.append({"cmd": list(cmd), "kwargs": kwargs})
        idx = len(self.calls) - 1
        rc = self._returncodes[idx] if idx < len(self._returncodes) else 0
        return FakeResult(rc)


def _argv(call: dict) -> list[str]:
    return call["cmd"]


def _expected_out_dir(tmp_path) -> Path:
    return tmp_path / "results" / first_run._stamp(NOW)


# ---------------------------------------------------------------------------
# Ordering and argv
# ---------------------------------------------------------------------------


def test_two_steps_run_in_order_with_right_argv(monkeypatch, tmp_path):
    monkeypatch.setenv("AUDIT_DATA_DIR", str(tmp_path))
    fake = FakeRun()
    rc = first_run.main([], run=fake, now=NOW)
    assert rc == 0
    assert len(fake.calls) == 2

    out_dir = _expected_out_dir(tmp_path)
    export_cmd = _argv(fake.calls[0])
    assert export_cmd[0] == sys.executable
    assert export_cmd[1] == "tools/export_results.py"
    assert export_cmd[export_cmd.index("--out") + 1] == str(out_dir)
    assert "--windows" not in export_cmd

    load_cmd = _argv(fake.calls[1])
    assert load_cmd[1] == "tools/load_results.py"
    assert load_cmd[2] == str(out_dir)

    # Every step runs from the repo root, regardless of the test runner's own cwd (the "works
    # from an unpacked zip" requirement).
    for call in fake.calls:
        assert call["kwargs"]["cwd"] == first_run.ROOT


def test_windows_passthrough(monkeypatch, tmp_path):
    monkeypatch.setenv("AUDIT_DATA_DIR", str(tmp_path))
    fake = FakeRun()
    first_run.main(["--windows", "90"], run=fake, now=NOW)
    export_cmd = _argv(fake.calls[0])
    assert export_cmd[export_cmd.index("--windows") + 1] == "90"


def test_out_dir_is_a_fresh_stamped_folder_under_the_data_folder(monkeypatch, tmp_path):
    monkeypatch.setenv("AUDIT_DATA_DIR", str(tmp_path))
    assert first_run.export_out_dir(NOW) == tmp_path / "results" / "20260928T103000Z"


def test_steps_stream_output_not_captured(monkeypatch, tmp_path):
    """House style (tools/gate.py's _run): subprocess output goes straight to the terminal, never
    captured/parsed."""
    monkeypatch.setenv("AUDIT_DATA_DIR", str(tmp_path))
    fake = FakeRun()
    first_run.main([], run=fake, now=NOW)
    for call in fake.calls:
        kwargs = call["kwargs"]
        assert kwargs.get("capture_output") is not True
        assert "stdout" not in kwargs
        assert "stderr" not in kwargs


# ---------------------------------------------------------------------------
# Failure propagation: stop at the first nonzero step, propagate its exit code.
# ---------------------------------------------------------------------------


def test_nonzero_exit_from_export_stops_chain_and_propagates(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("AUDIT_DATA_DIR", str(tmp_path))
    fake = FakeRun(returncodes=[2])
    rc = first_run.main([], run=fake, now=NOW)
    assert rc == 2
    assert len(fake.calls) == 1  # never reached load
    err = capsys.readouterr().err
    assert "step 1" in err
    assert "tools/export_results.py" in err


def test_export_failure_exit_2_points_at_env_example(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("AUDIT_DATA_DIR", str(tmp_path))
    fake = FakeRun(returncodes=[2])
    rc = first_run.main([], run=fake, now=NOW)
    assert rc == 2
    err = capsys.readouterr().err
    assert ".env.example" in err


def test_nonzero_exit_from_load_stops_chain_and_propagates(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("AUDIT_DATA_DIR", str(tmp_path))
    fake = FakeRun(returncodes=[0, 1])
    rc = first_run.main([], run=fake, now=NOW)
    assert rc == 1
    assert len(fake.calls) == 2
    err = capsys.readouterr().err
    assert "step 2" in err
    assert str(_expected_out_dir(tmp_path)) in err


def test_load_failure_never_prints_success_line(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("AUDIT_DATA_DIR", str(tmp_path))
    fake = FakeRun(returncodes=[0, 1])
    first_run.main([], run=fake, now=NOW)
    out = capsys.readouterr().out
    assert first_run.APP_CMD not in out
    assert first_run.APP_URL not in out


# ---------------------------------------------------------------------------
# Success: the final line names the URL to open.
# ---------------------------------------------------------------------------


def test_success_prints_app_command_and_url_as_final_lines(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("AUDIT_DATA_DIR", str(tmp_path))
    fake = FakeRun()
    rc = first_run.main([], run=fake, now=NOW)
    assert rc == 0
    out = capsys.readouterr().out
    assert first_run.APP_CMD in out
    lines = [line for line in out.splitlines() if line.strip()]
    assert lines[-1].strip() == f"then open {first_run.APP_URL} in a browser"


# ---------------------------------------------------------------------------
# Credentials: no token-shaped argument accepted or forwarded.
# ---------------------------------------------------------------------------


def test_no_credential_shaped_flag_in_parser():
    parser = first_run.build_parser()
    forbidden = ("token", "password", "secret", "credential")
    for action in parser._actions:  # noqa: SLF001
        for opt in action.option_strings:
            lname = opt.lstrip("-").lower()
            assert not any(bad in lname for bad in forbidden), f"forbidden flag found: {opt}"


def test_token_flag_rejected_by_argparse():
    with pytest.raises(SystemExit):
        first_run.parse_args(["--token", "dapi-should-not-work"])


def test_forwarded_argv_never_contains_a_token_shaped_flag(monkeypatch, tmp_path):
    monkeypatch.setenv("AUDIT_DATA_DIR", str(tmp_path))
    fake = FakeRun()
    first_run.main(["--windows", "30"], run=fake, now=NOW)
    for call in fake.calls:
        for part in _argv(call):
            assert "token" not in part.lower()
            assert "password" not in part.lower()
            assert "secret" not in part.lower()


def test_first_run_module_defines_no_credential_handling():
    forbidden_names = {
        "SNOWFLAKE_ACCOUNT", "SNOWFLAKE_USER", "SNOWFLAKE_PRIVATE_KEY_FILE",
        "connect", "_load_dotenv", "scrub_secrets",
    }
    assert forbidden_names.isdisjoint(vars(first_run).keys())


def test_mask_reaches_the_export_and_is_left_out_by_default():
    assert "--mask" not in first_run.export_argv(Path("x"), first_run.parse_args([]))
    cmd = first_run.export_argv(Path("x"), first_run.parse_args(["--mask", "user,ip"]))
    assert cmd[cmd.index("--mask") + 1] == "user,ip"


def test_start_takes_mask_and_refuses_to_add_checks_to_a_masked_export(tmp_path, monkeypatch):
    import start
    from app.core import datasource
    assert start.parse_args(["--mask", "all"]).mask == "all" and start.parse_args([]).mask is None
    done = tmp_path / "results" / "20260928T103000Z"
    done.mkdir(parents=True)
    (done / "manifest.json").write_text('{"masked": ["user"], "findings": {}}', encoding="utf-8")
    monkeypatch.setattr(datasource, "data_dir", lambda: tmp_path)
    with pytest.raises(start.Stop, match="is masked"):
        start.prepare_rerun([])


def _rerun_kept(tmp_path, monkeypatch, findings, *args, manifest_extra=None):
    """prepare_rerun on a fake finished export: the checks it keeps, and the run info it writes."""
    import shutil
    import start
    from app.core import datasource
    done = tmp_path / "results" / "20260928T103000Z"
    shutil.rmtree(tmp_path / "results", ignore_errors=True)
    (done / "findings").mkdir(parents=True)
    (done / "manifest.json").write_text(json.dumps({"findings": findings, "as_of": "2026-09-28T10:30:00Z", "days": 7,
                                                    **(manifest_extra or {})}), encoding="utf-8")
    monkeypatch.setattr(datasource, "data_dir", lambda: tmp_path)
    work = tmp_path / "results" / (start.prepare_rerun(*args) + ".tmp")
    kept = {json.loads(x)["qid"] for x in (work / "progress.jsonl").read_text(encoding="utf-8").splitlines()}
    return kept, json.loads((work / "run.json").read_text(encoding="utf-8"))


def test_rerun_fills_a_lite_export_unless_it_stays_lite(tmp_path, monkeypatch):
    from app.core import registry
    specs = {s.query_id: s for s in registry.load_registry()}
    left = {q: {"status": "not_assessed", "cause": "lite_check"} for q in ("sf_use_access_log", "sf_gov_tag_objects")}
    ran = {q: {"status": "ok"} for q in specs if q not in left}
    kept, info = _rerun_kept(tmp_path, monkeypatch, {**ran, **left}, [], True)
    assert not kept & set(left) and not info["lite"]
    kept, info = _rerun_kept(tmp_path, monkeypatch, {**ran, **left}, ["sf_wh_idle_minutes"], True, True)
    assert set(left) <= kept and info["lite"] and "sf_wh_idle_minutes" not in kept
    kept, _ = _rerun_kept(tmp_path, monkeypatch, {**ran, **left}, [], True, False, ["performance"])
    perf = {q for q, s in specs.items() if s.domain == "performance"}
    assert not kept & perf and set(left) <= kept, "an area rerun runs that area, and only it"


def test_rerun_standard_adds_the_standard_checks_a_lite_export_left_out(tmp_path, monkeypatch):
    from app.core import registry
    from tools import export_results as ex
    specs, light = {s.query_id: s for s in registry.load_registry()}, ex.lite_ids()
    std = next(q for q, s in specs.items() if s.tier == "standard" and q not in light)
    deep = next(q for q, s in specs.items() if s.tier == "deep" and q not in light)
    left = {q: {"status": "not_assessed", "cause": "lite_check"} for q in (std, deep)}
    ran = {q: {"status": "ok"} for q in specs if q not in left}
    kept, info = _rerun_kept(tmp_path, monkeypatch, {**ran, **left}, [], False)
    assert std not in kept and deep in kept, "standard runs the standard checks lite left out, not the deep ones"
    assert not info["lite"] and not info["deep"]
