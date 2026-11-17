"""Every fix_sql template names only columns its check returns, and only change statements a reader runs."""
import re

import sqlglot

from app.api import guide
from app.core import registry

PLACEHOLDER = re.compile(r"\{([a-z0-9_]+)(?:\|(?:upper|ident)(?::[A-Z0-9_]+)?)?\}")


def test_fix_sql_placeholders_are_output_columns():
    with_fix = [s for s in registry.load_registry() if s.fix_sql]
    assert with_fix
    for spec in with_fix:
        cols = set(sqlglot.parse_one(guide.sql_text(spec.query_id, live=True)["sql"], read="snowflake").named_selects)
        missing = set(PLACEHOLDER.findall(spec.fix_sql)) - cols
        assert not missing, (spec.query_id, missing)


def test_fix_sql_is_only_alter_drop_or_suspend_text():
    for spec in registry.load_registry():
        if spec.fix_sql:
            for stmt in filter(None, (s.strip() for s in spec.fix_sql.split(";"))):
                assert re.match(r"^(ALTER|DROP)\s", stmt), (spec.query_id, stmt)
