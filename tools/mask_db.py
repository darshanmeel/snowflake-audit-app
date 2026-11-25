"""A masked copy of a loaded database, for a demo, a screenshot or a review on real shapes.

    python tools/mask_db.py data/real/db_audit_real.duckdb data/masked/db_audit_masked.duckdb
    python tools/mask_db.py ... --also database,schema,object,warehouse,role,task   (or: all)

Always masked: users (a token per person), account names, every email address, the last names and the
company names found in the email addresses wherever they stand inside another name, and IP addresses.
The same name gets the same token everywhere. The source is opened read-only. Prints counts, never a value.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import secrets
import sys
from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.core import masking  # noqa: E402

EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
IP = re.compile(r"(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.]*\w)")
# A public mail domain names no company.
PUBLIC = {"gmail", "outlook", "hotmail", "yahoo", "icloud", "proton", "protonmail", "example", "snowflakecomputing", "snowflake"}
ALWAYS = ["user", "account"]


def tables_of(con) -> list[tuple[str, str]]:
    return con.execute("SELECT table_schema, table_name FROM information_schema.tables WHERE table_catalog = 'src' "
                       "AND table_type = 'BASE TABLE' ORDER BY 1, 2").fetchall()


def text_columns(table) -> list[str]:
    return [f.name for f in table.schema if str(f.type) in ("string", "large_string")]


class Extra:
    """Emails, last names, company names and IP addresses inside any text."""

    def __init__(self, salt: str, words: list[str], masker: masking.Masker):
        self.salt, self.masker, self.companies, self.lasts, self.names = salt, masker, {w.lower() for w in words}, set(), None

    def code(self, kind: str, value: str) -> str:
        return hashlib.sha256(f"{self.salt}|{kind}|{value.lower()}".encode()).hexdigest()[:6]

    def learn(self, value: str) -> None:
        for mail in EMAIL.findall(value):
            local, domain = mail.split("@", 1)
            label = domain.split(".")[-2].lower()
            if label not in PUBLIC and len(label) >= 4:
                self.companies.add(label)
            parts = [p for p in re.split(r"[._-]+", local) if p.isalpha()]
            if len(parts) >= 2 and len(parts[-1]) >= 4:
                self.lasts.add(parts[-1].lower())

    def freeze(self) -> None:
        # Longest first; a name counts at a word edge, and an underscore or a digit is an edge too.
        pats = [rf"(?P<c>{'|'.join(map(re.escape, sorted(self.companies, key=len, reverse=True)))})"] if self.companies else []
        if self.lasts:
            pats.append(rf"(?<![A-Za-z])(?P<l>{'|'.join(map(re.escape, sorted(self.lasts, key=len, reverse=True)))})(?![A-Za-z])")
        self.names = re.compile("|".join(pats), re.IGNORECASE) if pats else None

    def mask(self, value):
        if not isinstance(value, str) or not value:
            return value
        value = EMAIL.sub(lambda m: self.masker.token("user", m.group(0)), value)
        value = IP.sub(lambda m: f"ip_{self.code('ip', m.group(0))}", value)
        if self.names:
            value = self.names.sub(lambda m: "COMPANY" if m.lastgroup == "c" else f"N{self.code('last', m.group(0))}", value)
        return value


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Make a masked copy of a loaded database.")
    ap.add_argument("source", type=Path)
    ap.add_argument("target", type=Path)
    ap.add_argument("--also", default="", help="more kinds to mask: " + ", ".join(masking.MASK_KINDS) + " or all")
    ap.add_argument("--words", default="", help="more words to hide anywhere, comma-separated (a company or project name)")
    args = ap.parse_args(argv)
    if args.target.exists():
        print("the target exists already; choose another name or delete it first")
        return 2
    kinds = masking.parse_kinds([*ALWAYS, *masking.parse_kinds(args.also)])
    args.target.parent.mkdir(parents=True, exist_ok=True)
    salt = secrets.token_hex(16)
    masker = masking.Masker(kinds, salt)
    extra = Extra(salt, [w.strip() for w in args.words.split(",") if w.strip()], masker)
    con = duckdb.connect()
    con.execute(f"ATTACH '{args.source.as_posix()}' AS src (READ_ONLY)")
    con.execute(f"ATTACH '{args.target.as_posix()}' AS out")
    names = tables_of(con)
    read = lambda s, t: con.execute(f'SELECT * FROM src."{s}"."{t}"').arrow()  # noqa: E731
    whole = lambda x: x.read_all() if hasattr(x, "read_all") else x  # noqa: E731
    for s, t in names:
        table = whole(read(s, t))
        masker.collect(table)
        for c in text_columns(table):
            for v in set(table.column(c).to_pylist()):
                if v and "@" in v:
                    extra.learn(v)
    masker.freeze()
    extra.freeze()
    import pyarrow as pa
    cells = 0
    for s, t in names:
        table = masker.mask_table(whole(read(s, t)))
        for i, f in enumerate(table.schema):
            if f.name in text_columns(table):
                values = table.column(i).to_pylist()
                seen = {v: extra.mask(v) for v in set(values)}
                cells += sum(1 for v in values if v is not None and seen[v] != v)
                table = table.set_column(i, f, pa.array([seen[v] for v in values], type=f.type))
        con.execute(f'CREATE SCHEMA IF NOT EXISTS out."{s}"')
        con.register("masked_table", table)
        con.execute(f'CREATE TABLE out."{s}"."{t}" AS SELECT * FROM masked_table')
        con.unregister("masked_table")
    con.close()
    results = args.source.with_name(args.source.stem + ".run_results.json")
    if results.exists():
        doc = masker.mask_json(json.loads(results.read_text(encoding="utf-8")))
        deep = lambda o: {k: deep(v) for k, v in o.items()} if isinstance(o, dict) else [deep(v) for v in o] if isinstance(o, list) else extra.mask(o)  # noqa: E731
        args.target.with_name(args.target.stem + ".run_results.json").write_text(json.dumps(deep(doc)), encoding="utf-8")
    left = check(args.target, extra)
    print(f"tables {len(names)} · masked kinds {', '.join(kinds)} · users {len(masker.names['user'])} · last names {len(extra.lasts)} · companies {len(extra.companies)} "
          f"· cells changed after the name masks {cells} · left: {left}")
    return 1 if any(left.values()) else 0


def check(target: Path, extra: Extra) -> dict:
    """How many cells of the copy still hold an email address, an IP address or one of the names."""
    con = duckdb.connect()
    con.execute(f"ATTACH '{target.as_posix()}' AS src (READ_ONLY)")
    left = {"emails": 0, "names": 0, "ips": 0}
    for s, t in tables_of(con):
        table = con.execute(f'SELECT * FROM src."{s}"."{t}"').arrow()
        table = table.read_all() if hasattr(table, "read_all") else table
        for c in text_columns(table):
            for v in set(table.column(c).to_pylist()):
                if v:
                    left["emails"] += bool(EMAIL.search(v))
                    left["names"] += bool(extra.names and extra.names.search(v))
                    left["ips"] += bool(IP.search(v))
    con.close()
    return left


if __name__ == "__main__":
    raise SystemExit(main())
