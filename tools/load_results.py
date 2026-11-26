#!/usr/bin/env python3
"""Load a tools/export_results.py folder (or a .zip of one) into a DuckDB file the app can run
against: findings.f_<query_id> per query, dims.* per name (empty stand-ins for one never exported),
direct_export_meta/direct_export_findings_meta, and <db>.run_results.json.

Every timestamp column is normalised to naive UTC on the way in, whether the source is parquet or
CSV and whichever tool wrote it, so a day bucket never shifts with the reading machine's clock.
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import os
import re
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path

import duckdb
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.core import datasource  # noqa: E402
from app.core import identity as app_identity  # noqa: E402
from app.core import reasons as app_reasons  # noqa: E402
from tools.common import apply_masking, is_windowed as _is_windowed  # noqa: E402

_QUERY_ID_RE = re.compile(r"[a-z][a-z0-9_]*")
_VALID_WINDOW_DAYS = {0, 7, 30, 90}
_WINDOWED_DAYS = {7, 30, 90}  # window_aliases labels: a point-in-time check's window_days is always 0


# The columns app/core/data.py's read_dim_* functions select; db_state() needs dim_account to exist.
DIM_STUB_COLUMNS: dict[str, list[tuple[str, str]]] = {
    "dim_account": [
        ("account_id", "VARCHAR"), ("name", "VARCHAR"), ("url", "VARCHAR"),
        ("env", "VARCHAR"), ("env_source", "VARCHAR"), ("env_reason", "VARCHAR"),
    ],
    "dim_task": [
        ("account_id", "VARCHAR"), ("task_full_name", "VARCHAR"), ("task_id", "VARCHAR"), ("task_name", "VARCHAR"),
        ("database_name", "VARCHAR"), ("schema_name", "VARCHAR"), ("owner_role", "VARCHAR"),
    ],
    "dim_warehouse": [
        ("account_id", "VARCHAR"), ("warehouse_id", "VARCHAR"), ("warehouse_name", "VARCHAR"),
    ],
    "dim_user": [("account_id", "VARCHAR"), ("user_name", "VARCHAR"), ("user_id", "VARCHAR")],
    "dim_database": [("account_id", "VARCHAR"), ("database_name", "VARCHAR"), ("database_id", "VARCHAR")],
}
DIM_TABLE_NAMES = tuple(DIM_STUB_COLUMNS)


class LoadConfigError(RuntimeError):
    """A preflight problem, reported before any file is written."""


def _sql_path(path: Path) -> str:
    """A path as the body of a single-quoted SQL literal."""
    return path.as_posix().replace("'", "''")


def db_path_allowed(path: Path) -> bool:
    """Outside the repo, or a .duckdb file anywhere under data/ (git-ignored)."""
    resolved = path.resolve()
    if resolved != ROOT and ROOT not in resolved.parents:
        return True
    return (ROOT / "data").resolve() in resolved.parents and resolved.suffix == ".duckdb"


def _utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ------------------------------------------------------------------------------------------
# Reading a results file: parquet or CSV, either way normalised to naive UTC timestamps.
# ------------------------------------------------------------------------------------------


def normalise_timestamps(table: pa.Table) -> pa.Table:
    """Every top-level timestamp column becomes tz-naive timestamp[us] holding the UTC instant,
    so a day bucket never shifts with the reading machine's local time zone."""
    arrays, fields = [], []
    for field in table.schema:
        col = table.column(field.name)
        if pa.types.is_timestamp(field.type):
            if field.type.tz is not None:
                col = pc.cast(col, pa.timestamp("us", tz="UTC"))
            col = col.cast(pa.timestamp("us"))
            fields.append(pa.field(field.name, pa.timestamp("us")))
        else:
            fields.append(field)
        arrays.append(col)
    return pa.Table.from_arrays(arrays, schema=pa.schema(fields))


def _add_account_env(table: pa.Table) -> pa.Table:
    """env/env_source/env_reason by account name alone (app.core.envmap.classify_env, word lists from
    config/settings.yml's env_patterns)."""
    from app.core.envmap import classify_env, load_env_patterns

    patterns = load_env_patterns()
    names = table.column("name").to_pylist() if "name" in table.column_names else [None] * table.num_rows
    envs, sources, reasons = [], [], []
    for name in names:
        env = classify_env(name, patterns) if name else "unknown"
        if env == "unknown":
            envs.append("unknown")
            sources.append("none")
            reasons.append("no account name matched a known env pattern (env_patterns in config/settings.yml)")
        else:
            envs.append(env)
            sources.append("name")
            reasons.append(f'account name "{name}" matched the {env} word list')
    table = table.append_column("env", pa.array(envs, type=pa.string()))
    table = table.append_column("env_source", pa.array(sources, type=pa.string()))
    return table.append_column("env_reason", pa.array(reasons, type=pa.string()))


def _read_csv_table(path: Path) -> pa.Table:
    """DuckDB's own CSV sniffing, with ids forced to VARCHAR so they still join to the dims."""
    with path.open("r", encoding="utf-8-sig", newline="") as f:
        header = next(csv.reader(f), [])
    types: dict[str, str] = {}
    if "window_days" in header:
        types["window_days"] = "INTEGER"
    for col in header:
        if col == "id" or col.endswith("_id"):
            types[col] = "VARCHAR"
    types_sql = ", ".join(f"'{k}': '{v}'" for k, v in types.items())
    con = duckdb.connect()
    try:
        con.execute("SET TimeZone = 'UTC'")  # a naive/`Z` mix must not sniff as connection-local
        sql = (
            f"SELECT * FROM read_csv('{_sql_path(path)}', header=true, auto_detect=true, "
            f"sample_size=-1, nullstr='', types={{{types_sql}}})"
        )
        return con.execute(sql).to_arrow_table()
    finally:
        con.close()


def _create_from_parquet(con: duckdb.DuckDBPyConnection, target: str, path: Path) -> None:
    """CREATE `target` with DuckDB reading the file itself, so a multi-million-row table never sits
    in Python memory; timestamps become naive UTC as in normalise_timestamps (the load runs in UTC)."""
    casts = [f'CAST("{f.name}" AS TIMESTAMP) AS "{f.name}"' for f in pq.read_schema(path) if pa.types.is_timestamp(f.type)]
    replace = f" REPLACE ({', '.join(casts)})" if casts else ""
    con.execute(f"CREATE OR REPLACE TABLE {target} AS SELECT *{replace} FROM read_parquet('{_sql_path(path)}')")


def _read_table(path: Path) -> pa.Table:
    return _read_csv_table(path) if path.suffix == ".csv" else pq.read_table(path)


def _find_data_file(dirpath: Path, stem: str) -> Path | None:
    """<dirpath>/<stem>.parquet, else <dirpath>/<stem>.csv; parquet wins when both exist."""
    for ext in ("parquet", "csv"):
        candidate = dirpath / f"{stem}.{ext}"
        if candidate.exists():
            return candidate
    return None


def _validate_check_table(table: pa.Table) -> str | None:
    """None when table looks like a real check result, else the reason it was rejected."""
    if "window_days" not in table.column_names:
        return "missing column window_days"
    values = {v for v in table.column("window_days").to_pylist() if v is not None}
    if not values <= _VALID_WINDOW_DAYS:
        return "window_days must be 0, 7, 30 or 90"
    return None


# ------------------------------------------------------------------------------------------
# A results folder made elsewhere: a plain folder, or a .zip of one (results made elsewhere is
# import mode -- no manifest.json required; a check/name file is loaded on its own merits).
# ------------------------------------------------------------------------------------------


def _is_zip(path: Path) -> bool:
    return path.suffix.lower() == ".zip"


def safe_unzip(zip_path: Path, dest: Path) -> None:
    """Extract zip_path into dest; refuses any entry that could write outside dest."""
    try:
        zf = zipfile.ZipFile(zip_path)
    except (zipfile.BadZipFile, OSError) as exc:
        raise LoadConfigError(f"{zip_path.name} is not a readable zip file") from exc
    with zf:
        for member in zf.namelist():
            norm = member.replace("\\", "/")
            if norm.startswith("/") or ":" in norm or ".." in norm.split("/"):
                raise LoadConfigError(f"unsafe path in {zip_path.name}: {member}")
        zf.extractall(dest)


def _tag_key_filter(settings: dict) -> list[str] | None:
    """export_tag_keys plus the tags the app always reads (cost center, required, the canonical keys
    and their spellings), so the setting never empties those pages. None keeps every tag."""
    from app.core import config as app_config
    keys = settings.get("export_tag_keys")
    if not keys:
        return keys
    canonical = (app_config.load_tag_aliases().get("canonical") or {})
    extra = [*settings.get("cost_center_tag_keys", []), *settings.get("required_tag_keys", []),
             *canonical, *(a for spellings in canonical.values() for a in spellings)]
    return list(dict.fromkeys([*keys, *extra]))


def _newest_results() -> Path:
    """The newest results/<stamp> folder with a manifest; results/ itself when there is none."""
    for folder in datasource.results_folders():
        if (_content_root(folder) / "manifest.json").exists():
            return folder
    return datasource.results_dir()


def _content_root(root: Path) -> Path:
    """Descend into a single wrapping folder, e.g. a zip whose entries all sit under one top
    folder -- ignoring dot-entries and __MACOSX (a macOS Finder zip's own resource-fork junk)."""
    if (root / "manifest.json").exists() or any((root / name).is_dir() for name in ("findings", "dims")):
        return root
    entries = [p for p in root.iterdir() if not p.name.startswith(".") and p.name != "__MACOSX"]
    if len(entries) == 1 and entries[0].is_dir():
        return _content_root(entries[0])
    return root


def _checks_dir(root: Path) -> Path:
    return root / "findings"


def _dims_dir(root: Path) -> Path:
    return root / "dims"


def _newest_mtime_iso(*dirs: Path) -> str | None:
    latest: float | None = None
    for d in dirs:
        if not d.is_dir():
            continue
        for p in d.iterdir():
            if p.is_file():
                latest = p.stat().st_mtime if latest is None else max(latest, p.stat().st_mtime)
    return dt.datetime.fromtimestamp(latest, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if latest else None


def _zip_data_as_of(zip_path: Path) -> str | None:
    """The newest ZipInfo.date_time among findings/dims entries, read before
    extraction -- extractall does not restore an entry's own mtime, so every extracted file
    otherwise reads as "now" and a manifest-less zip would be dated the day it was loaded, not
    the day it was made."""
    try:
        zf = zipfile.ZipFile(zip_path)
    except (zipfile.BadZipFile, OSError):
        return None
    latest: tuple | None = None
    with zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            parts = info.filename.replace("\\", "/").split("/")
            if any(p.startswith(".") or p == "__MACOSX" for p in parts):
                continue
            if not any(seg in ("findings", "dims") for seg in parts[:-1]):
                continue
            if latest is None or info.date_time > latest:
                latest = info.date_time
    if latest is None:
        return None
    # Zip times are the zipping machine's local time with no zone: read them as this machine's local time.
    return dt.datetime(*latest).astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _write_run_results(
    path: Path, query_ids: list[str], failed: dict[str, str | None], as_of: str | None,
    truncated: set[str] | None = None, max_rows: int | None = None,
    extras: dict[str, dict] | None = None, caps: dict[str, int] | None = None,
) -> None:
    """The run-results sidecar app/core/data.run_results() reads: ok per loaded id (with a
    truncation note when the export capped it), failed (with its message) per failed id. `extras` adds
    per id: `reason` (why a failed check could not run), `sources` (what it could not read),
    `all_rows_not_assessed` (an ok check whose every row reads NOT_ASSESSED). `caps` is each check's own
    row cap, where it differs from max_rows."""
    truncated = truncated or set()
    extras = extras or {}
    caps = caps or {}
    results = [
        {
            "query_id": qid, "status": "ok",
            "message": (f"kept the first {caps.get(qid) or max_rows} rows per window"
                        if qid in truncated and (caps.get(qid) or max_rows) else None),
            **extras.get(qid, {}),
        }
        for qid in query_ids
    ] + [{"query_id": qid, "status": "failed", "message": message, **extras.get(qid, {})}
         for qid, message in failed.items()]
    payload = {"generated_at": as_of or _utc_now_iso(), "results": results}
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def load_folder(src: Path, db_path: Path) -> dict:
    """Build db_path from src -- a results folder, or a .zip of one -- and return a summary for the CLI."""
    if not src.exists():
        raise LoadConfigError(f"{src} does not exist")

    unpacked: Path | None = None
    zip_as_of: str | None = None
    try:
        if src.is_file() and _is_zip(src):
            zip_as_of = _zip_data_as_of(src)
            unpacked = Path(tempfile.mkdtemp(prefix="audit_import_"))
            safe_unzip(src, unpacked)
            root = _content_root(unpacked)
        else:
            root = _content_root(src)
        return _load_root(root, db_path, zip_as_of=zip_as_of)
    finally:
        if unpacked is not None:
            shutil.rmtree(unpacked, ignore_errors=True)


def _infer_window_aliases(checks_dir: Path) -> dict[int, int]:
    """No manifest: the windows the check files hold decide the rest -- each missing longer window
    reuses the longest one present below it (a 7-day export fills 30 and 90), and the app marks
    those partial from the days the data actually spans."""
    present: set[int] = set()
    files = sorted(checks_dir.glob("*.parquet")) + sorted(checks_dir.glob("*.csv")) if checks_dir.is_dir() else []
    for path in files:
        if path.suffix == ".csv":
            table = _read_csv_table(path)
            col = table.column("window_days") if "window_days" in table.column_names else None
        else:
            col = pq.read_table(path, columns=["window_days"]).column("window_days")                 if "window_days" in pq.read_schema(path).names else None
        if col is not None:
            present |= {int(v) for v in pc.unique(col).to_pylist() if v in _WINDOWED_DAYS}
    aliases: dict[int, int] = {}
    for label in sorted(_WINDOWED_DAYS - present):
        below = [w for w in present if w < label]
        if below:
            aliases[label] = max(below)
    return aliases


def _sentinel_word(value):
    return {"__untagged__": "not_tagged", "__mixed__": "mixed"}.get(value, value)


def _add_account_tag_columns(con) -> None:
    """dims.dim_account gets one <key>, <key>_share, <key>_coverage and <key>_reason column set per canonical
    tag key in config/tag_aliases.yml, read from tags.tag_account (a real account tag, else inferred)."""
    from app.core import config as app_config
    from app.core import tag_keys

    canonical = (app_config.load_tag_aliases().get("canonical") or {})
    accounts = con.execute("SELECT account_id FROM dims.dim_account").fetchall()
    if not accounts:
        return
    have = {r[0] for r in con.execute("SELECT column_name FROM information_schema.columns "
                                      "WHERE table_schema = 'dims' AND table_name = 'dim_account'").fetchall()}
    for key, aliases in canonical.items():
        names = [tag_keys.normalize_tag_key(key)] + [tag_keys.normalize_tag_key(a) for a in (aliases or [])]
        values = {}
        for norm in dict.fromkeys(n for n in names if n):
            for account_id, value, share, coverage, reason in con.execute(
                    "SELECT account_id, tag_value, share, coverage, reason FROM tags.tag_account WHERE tag_key = ?", [norm]).fetchall():
                values.setdefault(account_id, (value, share, coverage, reason))
        cols = {key: "VARCHAR", f"{key}_share": "DOUBLE", f"{key}_coverage": "DOUBLE", f"{key}_reason": "VARCHAR"}
        for col, typ in cols.items():
            if col not in have:
                con.execute(f'ALTER TABLE dims.dim_account ADD COLUMN "{col}" {typ}')
        for (account_id,) in accounts:
            value, share, coverage, reason = values.get(account_id, ("__untagged__", None, None,
                                                                    "no billed credit or object of this account carries the tag"))
            con.execute(f'UPDATE dims.dim_account SET "{key}" = ?, "{key}_share" = ?, "{key}_coverage" = ?, "{key}_reason" = ? '
                        "WHERE account_id = ?", [_sentinel_word(value), share, coverage, reason, account_id])


def _load_tags(con, root: Path, manifest: dict, window_aliases: dict, mask: bool) -> str | None:
    """Load the export's tags_src/*.parquet and build the tags tables (tools/build_tags.py). None when the
    export has no tag sources (the app then says the tag tables were not built)."""
    src_dir = root / "tags_src"
    if not src_dir.is_dir():
        return None
    from app.core import config as app_config
    from tools import build_tags

    declared = (manifest.get("tag_sources") or {}).get("available")
    con.execute("CREATE SCHEMA IF NOT EXISTS tags_src")
    for name in build_tags.SOURCE_NAMES:
        path = src_dir / f"{name}.parquet"
        if not path.exists() or (declared is not None and name not in declared):
            continue
        if not mask:
            _create_from_parquet(con, f'tags_src."{name}"', path)
            continue
        # Masking rewrites values, so this path reads the file into Python.
        table = apply_masking(normalise_timestamps(pq.read_table(path)))
        if name == "tag_refs":  # a user-tag row names the user in object_name
            kinds = table.column("domain").to_pylist()
            names = [app_identity.format_identity(v) if k == "USER" and v is not None else v
                     for v, k in zip(table.column("object_name").to_pylist(), kinds)]
            table = table.set_column(table.column_names.index("object_name"), "object_name",
                                     pa.array(names, type=table.schema.field("object_name").type))
        con.register("_incoming", table)
        try:
            con.execute(f'CREATE OR REPLACE TABLE tags_src."{name}" AS SELECT * FROM _incoming')
        finally:
            con.unregister("_incoming")
    settings = app_config.load_settings()
    pricing = manifest.get("pricing") or {}
    result = build_tags.build(
        con, credit_price=pricing.get("credit_price_usd"), ai_credit_price=pricing.get("ai_credit_price_usd"),
        share_floor=settings["tag_share_floor"],
        coverage_floor=settings["tag_coverage_floor"], tag_key_filter=_tag_key_filter(settings),
        aliases=window_aliases)
    if "tag_account" in result["built"]:
        _add_account_tag_columns(con)
    con.execute("DROP SCHEMA IF EXISTS tags_src CASCADE")
    return "; ".join(result["notes"]) or None


def build_finding_counts(con, loaded: list[str]) -> None:
    """summary.finding_counts: rows per check, window and raw status, so the unfiltered findings list
    reads one table instead of a count per check. summary.finding_tables holds each table's row total."""
    con.execute("CREATE SCHEMA IF NOT EXISTS summary")
    con.execute("CREATE OR REPLACE TABLE summary.finding_counts "
                "(query_id VARCHAR, window_days INTEGER, status VARCHAR, n BIGINT)")
    con.execute("CREATE OR REPLACE TABLE summary.finding_tables (query_id VARCHAR, n_rows BIGINT)")
    cols: dict[str, set[str]] = {}
    for table_name, column_name in con.execute(
            "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'findings'"
    ).fetchall():
        cols.setdefault(table_name, set()).add(column_name)
    # A table with no window_days is left out; the app counts that one live.
    qids = [q for q in loaded if "window_days" in cols.get(f"f_{q}", ())]
    if qids:
        con.execute("INSERT INTO summary.finding_counts " + " UNION ALL ".join(
            f"SELECT '{q}', CAST(window_days AS INTEGER), "
            + ('CAST("status" AS VARCHAR)' if "status" in cols[f"f_{q}"] else "CAST(NULL AS VARCHAR)")
            + f', count(*) FROM findings."f_{q}" GROUP BY ALL' for q in qids))
        con.execute("INSERT INTO summary.finding_tables " + " UNION ALL ".join(
            f"SELECT '{q}', count(*) FROM findings.\"f_{q}\"" for q in qids))
    # The summary must add up to the raw rows, table by table.
    bad = con.execute(
        "SELECT t.query_id, t.n_rows, COALESCE(sum(c.n), 0) FROM summary.finding_tables t "
        "LEFT JOIN summary.finding_counts c USING (query_id) GROUP BY ALL "
        "HAVING t.n_rows <> COALESCE(sum(c.n), 0)").fetchall()
    if bad:
        raise RuntimeError(f"summary.finding_counts does not match the raw rows: {bad[:5]}")


def _load_root(root: Path, db_path: Path, *, zip_as_of: str | None = None) -> dict:
    manifest_path = root / "manifest.json"
    has_manifest = manifest_path.exists()
    manifest: dict = {}
    findings_meta: dict[str, dict] = {}
    if has_manifest:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        findings_meta = dict(manifest.get("findings", {}) or {})

    checks_dir = _checks_dir(root)
    dims_dir = _dims_dir(root)
    max_rows = manifest.get("max_rows")
    # A check with its own :row_cap records the cap it was cut at; older manifests have only the global one.
    caps = {qid: e.get("max_rows") or max_rows for qid, e in findings_meta.items() if isinstance(e, dict)}
    # A dim listed here is the current run's own; one left off (a stale file from an earlier,
    # partly-failed export into the same folder) must not be picked up. None (no manifest) means
    # "load whatever is present".
    dims_declared = (manifest.get("dims") or {}).get("available")
    dims_declared = set(dims_declared) if isinstance(dims_declared, list) else None
    mask = app_identity.masking_enabled()
    # {alias label: source label} -- absent on a manifest from before window_aliases existed.
    # A hand-edited or corrupt manifest is skipped entry by entry rather than crashing the load.
    window_aliases: dict[int, int] = {}
    for alias_label, source_label in (manifest.get("window_aliases") or {}).items():
        try:
            alias_label, source_label = int(alias_label), int(source_label)
        except (TypeError, ValueError):
            continue
        if {alias_label, source_label} <= _WINDOWED_DAYS and alias_label > source_label:
            window_aliases[alias_label] = source_label

    if not has_manifest:
        # Results made elsewhere: every recognised file is loaded as "ok"; truncation is unknown.
        if checks_dir.is_dir():
            for path in sorted(checks_dir.glob("*.parquet")) + sorted(checks_dir.glob("*.csv")):
                qid = path.stem
                if qid not in findings_meta and _QUERY_ID_RE.fullmatch(qid):
                    findings_meta[qid] = {"status": "ok"}
        if not findings_meta:
            raise LoadConfigError(f"no recognised check result files found in {root}")
        window_aliases = _infer_window_aliases(checks_dir)

    db_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = db_path.with_name(db_path.name + ".tmp")
    tmp_wal = tmp_path.with_name(tmp_path.name + ".wal")
    for stray in (tmp_path, tmp_wal):
        if stray.exists():
            stray.unlink()

    loaded: list[str] = []
    not_built: list[str] = []
    missing_file: list[str] = []
    failed_load: list[str] = []
    failed_in_export: dict[str, str | None] = {}
    run_extras: dict[str, dict] = {}
    truncated: set[str] = set()
    truncated_windows_by_qid: dict[str, list[int]] = {}
    # checks the export read from INFORMATION_SCHEMA instead: {qid: {"reads", "note"}}
    sources_by_qid: dict[str, dict] = {}

    try:
        # Attached under a fixed name: a file called tags.duckdb (or dims, findings) would make a catalog that
        # collides with the schema of that name.
        con = duckdb.connect()
        con.execute("ATTACH '" + str(tmp_path).replace("'", "''") + "' AS audit_db")
        con.execute("USE audit_db")
        # Spill next to the file, as a file connection does, not into the working folder.
        con.execute("SET temp_directory = '" + (str(tmp_path) + ".tmp").replace("'", "''") + "'")
        try:
            con.execute("SET TimeZone = 'UTC'")
            # DuckDB's default cap is 80% of RAM, however little is free; below the settings cap,
            # finished tables go to disk instead, so a busy laptop doesn't run out mid-load.
            from app.core import config as app_config
            load_cfg = app_config.load_settings()["load"]
            con.execute(f"SET memory_limit = '{load_cfg['memory_limit']}'")
            con.execute(f"SET threads = {int(load_cfg['threads'])}")
            con.execute("CREATE SCHEMA IF NOT EXISTS findings")
            con.execute("CREATE SCHEMA IF NOT EXISTS dims")

            for qid in sorted(findings_meta):
                entry = findings_meta[qid]
                if entry.get("status") not in ("ok", "empty"):
                    not_built.append(qid)
                    if entry.get("status") in ("failed", "not_assessed"):
                        failed_in_export[qid] = entry.get("error")
                        run_extras[qid] = {
                            "reason": entry.get("cause") or app_reasons.classify_error(
                                entry.get("error"), entry.get("error_code")),
                            "sources": list(entry.get("unreadable") or []),
                        }
                    continue
                if not _QUERY_ID_RE.fullmatch(qid):
                    missing_file.append(qid)  # not a real registry id -- refuse rather than splice it
                    continue
                data_path = _find_data_file(checks_dir, qid)
                if data_path is None:
                    missing_file.append(qid)
                    # it ran but its file is gone: a failed load, not "newer than the export"
                    failed_in_export[qid] = "the result file is missing from the export"
                    continue
                try:
                    table = normalise_timestamps(_read_table(data_path))
                    if mask:
                        table = apply_masking(table)
                except Exception as exc:  # noqa: BLE001 -- a bad file must not stop the rest of the load
                    failed_load.append(qid)
                    failed_in_export[qid] = f"could not read {data_path.name}: {exc}"
                    print(f"warning: could not read {data_path} ({exc}) -- skipped", file=sys.stderr)
                    continue
                problem = _validate_check_table(table)
                if problem:
                    failed_in_export[qid] = problem
                    not_built.append(qid)
                    continue
                con.register("_incoming", table)
                try:
                    con.execute(f'CREATE OR REPLACE TABLE findings."f_{qid}" AS SELECT * FROM _incoming')
                finally:
                    con.unregister("_incoming")
                if window_aliases and _is_windowed(qid):
                    # The export wrote only the source label's rows; an alias label reuses them
                    # under its own window_days here.
                    for alias_label, source_label in window_aliases.items():
                        con.execute(
                            f'INSERT INTO findings."f_{qid}" SELECT * REPLACE '
                            f'({alias_label} AS window_days) FROM findings."f_{qid}" '
                            f'WHERE window_days = {source_label}'
                        )
                loaded.append(qid)
                if entry.get("not_assessed_rows") and entry.get("not_assessed_rows") == entry.get("exported_rows"):
                    run_extras[qid] = {"all_rows_not_assessed": True}
                if entry.get("truncated"):
                    truncated.add(qid)
                truncated_windows_by_qid[qid] = entry.get("truncated_windows") or []
                if entry.get("source"):
                    sources_by_qid[qid] = {"source": entry["source"], "reads": entry.get("source_reads"),
                                           "note": entry.get("source_note")}

            build_finding_counts(con, loaded)

            dims_available: list[str] = []
            for name in DIM_TABLE_NAMES:
                data_path = None
                if dims_declared is None or name in dims_declared:
                    data_path = _find_data_file(dims_dir, name) if dims_dir.is_dir() else None
                if data_path is not None:
                    try:
                        table = normalise_timestamps(_read_table(data_path))
                        if name == "dim_account" and "env" not in table.column_names:
                            table = _add_account_env(table)
                        con.register("_incoming", table)
                        try:
                            con.execute(f'CREATE OR REPLACE TABLE dims."{name}" AS SELECT * FROM _incoming')
                        finally:
                            con.unregister("_incoming")
                        dims_available.append(name)
                        continue
                    except Exception as exc:  # noqa: BLE001 -- a bad dims file must not crash the load
                        print(
                            f"warning: could not read {data_path} ({exc}) -- using an empty "
                            f"stand-in for {name}", file=sys.stderr,
                        )
                cols_sql = ", ".join(f'"{c}" {t}' for c, t in DIM_STUB_COLUMNS[name])
                con.execute(f'CREATE OR REPLACE TABLE dims."{name}" ({cols_sql})')
                account = manifest.get("account") or {}
                if name == "dim_account" and account.get("id"):
                    # No account dim exported: the manifest still names the one account the export ran on.
                    stub = _add_account_env(pa.table({"account_id": [str(account["id"])],
                                                      "name": [account.get("name") or str(account["id"])],
                                                      "url": pa.array([None], pa.string())}))
                    con.register("_incoming", stub)
                    try:
                        con.execute('DROP TABLE dims."dim_account"')
                        con.execute('CREATE TABLE dims."dim_account" AS SELECT * FROM _incoming')
                    finally:
                        con.unregister("_incoming")
            dims_missing = [n for n in DIM_TABLE_NAMES if n not in dims_available]
            tags_note = _load_tags(con, root, manifest, window_aliases, mask)

            as_of = manifest.get("as_of") or zip_as_of or _newest_mtime_iso(checks_dir, dims_dir)

            con.execute(
                "CREATE OR REPLACE TABLE direct_export_meta ("
                "as_of VARCHAR, git_commit VARCHAR, tool_version VARCHAR, max_rows BIGINT, "
                "windows VARCHAR, window_coverage VARCHAR, window_aliases VARCHAR, "
                "as_of_date VARCHAR, includes_today BOOLEAN, account VARCHAR, pricing VARCHAR, "
                "last_complete_day VARCHAR, lag_hours BIGINT, visibility VARCHAR, edition VARCHAR, masked VARCHAR, tag_sources_cut VARCHAR)"
            )

            def as_json(value):
                return json.dumps(value) if value is not None else None  # absent on an older manifest -> NULL

            con.execute(
                "INSERT INTO direct_export_meta VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    as_of, manifest.get("git_commit"), manifest.get("tool_version"), max_rows,
                    as_json(manifest.get("windows")), as_json(manifest.get("window_coverage")),
                    as_json(manifest.get("window_aliases")),
                    manifest.get("as_of_date"), bool(manifest.get("includes_today")),
                    as_json(manifest.get("account")), as_json(manifest.get("pricing")),
                    manifest.get("last_complete_day"), manifest.get("lag_hours"),
                    as_json(manifest.get("visibility")), as_json(manifest.get("edition")),
                    as_json(manifest.get("masked") or []),
                    as_json((manifest.get("tag_sources") or {}).get("truncated") or []),
                ],
            )

            con.execute(
                "CREATE OR REPLACE TABLE direct_export_findings_meta "
                "(query_id VARCHAR, truncated BOOLEAN, max_rows BIGINT, truncated_windows VARCHAR, source VARCHAR)"
            )
            if loaded:
                con.executemany(
                    "INSERT INTO direct_export_findings_meta VALUES (?, ?, ?, ?, ?)",
                    [
                        [qid, qid in truncated, caps.get(qid) or max_rows, json.dumps(truncated_windows_by_qid.get(qid, [])),
                         json.dumps(sources_by_qid[qid]) if qid in sources_by_qid else None]
                        for qid in loaded
                    ],
                )
        finally:
            con.close()
        if tmp_wal.exists():  # DuckDB checkpoints on a clean close; a survivor would be replayed
            tmp_wal.unlink()
        os.replace(tmp_path, db_path)
    except Exception:
        for stray in (tmp_path, tmp_wal):
            if stray.exists():
                stray.unlink()
        raise
    db_wal = db_path.with_name(db_path.name + ".wal")  # a leftover from before this db existed
    if db_wal.exists():
        db_wal.unlink()

    run_results_path = datasource.sidecar(db_path, "run_results")
    _write_run_results(run_results_path, loaded, failed_in_export, as_of, truncated, max_rows, run_extras, caps)

    return {
        "db_path": db_path,
        "run_results_path": run_results_path,
        "loaded": loaded,
        "not_built": not_built,
        "missing_file": missing_file,
        "failed_load": failed_load,
        "failed_in_export": failed_in_export,
        "reasons": {q: e["reason"] for q, e in run_extras.items() if q in failed_in_export},
        "dims_available": dims_available,
        "dims_missing": dims_missing,
        "dims_note": (manifest.get("dims") or {}).get("note"),
        "tags_note": tags_note,
        "as_of": as_of,
        "truncated": sorted(truncated),
        "max_rows": max_rows,
        "caps": {qid: caps.get(qid) or max_rows for qid in sorted(truncated)},
    }


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        prog="load_results.py",
        description=(
            "Load a tools/export_results.py results folder, or a .zip of one made "
            "elsewhere, into a DuckDB file the app can boot against."
        ),
    )
    ap.add_argument(
        "src", metavar="SRC", nargs="?", default=None,
        help="the results folder or .zip (default: the newest export in the data folder's results/ -- "
             "see app/core/datasource.py)",
    )
    ap.add_argument(
        "--db", metavar="PATH",
        help="DuckDB file to create (replaced if it exists); must be outside the repo, or under "
             "the git-ignored data/ folder (default: the data folder's audit.duckdb)",
    )
    return ap


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    src = Path(args.src).resolve() if args.src else _newest_results()
    db_path = Path(args.db).resolve() if args.db else datasource.db_path()

    if not db_path_allowed(db_path):
        print(
            f"error: {db_path} is inside the repository (outside the git-ignored data/ folder). "
            "Choose a path outside the repo, or under data/.",
            file=sys.stderr,
        )
        return 2

    try:
        result = load_folder(src, db_path)
    except LoadConfigError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    except PermissionError:
        # Windows: the running app holds the db open, so it cannot be replaced.
        print(f"error: {db_path} is open in the running app; stop the app, or pass --db <new file>", file=sys.stderr)
        return 2

    # Loaded into the data folder: point the app at it, so a stale Refresh pointer never shadows
    # this load and a plain `python -m app.api` opens what was just written.
    data_dir = datasource.data_dir().resolve()
    resolved_db = db_path.resolve()
    if resolved_db == data_dir or data_dir in resolved_db.parents:
        datasource.set_current_db(resolved_db)

    print(f"loaded {len(result['loaded'])} finding(s) into {result['db_path']}")
    if result["not_built"]:
        failed_ids = sorted(result["failed_in_export"])
        not_run_ids = [q for q in result["not_built"] if q not in result["failed_in_export"]]
        # Grouped by why: a deep check left out of a standard export or a view the role can't read is
        # not a failure, and the app says so.
        by_reason: dict[str, list[str]] = {}
        for q in failed_ids:
            by_reason.setdefault(result["reasons"].get(q) or "failed", []).append(q)
        for reason, ids in sorted(by_reason.items(), key=lambda kv: -len(kv[1])):
            if reason == "lite_check":  # left out on purpose: the count says enough
                print(f"{len(ids)} not in a lite export, left out on purpose")
                continue
            print(f"{len(ids)} not loaded ({reason}): " + ", ".join(ids))
        if not_run_ids:
            print(
                f"{len(not_run_ids)} not run this export (app shows these as not built): "
                + ", ".join(not_run_ids)
            )
    if result["missing_file"]:
        print(
            f"{len(result['missing_file'])} recorded as exported but their result file is "
            "missing, skipped: " + ", ".join(result["missing_file"])
        )
    if result["failed_load"]:
        print(
            f"{len(result['failed_load'])} had a result file but failed to load, skipped (see "
            "the warning(s) above): " + ", ".join(result["failed_load"])
        )
    if result["truncated"]:
        print(f"{len(result['truncated'])} capped (rows kept per window): "
              + ", ".join(f"{qid} ({result['caps'].get(qid) or result['max_rows']})" for qid in result["truncated"]))
    if result["dims_available"]:
        print(f"dims loaded: {', '.join(result['dims_available'])}")
    if result["dims_missing"]:
        print(
            f"dims not available (empty stand-ins created so the app still boots; ids show "
            f"instead of names): {', '.join(result['dims_missing'])}"
        )
    print(f"run results written to {result['run_results_path']}")
    print()
    if db_path == datasource.db_path():
        print("Run the app against this data:  python -m app.api")
    else:
        print("Run the app against this data:")
        print(f'  set "AUDIT_DB={result["db_path"]}" && python -m app.api')
        print(f'  $env:AUDIT_DB="{result["db_path"]}"; python -m app.api')
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
