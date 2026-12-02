#!/usr/bin/env python3
"""One command from an unzipped folder to the app in the browser.

    python start.py                 set up, sign in, export 30 days, load, open the app
    python start.py --windows 90    the same with 90 days
    python start.py --refresh       export again even when data is already loaded
    python start.py --mask all      names become tokens before anything is saved
    python start.py --workers 4     4 checks at once (browser sign-in: one tab per session, one after another)

First run: makes .venv, installs requirements.txt, and asks for the account, user, role, warehouse
and private key file (blank key = sign in through the browser), saved in the git-ignored .env.
It checks the sign-in before the export, so a typo costs seconds and is asked again.
The export reads what the role can see; the rest shows in the app as "the role can't see it".
Later runs open the data already loaded. Stdlib only, so the system Python can run it.
"""
from __future__ import annotations

import argparse
import getpass
import hashlib
import os
import re
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VENV = ROOT / ".venv"
VENV_PY = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
DOTENV = ROOT / ".env"
REQS = ROOT / "requirements.txt"
STAMP = VENV / "requirements.sha256"
INNER = "--_in-venv"
# Asked in this order; a blank answer leaves the key out of .env.
PROMPTS = (
    ("SNOWFLAKE_ACCOUNT", "Account (orgname-account_name, or locator.region; behind PrivateLink paste its privatelink address)", True),
    ("SNOWFLAKE_HOST", "Host (only if the account needs one, e.g. behind PrivateLink; blank: keep the current one, or none)", False),
    ("SNOWFLAKE_USER", "User", True),
    ("SNOWFLAKE_ROLE", "Role (blank: the user's default role)", False),
    ("SNOWFLAKE_WAREHOUSE", "Warehouse (blank: the user's default warehouse)", False),
    ("SNOWFLAKE_PRIVATE_KEY_FILE", "Private key file, .p8 (blank: sign in through the browser)", False),
)


class Stop(Exception):
    """A problem the user can fix: print the message and exit, no traceback."""


def parse_args(argv: list[str]) -> argparse.Namespace:
    ap = argparse.ArgumentParser(prog="start.py", description=__doc__.splitlines()[0])
    ap.add_argument("--windows", type=int, default=30, metavar="DAYS", help="days of history to export (30, the app's own window; 7 is the fastest)")
    ap.add_argument("--refresh", action="store_true", help="export again even when data is already loaded")
    ap.add_argument("--workers", type=int, default=None, metavar="N",
                    help="checks run at once (default 4, or 1 with browser sign-in; each session signs in once)")
    ap.add_argument("--timeout-minutes", type=int, default=None, metavar="N",
                    help="cancel any one statement after N minutes (default 5; 10 or 15 for a large account)")
    ap.add_argument("--resume", nargs="?", const="", default=None, metavar="STAMP",
                    help="carry on a stopped export: the latest, or the one named")
    ap.add_argument("--rerun", nargs="*", default=None, metavar="CHECK",
                    help="run again the checks that failed or timed out in the last export (or the checks named, or the --area named), keeping the rest; with deep (the default), also the checks a lite or standard export left out")
    ap.add_argument("--deep", action="store_true", default=True, help="run the deep checks too: role hierarchy, tags and sensitive data, lineage, who reads what (the default)")
    ap.add_argument("--standard", dest="deep", action="store_false", help="leave the deep checks out (role hierarchy, tags and sensitive data, lineage, who reads what): faster on a large account")
    ap.add_argument("--lite", action="store_true", help="only the lite checks: cost, waste and savings, performance, storage, pipelines, AI and serverless, basic audit and lineage; the fastest")
    ap.add_argument("--area", action="append", metavar="AREAS",
                    help="run just these areas, comma-separated: cost, compute, performance, pipelines, storage, ai, governance; with --rerun, run them again into the last export")
    ap.add_argument("--access-history", choices=["direct", "shared"], default=None,
                    help="direct: each check reads ACCESS_HISTORY and QUERY_HISTORY; shared: read each once (default: access_history in the settings)")
    ap.add_argument("--mask", default=None, metavar="KINDS",
                    help="replace these kinds of names with tokens before anything is saved, e.g. user,account,ip or all (default: privacy.mask_fields in the settings)")
    ap.add_argument("--port", type=int, default=None, help="app port (8010, or the next free one)")
    ap.add_argument("--no-browser", action="store_true", help="don't open the browser")
    ap.add_argument(INNER, action="store_true", help=argparse.SUPPRESS)
    return ap.parse_args(argv)


# ---- stage 1, system Python: the virtual environment ----

def venv_ok() -> bool:
    """A half-made or old .venv (no pip, Python below 3.11, base Python gone) is rebuilt, not reused."""
    if not VENV_PY.exists():
        return False
    probe = subprocess.run([str(VENV_PY), "-c", "import sys, pip; sys.exit(sys.version_info < (3, 11))"],
                           capture_output=True)
    return probe.returncode == 0


def setup_venv() -> None:
    """Make .venv and install requirements.txt, again only when requirements.txt changes."""
    if not venv_ok():
        print("Creating .venv ...", flush=True)
        if subprocess.run([sys.executable, "-m", "venv", "--clear", str(VENV)]).returncode or not venv_ok():
            hint = " On Debian or Ubuntu, install python3-venv first." if sys.platform.startswith("linux") else ""
            raise Stop(f"Could not create .venv with this Python (see above).{hint}")
    want = hashlib.sha256(REQS.read_bytes()).hexdigest()
    if STAMP.exists() and STAMP.read_text(encoding="utf-8").strip() == want:
        return
    print("Installing packages (a few minutes the first time) ...", flush=True)
    if subprocess.run([str(VENV_PY), "-m", "pip", "install", "--disable-pip-version-check", "-r", str(REQS)],
                      cwd=ROOT).returncode:
        raise Stop("pip could not install the packages (see above). Check the network or proxy, then run this again.")
    STAMP.write_text(want, encoding="utf-8")


# ---- stage 2, .venv Python: sign in, export, open ----

def env_lines() -> list[str]:
    if not DOTENV.exists():
        return []
    try:
        return DOTENV.read_text(encoding="utf-8-sig").splitlines()
    except UnicodeDecodeError:
        raise Stop(f"{DOTENV} is not UTF-8. Save it as UTF-8, or delete it to be asked again.") from None


def env_key(line: str) -> str:
    return line.strip().removeprefix("export ").partition("=")[0].strip()


def read_env() -> dict[str, str]:
    """The same reading as the export: the environment first, then the first line of .env per key."""
    env = {k: v for k, v in os.environ.items() if k.startswith("SNOWFLAKE_") and v}
    for raw in env_lines():
        key, sep, value = raw.strip().removeprefix("export ").partition("=")
        key = key.strip()
        if sep and not key.startswith("#") and not env.get(key):
            env[key] = value.strip().strip("'\"")
    return env


def clean_account(value: str) -> str:
    """People paste the URL; the connector wants orgname-account_name or locator.region."""
    value = re.sub(r"^https?://", "", value.strip(), flags=re.I).split("/")[0]
    return re.sub(r"\.snowflakecomputing\.com$", "", value, flags=re.I)


def ask_env(force: bool = False) -> dict[str, str]:
    """Ask for the sign-in details (all of them when force) and save them in .env; never echoes a value."""
    env = read_env()
    if not force and env.get("SNOWFLAKE_ACCOUNT") and env.get("SNOWFLAKE_USER"):
        return env
    print(f"\nSign-in details (saved in {DOTENV}):")
    new = {}
    for key, label, required in PROMPTS:
        while True:
            value = input(f"  {label}: ").strip().strip("'\"")
            if key == "SNOWFLAKE_PRIVATE_KEY_FILE" and value and not Path(value).expanduser().is_file():
                print("    No file there; try again, or leave blank for the browser.")
                continue
            if value or not required:
                break
        if key == "SNOWFLAKE_ACCOUNT":
            value = clean_account(value)
            # a PrivateLink address goes in as the host; the account is the part before it
            if value.lower().endswith(".privatelink"):
                new["SNOWFLAKE_HOST"] = f"{value}.snowflakecomputing.com"
                value = value[: -len(".privatelink")]
        if key == "SNOWFLAKE_PRIVATE_KEY_FILE" and value:
            value = str(Path(value).expanduser().resolve())
        if key == "SNOWFLAKE_HOST":
            # a blank answer keeps the host the account line set, or the one .env already had
            value = re.sub(r"^https?://", "", value, flags=re.I).split("/")[0] or new.get("SNOWFLAKE_HOST") or env.get("SNOWFLAKE_HOST", "")
        if value:
            new[key] = value
    # Every asked key is replaced, so a blank answer drops an old or placeholder line too.
    asked = {k for k, _, _ in PROMPTS}
    lines = [x for x in env_lines() if env_key(x) not in asked]
    DOTENV.write_text("\n".join(lines + [f"{k}={v}" for k, v in new.items()]) + "\n", encoding="utf-8")
    for k in asked:
        os.environ.pop(k, None)
    return read_env()


def key_passphrase(env: dict[str, str]) -> None:
    """An encrypted key needs its passphrase: asked each run, kept in memory for the export and Refresh."""
    key = env.get("SNOWFLAKE_PRIVATE_KEY_FILE")
    if not key or env.get("SNOWFLAKE_PRIVATE_KEY_PASSPHRASE"):
        return
    try:
        encrypted = "ENCRYPTED" in Path(key).read_text(encoding="utf-8", errors="ignore")[:200]
    except OSError:
        return
    if encrypted:
        os.environ["SNOWFLAKE_PRIVATE_KEY_PASSPHRASE"] = getpass.getpass("  Passphrase for the private key: ")


def check_sign_in(env: dict[str, str]) -> str | None:
    """None when the sign-in works and a warehouse is in use, else what went wrong and how to fix it."""
    from tools import export_results as ex  # noqa: E402 - tools/ is not a package
    try:
        conn = ex.connect({**env, **{k: v for k, v in os.environ.items() if k.startswith("SNOWFLAKE_") and v}})
    except Exception as exc:  # noqa: BLE001 - any sign-in failure is reported the same way
        return ex.explain_connection_error(exc)
    try:
        role, warehouse = conn.cursor().execute("SELECT CURRENT_ROLE(), CURRENT_WAREHOUSE()").fetchone()
    finally:
        conn.close()
    if not warehouse:
        wh = env.get("SNOWFLAKE_WAREHOUSE")
        # A warehouse that is named but not in use: its name is wrong, or the role has no USAGE on it.
        if wh:
            return (f"signed in as role {role}, but the warehouse {wh} from {DOTENV.name} is not in use: check its name, "
                    f"and that the role can use it (GRANT USAGE ON WAREHOUSE {wh} TO ROLE {role};).")
        return f"signed in as role {role}, but no warehouse is in use: set SNOWFLAKE_WAREHOUSE in {DOTENV.name}."
    print(f"Signed in: role {role}, warehouse {warehouse}.", flush=True)
    return None


def db_in_use() -> bool:
    """On Windows the load cannot replace the database while an app still has it open."""
    from app.core import datasource
    path = datasource.db_path()
    if not path.exists():
        return False
    import duckdb
    try:
        duckdb.connect(str(path)).close()
    except Exception as e:  # noqa: BLE001 - a lock shows up as different error types by version
        text = str(e).lower()
        if "set lock" in text or "conflicting lock" in text or "used by another process" in text or "being used" in text:
            return True
        # Not a lock: a file this DuckDB cannot read (another version, or cut short). Moved aside, so the load builds a new one.
        aside = path.with_name(path.name + ".unreadable")
        aside.unlink(missing_ok=True)
        path.replace(aside)
        print(f"The old database could not be read ({str(e).splitlines()[0][:160]}); moved to {aside.name}.", flush=True)
    return False


def has_data() -> bool:
    from app.core import datasource
    return bool(os.environ.get("AUDIT_DB")) or datasource.current_db() is not None or datasource.db_path().exists()


def free_port(start: int) -> int:
    """Binding is instant and also refuses ports Windows has reserved, which look free to a connect."""
    for port in range(start, start + 50):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port
    raise Stop(f"No free port from {start} to {start + 49}; pass --port.")


def open_when_up(port: int) -> None:
    for _ in range(240):
        with socket.socket() as s:
            s.settimeout(0.5)
            if not s.connect_ex(("127.0.0.1", port)):
                webbrowser.open(f"http://127.0.0.1:{port}/")
                return
        time.sleep(0.5)


def remove_old_results() -> None:
    """Keep the newest two results folders, as Refresh does, and drop exports cut off part way."""
    import shutil
    from app.api import refresh
    from app.core import datasource
    base = datasource.data_dir()
    refresh._remove_old_results(base, keep=set())  # noqa: SLF001 - the same rule as Refresh
    for tmp in (base / "results").glob("*.tmp"):
        shutil.rmtree(tmp, ignore_errors=True)


def unfinished_runs() -> list[tuple[str, dict, int]]:
    """(stamp, run info, checks done) per cut-short export, newest first."""
    from app.core import datasource
    sys.path.insert(0, str(ROOT / "tools"))
    import export_results as ex  # noqa: E402 - tools/ is not a package
    out = []
    for work in sorted((datasource.data_dir() / "results").glob("*.tmp"), reverse=True):
        info = ex.read_run_info(work)
        if info:
            out.append((work.name.removesuffix(".tmp"), info, len(ex.resumed_entries(work))))
    return out


def pick_resume(wanted: str) -> str:
    """The stamp to resume: the one named, else the latest stopped export."""
    runs = unfinished_runs()
    if not runs:
        raise Stop("No stopped export to resume. Run python start.py --refresh for a new one, or --rerun to "
                   "run the failed checks of the last one again.")
    stamp = wanted.removesuffix(".tmp") if wanted else runs[0][0]
    match = [r for r in runs if r[0] == stamp]
    if not match:
        raise Stop(f"No stopped export {stamp}. These can be resumed: {', '.join(r[0] for r in runs)}")
    _, info, done = match[0]
    level = "lite" if info.get("lite") else "deep" if info.get("deep") else "standard"
    print(f"\nResuming {stamp}: {info['windows']} days, {level}{', ' + ', '.join(info['areas']) if info.get('areas') else ''}, "
          f"{done} of {info.get('total', '?')} checks done." + (f" Others: {', '.join(r[0] for r in runs[1:])}" if len(runs) > 1 else ""),
          flush=True)
    return stamp


def prepare_rerun(ids: list[str], deep: bool = False, lite: bool = False, areas: list[str] | None = None) -> str:
    """A new stopped export made from the latest finished one: every check is kept except the ones to
    run again (the named ones or the areas named, else those that failed or timed out, plus checks it
    never had), so --resume runs just those, with that export's window and cut-off. The checks a lite or
    standard export left out run too when the level asked for (deep, the default) takes them in."""
    import datetime as dt
    import json
    import shutil
    from app.core import datasource, registry
    sys.path.insert(0, str(ROOT / "tools"))
    import export_results as ex  # noqa: E402 - tools/ is not a package
    base = datasource.data_dir() / "results"
    done = sorted((d for d in base.glob("*") if d.is_dir() and not d.name.endswith(".tmp") and (d / "manifest.json").exists()),
                  reverse=True)
    if not done:
        raise Stop("No finished export to rerun checks from. Run python start.py --refresh first.")
    src = done[0]
    manifest = json.loads((src / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("masked"):
        # Its tokens are salted per export, so new results would carry other tokens for the same names.
        raise Stop(f"{src.name} is masked, so checks cannot be added to it. Run python start.py --refresh --mask ... for a new export.")
    findings = manifest.get("findings") or {}
    known = {s.query_id for s in registry.load_registry()}
    unknown = sorted(set(ids) - known)
    if unknown:
        raise Stop(f"No check called {', '.join(unknown)}.")
    try:
        areas = ex.parse_areas(areas)
    except ex.ExportConfigError as exc:
        raise Stop(str(exc)) from None
    # An area export never had the other areas, on purpose: they stay out unless named.
    had = list(dict.fromkeys((manifest.get("areas") or []) + areas)) if manifest.get("areas") else []
    doms = {ex.AREAS[a] for a in had}
    spec = {s.query_id: s for s in registry.load_registry()}
    light = ex.lite_ids()
    takes = (lambda q: q in light) if lite else (lambda q: True) if deep else (lambda q: q in light or spec[q].tier != "deep")
    if ids or areas:
        again = set(ids) | {q for q in known if areas and spec[q].domain in {ex.AREAS[a] for a in areas} and takes(q)}
    else:
        again = {q for q, e in findings.items() if e.get("status") == "failed"} | {q for q in known - set(findings) if not doms or spec[q].domain in doms}
    # what a lite or standard export left out, when this level takes it in
    again |= {q for q, e in findings.items() if e.get("cause") in ("lite_check", "deep_check") and takes(q)
              and (not areas or spec[q].domain in {ex.AREAS[x] for x in areas})}
    if not again:
        raise Stop(f"Nothing to rerun: no check failed or timed out in {src.name}. Name checks to rerun: --rerun ID ...")
    stamp = datasource.results_stamp(dt.datetime.now(dt.timezone.utc))
    work = base / f"{stamp}.tmp"
    shutil.rmtree(work, ignore_errors=True)  # one prepared this same second and never run
    shutil.copytree(src, work)
    for name in ("manifest.json", "report.md"):
        (work / name).unlink(missing_ok=True)
    if manifest.get("visibility"):
        (work / ex.VISIBILITY_FILE).write_text(json.dumps(manifest["visibility"], default=str), encoding="utf-8")
    for q in again:
        (work / "findings" / f"{q}.parquet").unlink(missing_ok=True)
    days = int(manifest.get("days") or 30)
    labels = manifest.get("window_coverage") or {}
    ex.write_run_info(work, now=dt.datetime.fromisoformat(str(manifest["as_of"]).replace("Z", "+00:00")), windows=days,
                      deep=bool(manifest.get("deep")) or deep, all_windows=days > 7 and "7" in labels, total=len(known),
                      lite=lite, areas=had)
    with open(work / ex.PROGRESS_FILE, "w", encoding="utf-8") as fh:
        for q, e in findings.items():
            if q not in again:
                fh.write(json.dumps({"qid": q, "entry": e}, default=str) + "\n")
    print(f"\nRerunning {len(again)} check{'s' if len(again) != 1 else ''} of {src.name} "
          f"({', '.join(sorted(again)[:8])}{' ...' if len(again) > 8 else ''}); the other results are kept.", flush=True)
    return stamp


def export(args: argparse.Namespace) -> int:
    if db_in_use():
        raise Stop("The app is still open on the loaded data. Stop it first (Ctrl+C in its terminal), "
                   "or use Refresh in the app's top bar.")
    env = ask_env()
    while True:
        key_passphrase(env)
        if not env.get("SNOWFLAKE_PRIVATE_KEY_FILE") and not env.get("SNOWFLAKE_PASSWORD"):
            many = args.workers and args.workers > 1
            print("\nBrowser sign-in: a browser tab opens to sign in. "
                  + (f"The export then opens {args.workers + 1} more, one after another: setup and each of the {args.workers} sessions."
                     if many else "The checks then run one at a time."), flush=True)
        problem = check_sign_in(env)
        if not problem:
            break
        print(f"\nSign-in failed: {problem}", file=sys.stderr)
        # Fixing the one wrong line in .env is the usual answer: typing every detail again is opt-in.
        if input("Type all the sign-in details again? [y/N]: ").strip().lower() not in ("y", "yes"):
            raise Stop(f"Fix that line in {DOTENV} and run again. python tools/first_run.py reads the same file and never asks.")
        env = ask_env(force=True)
    cmd = [sys.executable, "tools/first_run.py", "--windows", str(args.windows)]
    if args.rerun is not None:
        cmd += ["--resume", prepare_rerun(args.rerun, args.deep, args.lite, args.area)]  # its window and cut-off come from that export
    elif args.resume is not None:
        cmd += ["--resume", pick_resume(args.resume)]
    if args.workers:
        cmd += ["--workers", str(args.workers)]
    cmd.append("--deep" if args.deep else "--standard")
    if args.lite:
        cmd.append("--lite")
    for a in args.area or []:
        cmd += ["--area", a]
    if args.mask is not None:
        cmd += ["--mask", args.mask]
    if args.timeout_minutes:
        cmd += ["--timeout-minutes", str(args.timeout_minutes)]
    if args.access_history:
        cmd += ["--access-history", args.access_history]
    rc = subprocess.run(cmd, cwd=ROOT, env={**os.environ, "AUDIT_FROM_START": "1"}).returncode
    if not rc:
        remove_old_results()
    if rc:
        old = " The data loaded before is still there: python start.py opens it." if has_data() else ""
        print(f"\nThe export did not finish; the lines above say why. The sign-in details are in {DOTENV}. "
              f"Fix it and run python start.py --refresh.{old}", file=sys.stderr)
    return rc


def run_inside(args: argparse.Namespace) -> int:
    sys.path.insert(0, str(ROOT))
    if args.refresh or args.lite or args.area or args.resume is not None or args.rerun is not None or not has_data():
        rc = export(args)
        if rc:
            return rc
    else:
        key_passphrase(read_env())  # so Refresh in the app can sign in with an encrypted key
    port = args.port or int(os.environ.get("AUDIT_API_PORT") or 0) or free_port(8010)
    print(f"\nThe app is at http://127.0.0.1:{port}/  (Ctrl+C stops it)", flush=True)
    if not args.no_browser:
        threading.Thread(target=open_when_up, args=(port,), daemon=True).start()
    return subprocess.run([sys.executable, "-m", "app.api"], cwd=ROOT,
                          env={**os.environ, "AUDIT_API_PORT": str(port)}).returncode


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    rc = run(argv)
    # A window opened by double-click closes on exit, so an error would flash past unread.
    if rc not in (0, 130) and os.name == "nt" and INNER not in argv and sys.stdin.isatty():
        try:
            input("\nPress Enter to close.")
        except (KeyboardInterrupt, EOFError):
            pass
    return rc


def run(argv: list[str]) -> int:
    args = parse_args(argv)
    try:
        if args._in_venv:
            return run_inside(args)
        if sys.version_info < (3, 11):
            raise Stop(f"Python 3.11 or newer is needed; this is {sys.version.split()[0]}. "
                       "Windows: py -3.12 start.py; macOS and Linux: python3.12 start.py")
        setup_venv()
        return subprocess.run([str(VENV_PY), str(Path(__file__).resolve()), INNER, *argv], cwd=ROOT).returncode
    except Stop as exc:
        print(f"\n{exc}", file=sys.stderr)
        return 2
    except (KeyboardInterrupt, EOFError):
        print("\nStopped.", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
