#!/usr/bin/env python3
"""Snowflake audit export: runs the read-only SQL in queries/ and writes parquet files.

Needs Python 3.9+ and:  python -m pip install "snowflake-connector-python[pandas]" pyarrow

Sign-in comes from environment variables or a .env file next to this script:
    SNOWFLAKE_ACCOUNT, SNOWFLAKE_USER, SNOWFLAKE_ROLE, SNOWFLAKE_WAREHOUSE, and one of
    SNOWFLAKE_PRIVATE_KEY_FILE (+ SNOWFLAKE_PRIVATE_KEY_PASSPHRASE), SNOWFLAKE_PASSWORD,
    or SNOWFLAKE_AUTHENTICATOR (default: externalbrowser)

    python run_export.py                       # 30 days, writes sf-audit-out/ and sf-audit-out.zip
    python run_export.py --windows 90 --credit-price 3.0
    python run_export.py --mask user,warehouse,database   # replace those names with tokens

Every statement is a single SELECT, WITH or SHOW; anything else is refused before it is sent.
No query text, secrets or policy bodies are read. Send back the .zip.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import secrets
import shutil
import sys
import time
from pathlib import Path

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

HERE = Path(__file__).resolve().parent
QUERIES = HERE / "queries"
TOOL_VERSION = "kit-0.1.0"
ENV_VARS = (
    "SNOWFLAKE_ACCOUNT", "SNOWFLAKE_HOST", "SNOWFLAKE_USER", "SNOWFLAKE_PASSWORD", "SNOWFLAKE_AUTHENTICATOR",
    "SNOWFLAKE_PRIVATE_KEY_FILE", "SNOWFLAKE_PRIVATE_KEY_PASSPHRASE", "SNOWFLAKE_ROLE",
    "SNOWFLAKE_WAREHOUSE",
)
WINDOW_LABELS = (7, 30, 90)
DAYS_PER_MONTH = 30.4
# ACCOUNT_USAGE lags up to 8 h, so the last day is only complete 8 h after midnight UTC.
LAG_HOURS = 8
EDITION_RANK = {"STANDARD": 1, "ENTERPRISE": 2, "BUSINESS_CRITICAL": 3, "VIRTUAL_PRIVATE_SNOWFLAKE": 4}
VIEW_SCHEMAS = {"ACCOUNT_USAGE", "ORGANIZATION_USAGE", "READER_ACCOUNT_USAGE", "DATA_SHARING_USAGE", "TRUST_CENTER", "LOCAL"}
# Columns the app reads in upper case; everything else is lower case.
UPPER_CASE_COLUMNS = {"access_grants_inventory": {"grantee": "GRANTEE"}}

_PARAM_RE = re.compile(r"(?<![:\w]):([a-z_][a-z0-9_]*)")
_COMMENT_RE = re.compile(r"--[^\n]*|/\*.*?\*/", re.S)
_READ_ONLY_RE = re.compile(r"^\s*(SELECT|WITH|SHOW)\b", re.I)
# --source: SNOWFLAKE views read from your own copies; set by run_export.
_SOURCES = None

# The same as app/core/config.py's parse_sources and apply_sources.
_IDENT = r'(?:[A-Za-z_][A-Za-z0-9_$]*|"[^"]+")'
_SOURCE_KEY = re.compile(r"(?:SNOWFLAKE\.)?([A-Z_]+)(?:\.([A-Z0-9_]+))?", re.I)


def parse_sources(raw) -> dict[str, str] | None:
    """settings `sources:` as {"ACCOUNT_USAGE.QUERY_HISTORY": "DB.SCH.QH", "ACCOUNT_USAGE": "DB.SCH"}.
    A key names one view (copy is db.schema.view) or a whole schema (copy is db.schema). The names are
    spliced into SQL, so only plain or double-quoted identifiers pass."""
    if raw is None or raw == {}:
        return None
    if not isinstance(raw, dict):
        raise ValueError("must map a SNOWFLAKE view or schema to your copy, e.g. ACCOUNT_USAGE: MY_DB.AU_COPY")
    out = {}
    for key, copy in raw.items():
        m = _SOURCE_KEY.fullmatch(str(key).strip())
        if not m:
            raise ValueError(f"{key!r} is not a view or schema such as ACCOUNT_USAGE.QUERY_HISTORY")
        parts = 3 if m.group(2) else 2
        target = str(copy or "").strip()
        if not re.fullmatch(rf"{_IDENT}(?:\.{_IDENT}){{{parts - 1}}}", target):
            want = "db.schema" if parts == 2 else "db.schema.view"
            raise ValueError(f"{key}: the copy must be a {want} name, not {copy!r}")
        out[m.group(1).upper() + (f".{m.group(2).upper()}" if m.group(2) else "")] = target
    return out


_SNOWFLAKE_VIEW = re.compile(r"\bSNOWFLAKE\.([A-Z_]+)\.([A-Z0-9_]+)\b", re.I)


def apply_sources(sql: str, sources: dict[str, str] | None) -> str:
    """Swap each SNOWFLAKE.<schema>.<view> that `sources` maps for the copy: a view's own entry
    first, then its schema's."""
    if not sources:
        return sql

    def swap(m: re.Match) -> str:
        schema, view = m.group(1).upper(), m.group(2).upper()
        if f"{schema}.{view}" in sources:
            return sources[f"{schema}.{view}"]
        if schema in sources:
            return f"{sources[schema]}.{view}"
        return m.group(0)
    return _SNOWFLAKE_VIEW.sub(swap, sql)

_WASTE_COLUMN_RE = re.compile(r"^(est_)?(wasted|saving)|^(total_)?est_(wasted|saving)|^est_idle_usd", re.I)


class StopExport(RuntimeError):
    """A whole-run problem: printed as one line, then the script stops."""


# ---- masking: a copy of app/core/masking.py, made by tools/make_export_kit.py; edit it there ----
MASK_KINDS = ("user", "warehouse", "database", "schema", "object", "role", "task", "account",
              "domain", "ip", "tag", "other")
_PREFIX = {"warehouse": "wh", "database": "db", "schema": "sch", "object": "obj", "role": "role",
           "task": "task", "account": "acct", "domain": "dom", "ip": "ip", "tag": "tag", "other": "name"}

# Columns whose whole value is one name of a kind.
_KIND_COLUMNS = {
    "warehouse": {"warehouse_name", "warehouse", "main_warehouse_name", "query_warehouse"},
    "database": {"database_name", "table_catalog", "view_catalog", "tag_database", "db_name", "object_database"},
    "schema": {"schema_name", "table_schema", "view_schema", "tag_schema", "source_schema", "object_schema"},
    "object": {"table_name", "view_name", "source_table", "target_table", "source_view", "mv_name",
               "dt_name", "stream_name", "stage_name", "pipe_name", "function_name", "alert_name",
               "notebook_name", "stage"},
    "task": {"task_name", "root_task_name", "last_first_error_task_name"},
    "role": {"role_name", "granted_role", "grantee_role", "granted_by_role", "resized_by_role", "owner",
             "owner_role", "admin_role", "default_role", "granted_by"},
    "account": {"account_name", "account_locator", "account_id", "reader_account_name",
                "provider_account_name", "provider_account_locator", "owner_account", "organization_name"},
    "tag": {"tag_value", "cost_tag_value", "cost_center", "team", "business_unit", "top_value"},
}
# An owner column names the role that owns the object (Snowflake objects are owned by roles).
_OWNER_RE = re.compile(r"^[a-z_]+_owner$")
_NOT_OWNER = {"owner_account", "owner_state"}

# Columns holding several names of one kind, separated by commas.
_LIST_COLUMNS = {
    "role": {"granted_roles", "admin_roles", "direct_role_list", "personal_roles", "usage_roles",
             "exempt_roles", "inherited_admin_roles", "object_owner_roles", "granted_by_roles",
             "grantor_roles", "sample_secondary_roles"},
    "warehouse": {"warehouse_names", "warehouses"},
    "task": {"consumer_tasks"},
    "account": {"allowed_accounts", "consumer_accounts"},
    "object": {"stale_stage_names"},
}

# Fixed words the checks write, never names: free-text masking would turn a value into a token when
# a customer's table happens to be called TASK or VIEW, and the page could no longer read the row.
_FIXED_WORDS = {"row_level", "object_kind", "object_domain", "domain", "object_subtype", "active_band", "use_pattern",
                "status", "grain", "client", "statement_types", "ddl_operations", "user_type", "kind", "level",
                "apply_method", "suggested_category", "privacy_category", "confidence",
                "region", "state", "edition", "cloud", "severity", "currency", "privilege", "not_assessed_reason",
                "verdict", "size", "columns", "masked", "tag_key", "raw_key", "raw_keys", "display_key"}
_FIXED_RE = re.compile(r"_(type|kind|state|status|basis|band|size|family|region|cloud|code|category|currency)$")
# Name columns shared by every kind of object: these say which kind each row is, so a warehouse named
# in object_name gets the same wh_ token as in warehouse_name (tags join on it).
_ROW_KIND_COLUMNS = ("object_kind", "object_domain", "domain")
_NAMES_BY_ROW_KIND = {"object_name", "object_fqn", "sample_objects"}
_ROW_MASK_KIND = {"WAREHOUSE": "warehouse", "USER": "user", "ROLE": "role", "DATABASE_ROLE": "role",
                  "DATABASE": "database", "SCHEMA": "schema", "TASK": "task", "ACCOUNT": "account"}

# Full names, masked part by part: (database, schema, last part's kind).
_FQN_LAST_KIND = {"tag_name": "key", "cost_tag_name": "key", "tag_names": "key", "via_tag": "key",  # a tag's own name is a key: it stays
                  "task_full_name": "task", "root_task_full_name": "task", "job_id": "task",
                  "last_first_error_task_name": "task"}
_FQN_RE = re.compile(r"(_fqn|_full_name)$")
_FQN_COLUMNS = {"object_name", "job_id", "sample_tables", "sample_objects", "sample_sources", "sample_targets",
                "source_fqn", "target_fqn", "table_fqn", "app_name", "source_tables", "sensitive_tables",
                "procedure_name", "root_procedure_name", "called_from", "main_read_object", "main_written_object",
                "clone_group_live_tables", "tables_read", "tables_written", "top_tables", "sample_unused",
                "cost_tag_name", "tag_name", "tag_names", "via_tag", "pipe_display_name", "set_name",
                "source_table", "target_table", "source_view"}
# Names of the other kinds of object: plain, "name (id)", a full name, or a list of them.
_OTHER_COLUMNS = {"policy_name", "mask_name", "masking_policies", "row_access_policies", "filter_name", "effective_policy",
                  "own_policy", "network_policy", "rule_name", "monitor_name", "budget_name", "compute_pool_name",
                  "service_name", "agent_name", "snowflake_cowork_name", "application_name", "integration_name",
                  "storage_integration", "error_integration", "external_access", "external_volume_name", "catalog_name",
                  "catalog_namespace", "catalog_table_name", "credential_name", "secret_name", "runtime_name",
                  "listing_display_name", "listing_global_name", "provider_name", "project_name", "expectation_name",
                  "snowflake_resource_id", "fulfillment_group_name", "group_name", "model_name", "throughput_name"}
# ORG.ACCOUNT.NAME: the parts before the last name an account.
_ACCOUNT_DOTTED = {"share_name", "provider_account", "origin", "primary_group", "secondary_group"}
_URL_COLUMNS = {"url", "account_url", "base_location", "location", "hostnames", "last_error_file", "last_error_stage_location",
                "sample_stage_location", "stage_location", "storage_location", "notification_channel",
                "notification_channel_name"}
_QUERY_TAG_COLUMNS = {"query_tag", "main_query_tag", "costliest_query_tag", "custom_tags", "dashboard_key", "dbt_key"}
_COMMENT_COLUMN_RE = re.compile(r"(^|_)comment$|^description$")
_COMMENT = "(comment masked)"
# Snowflake's own function, driver and volume names and public model names, and the words of a tag that name nobody.
_MODEL_RE = re.compile(r"(claude|llama|mistral|mixtral|gpt|openai|deepseek|gemini|gemma|arctic|reka|jamba|voyage|embed|e5-"
                       r"|_driver$|snowpark|snowsql|^snowflake_)", re.IGNORECASE)
_BUILTIN_FUNCTION_RE = re.compile(r"^(ai_\w+|complete|try_complete|translate|summarize|sentiment|extract_answer|parse_document|classify_text|finetune)$")
_PLAIN_VALUES = {"true", "false", "yes", "no", "prod", "production", "dev", "development", "test", "staging", "stage", "qa",
                 "uat", "sandbox", "pii", "public", "internal", "confidential", "restricted", "high", "medium", "low",
                 "not_tagged", "none", "null", "unknown"}
_PLAIN_TAG_KEYS = {"app", "tool"}  # the tool a query came from (dbt, airflow) names nobody

_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
_URL_RE = re.compile(r"\b(?:s3|s3gov|s3china|gcs|gs|azure|abfss?|wasbs?|https?)://[^\s,;'\"<>)\]}]+", re.IGNORECASE)
_HOST_RE = re.compile(r"\b[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.snowflakecomputing\.(?:com|cn)\b", re.IGNORECASE)
_V4 = r"(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)"
_V6 = r"(?:[0-9A-Fa-f]{1,4}:){4,7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,6}:(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)?"
_IP_RE = re.compile(rf"(?<![\w.:-])(?:{_V4}|{_V6})(?![\w:]|\.\d)")
_OPEN_IPS = {"0.0.0.0", "255.255.255.255"}  # "any address" is a finding, not an address
_VERSION_RE = re.compile(r"version|recommended|minimum_supported|nearing_end")
# A public mail domain names no company; a common word as a domain or last name would hit too much text.
_NO_COMPANY = {"gmail", "googlemail", "outlook", "hotmail", "yahoo", "icloud", "proton", "protonmail", "live",
               "snowflakecomputing", "snowflake", "amazonaws", "windows", "google", "microsoft"}
_COMMON = {"account", "admin", "analyst", "analytics", "app", "audit", "batch", "billing", "client", "cloud", "compute", "cost",
           "data", "database", "default", "example", "export", "external", "finance", "health", "info", "internal", "load", "loader",
           "marketing", "monitor", "operations", "owner", "pipeline", "platform", "prod", "production", "product",
           "public", "query", "read", "reader", "report", "reporting", "reports", "risk", "role", "sales", "schema",
           "security", "service", "services", "session", "stage", "storage", "support", "system", "table", "task", "team", "test",
           "transfer", "user", "users", "view", "warehouse", "write"}
# A word, a space, then a full name: 'procedure DB.S.P' or 'streamlit DB.S.APP'. The word stays.
_PREFIXED_FQN_COLUMNS = {"via"}
# DB.SCHEMA.NAME inside free text: masked by position, so a database that shares a table's name
# still gets the database token.
_DOTTED_RE = re.compile(r'(?<![A-Za-z0-9_$."])((?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)(?:\.(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)){2})(?![A-Za-z0-9_$"])')

# Person columns (the same rule as app/core/identity.py) and the lists of them.
_PERSON_RE = re.compile(
    r"^(?:(?:[a-z0-9]+_)*user_name|login_name|executed_by|actor|email|top_user|requester|identity_run_as"
    r"|principal|resized_by|created_by|users|sample_users|blocked_users|idle_users|writing_users)$",
    re.IGNORECASE,
)
_PERSON_LIST = {"users", "sample_users", "blocked_users", "idle_users", "writing_users"}
# A grantee column names a user or a role, as its type column says.
_GRANTEE_COLUMNS = {"grantee", "grantee_name"}
_GRANTEE_TYPE_COLUMNS = ("grantee_type", "granted_to")

_SYSTEM = {
    "database": {"SNOWFLAKE", "SNOWFLAKE_SAMPLE_DATA"},
    "schema": {"INFORMATION_SCHEMA", "ACCOUNT_USAGE", "ORGANIZATION_USAGE", "READER_ACCOUNT_USAGE",
               "DATA_SHARING_USAGE", "PUBLIC"},
    "role": {"ACCOUNTADMIN", "SECURITYADMIN", "SYSADMIN", "USERADMIN", "ORGADMIN", "GLOBALORGADMIN",
             "PUBLIC"},
}
# A system name stays whatever column it is in (PUBLIC is both a role and a schema).
_ALL_SYSTEM = set().union(*_SYSTEM.values())
_PLACEHOLDER_RE = re.compile(r"^\(.*\)$")
_USER_MASKED_RE = re.compile(r"^\S+ .{0,2}\*\*\*$")
_TOKEN_RE = re.compile(r"^(?:wh|db|sch|obj|role|task|acct|dom|ip|tag|name)_[0-9a-f]{8}$")
# Shorter names are masked in their own columns but not searched for in free text (too many false hits).
_MIN_TEXT_LEN = 3
_MIN_OTHER_LEN = 5
_WORD = r"A-Za-z0-9_$"


def parse_kinds(text: str | list | None) -> list[str]:
    """`user,warehouse` (or a list) as a checked list of kinds; `all` means every kind."""
    if not text:
        return []
    items = list(text) if isinstance(text, (list, tuple, set)) else str(text).split(",")
    kinds = [str(k).strip().lower() for k in items if str(k).strip()]
    if "all" in kinds:
        return list(MASK_KINDS)
    unknown = sorted(set(kinds) - set(MASK_KINDS))
    if unknown:
        raise ValueError(f"unknown mask kind(s): {', '.join(unknown)}; use {', '.join(MASK_KINDS)} or all")
    return [k for k in MASK_KINDS if k in kinds]


def _skip(kind: str, value: str) -> bool:
    v = value.strip()
    return (not v or _PLACEHOLDER_RE.match(v) is not None or v.upper() in _ALL_SYSTEM
            or _TOKEN_RE.match(v) is not None or (kind == "user" and _USER_MASKED_RE.match(v) is not None))


def _split_fqn(value: str) -> list[str]:
    """DB.SCHEMA."My.Table" -> ['DB', 'SCHEMA', '"My.Table"']: dots inside double quotes stay."""
    parts, cur, quoted = [], "", False
    for ch in value:
        if ch == '"':
            quoted = not quoted
        if ch == "." and not quoted:
            parts.append(cur)
            cur = ""
        else:
            cur += ch
    parts.append(cur)
    return parts


def _fqn_kinds(n: int, last: str) -> list[str]:
    if n >= 3:
        return ["database", "schema"] + [last] * (n - 2)
    if n == 2:
        return ["database", "schema"] if last == "schema" else ["schema", last]
    return [last]


def _split_list(value: str) -> list[str]:
    """'a, b,c' -> ['a', ', ', 'b', ',', 'c']: names and the separators between them, kept as they were."""
    return re.split(r"(\s*,\s*)", value)


class Masker:
    """The name -> token map for one export, filled from every file before any file is rewritten."""

    def __init__(self, kinds, salt: str | None = None):
        self.kinds = set(parse_kinds(kinds))
        self.salt = salt if salt is not None else secrets.token_hex(16)
        self.names: dict[str, dict[str, str]] = {k: {} for k in MASK_KINDS}  # kind -> {lower name: token}
        self._text_re = None
        self._companies: set[str] = set()
        self._lasts: set[str] = set()
        self._name_re = None
        self._text_map: dict[str, str] = {}

    # -- tokens -------------------------------------------------------------------------------
    def token(self, kind: str, value):
        if value is None or not isinstance(value, str) or kind not in self.kinds or _skip(kind, value):
            return value
        key = value.strip().lower()
        if (kind == "tag" and key in _PLAIN_VALUES) or (kind == "other" and _MODEL_RE.search(key)) or (
                kind == "object" and _BUILTIN_FUNCTION_RE.match(key)):
            return value
        known = self.names[kind].get(key)
        if known:
            return known
        digest = hashlib.sha256(f"{self.salt}|{kind}|{key}".encode("utf-8")).hexdigest()[:8]
        tok = f"{digest} {value.strip()[:2]}***" if kind == "user" else f"{_PREFIX[kind]}_{digest}"
        self.names[kind][key] = tok
        return tok

    # -- which column holds what --------------------------------------------------------------
    def column_rule(self, name: str, columns: list[str]):
        """(handler, kind) for a column: 'one', 'list', 'fqn', 'prefixed', 'grantee' or 'text'."""
        col = name.lower()
        if col in _FIXED_WORDS or _FIXED_RE.search(col):
            return "keep", None
        if "other" in self.kinds and _COMMENT_COLUMN_RE.search(col):
            return "comment", None
        if "domain" in self.kinds and col in _URL_COLUMNS:
            return "url", None
        if col in _QUERY_TAG_COLUMNS:
            return "qtag", None
        if col in _GRANTEE_COLUMNS and any(t in columns for t in _GRANTEE_TYPE_COLUMNS):
            return "grantee", None
        if _PERSON_RE.match(col):
            return ("list" if col in _PERSON_LIST else "one"), "user"
        if col in _PREFIXED_FQN_COLUMNS:
            return "prefixed", "object"
        if col in _ACCOUNT_DOTTED:
            return "account_dotted", None
        if col in _OTHER_COLUMNS:
            return "fqn", "other"
        if col in _FQN_COLUMNS or _FQN_RE.search(col):
            return "fqn", _FQN_LAST_KIND.get(col, "schema" if col == "schema_fqn" else "object")
        for kind, cols in _KIND_COLUMNS.items():
            if col in cols:
                return "one", kind
        if _OWNER_RE.match(col) and col not in _NOT_OWNER:
            return "one", "role"
        for kind, cols in _LIST_COLUMNS.items():
            if col in cols:
                return "list", kind
        return "text", None

    def _grantee_kind(self, row_type) -> str | None:
        t = str(row_type or "").upper()
        return "user" if t == "USER" else "role" if t in ("ROLE", "DATABASE_ROLE") else None

    def cell(self, handler: str, kind, value, row_type=None):
        """One cell masked by its column's rule ('text' cells need the full map: see text())."""
        if value is None or not isinstance(value, str):
            return value
        if handler == "keep":
            return value
        if handler == "one":
            return self.token(kind, value)
        if handler == "comment":
            return _COMMENT if value.strip() else value
        if handler == "url":
            return ", ".join(self.url(v) for v in value.split(", "))
        if handler == "qtag":
            return self.query_tag(value)
        if handler == "account_dotted":
            *head, last = _split_fqn(value)
            return ".".join([*(self.token("account", p) for p in head), self.token("other", last)])
        if handler == "list":
            return "".join(p if i % 2 else self.token(kind, p) for i, p in enumerate(_split_list(value)))
        if handler == "fqn":
            if kind == "other" and value.startswith("["):  # a list as SHOW writes it
                return re.sub(r"[^\[\], ]+", lambda m: self.token("other", m.group(0)), value)
            if kind == "other" and value.startswith("/"):
                return value  # an API path
            shown = re.fullmatch(r"(.+?)( \([^()]*\))", value) if ", " not in value else None  # "name (id)": the id stays
            if shown:
                return self.cell("fqn", kind, shown.group(1)) + shown.group(2)
            if ", " in value:  # a list of full names
                return ", ".join(self.cell("fqn", kind, v) for v in value.split(", "))
            parts = _split_fqn(value)
            if len(parts) >= 2 and parts[0].strip().upper() in _SYSTEM["database"]:
                return value  # a SNOWFLAKE.* view or function is Snowflake's, not the account's
            return ".".join(self.token(k, p) for p, k in zip(parts, _fqn_kinds(len(parts), kind)))
        if handler == "prefixed":
            word, sep, rest = value.partition(" ")
            return word + sep + self.cell("fqn", kind, rest) if sep else self.cell("fqn", kind, value)
        if handler == "grantee":
            gk = self._grantee_kind(row_type)
            return self.token(gk, value) if gk else self.text(value)
        return self.text(value)

    def _row_kind_cell(self, handler: str, kind, value, row_kind):
        """A name column whose row says the kind: warehouse, user, role, database and account names are one
        name each (a user name may hold dots), the rest are full names."""
        mk = _ROW_MASK_KIND.get(str(row_kind).upper())
        if mk in ("warehouse", "user", "role", "database", "account") and isinstance(value, str):
            return ", ".join(self.token(mk, v) for v in value.split(", "))
        return self.cell(handler, mk or kind, value)

    def url(self, value: str) -> str:
        """The scheme stays, so a storage kind can still be read; the host and path become one token."""
        if not value.strip() or "docs.snowflake.com" in value or re.fullmatch(r"(?:\w+://)?dom_[0-9a-f]{8}", value):
            return value
        scheme, sep, rest = value.partition("://")
        return scheme + sep + self.code("domain", rest) if sep else self.code("domain", value)

    def query_tag(self, value: str) -> str:
        """The keys of a query tag stay, the values are masked (tokens with the kind tag): JSON, k=v pairs, key:value or plain text."""
        s = value.strip()
        if s[:1] in ("{", "["):
            try:
                return json.dumps(self._tag_json("", json.loads(s)))
            except ValueError:
                return self._tag_value(value)
        if "=" in s:
            return "".join(p if p in ";," else self._tag_pair(*p.partition("=")) for p in re.split(r"([;,])", s))
        key, sep, rest = s.partition(":")
        return self._tag_pair(key, sep, rest) if sep and re.fullmatch(r"[A-Za-z][\w.-]*", key) else self._tag_value(value)

    def _tag_value(self, value: str) -> str:
        return self.token("tag", value) if "tag" in self.kinds else self.text(value)

    def _tag_pair(self, key: str, sep: str, value: str) -> str:
        return (self.cell("fqn", "key", key) if key.count(".") == 2 else key) + sep + self._tag_json(key, value) if sep else self._tag_value(key)

    def _tag_json(self, key, obj):
        if isinstance(obj, dict):
            return {k: self._tag_json(k, v) for k, v in obj.items()}
        if isinstance(obj, list):
            return [self._tag_json(key, v) for v in obj]
        return self._tag_value(obj) if isinstance(obj, str) and key.strip().lower() not in _PLAIN_TAG_KEYS else obj

    def code(self, kind: str, value: str) -> str:
        digest = hashlib.sha256(f"{self.salt}|{kind}|{value.strip().lower()}".encode("utf-8")).hexdigest()[:8]
        return f"{_PREFIX.get(kind, 'n')}_{digest}"

    # -- emails, last names, company names, addresses, in any text ----------------------------
    def learn(self, value: str) -> None:
        """The last names and company names inside the email addresses of a text."""
        for mail in _EMAIL_RE.findall(value):
            local, domain = mail.split("@", 1)
            labels = domain.lower().split(".")
            label = labels[-3 if len(labels) > 2 and len(labels[-2]) <= 3 else -2]  # acme.co.uk names acme
            if "domain" in self.kinds and len(label) >= 4 and label not in _NO_COMPANY | _COMMON:
                self._companies.add(label)
            parts = [p.lower() for p in re.split(r"[._-]+", local) if p.isalpha()]
            if "user" in self.kinds and len(parts) >= 2 and len(parts[-1]) >= 4 and parts[-1] not in _COMMON:
                self._lasts.add(parts[-1])

    def _freeze_names(self) -> None:
        alt = lambda words: "|".join(map(re.escape, sorted(words, key=len, reverse=True)))  # noqa: E731
        # A short company name counts as a word only; a longer one wherever it stands (ACMECORPPROD).
        longer, short = {w for w in self._companies if len(w) > 5}, {w for w in self._companies if len(w) <= 5}
        pats = [rf"(?P<c>{alt(longer)})"] if longer else []
        pats += [rf"(?<![A-Za-z])(?P<s>{alt(short)})(?![A-Za-z])"] if short else []
        pats += [rf"(?<![A-Za-z])(?P<l>{alt(self._lasts)})(?![A-Za-z])"] if self._lasts else []
        self._name_re = re.compile("|".join(pats), re.IGNORECASE) if pats else None

    def inside(self, value, ips: bool = True):
        """One text with the emails, URLs, names and addresses of the asked kinds masked."""
        if not isinstance(value, str) or not value or _TOKEN_RE.match(value):
            return value
        if "user" in self.kinds:
            value = _EMAIL_RE.sub(lambda m: self.token("user", m.group(0)), value)
        elif "domain" in self.kinds:
            value = _EMAIL_RE.sub(lambda m: "@".join([m.group(0).split("@")[0], self.code("domain", m.group(0).split("@")[1])]), value)
        if "domain" in self.kinds:
            value = _URL_RE.sub(lambda m: self.url(m.group(0)), value)
            value = _HOST_RE.sub(lambda m: self.code("domain", m.group(0)), value)
        if "ip" in self.kinds and ips:
            value = _IP_RE.sub(lambda m: m.group(0) if m.group(0) in _OPEN_IPS else self.code("ip", m.group(0)), value)
        if self._name_re is not None:
            value = self._name_re.sub(lambda m: self.code("user" if m.lastgroup == "l" else "domain", m.group(0)), value)
        return value

    # -- free text ----------------------------------------------------------------------------
    def freeze(self) -> None:
        """Build the free-text matcher from every name collected so far."""
        mapping: dict[str, str] = {}
        self._freeze_names()
        # A later kind wins when two kinds share a name. Tag values are plain words, so text keeps them.
        for kind in ("other", *(k for k in MASK_KINDS if k not in ("other", "tag"))):
            for key, tok in self.names[kind].items():
                if kind == "other" and (len(key) < _MIN_OTHER_LEN or key in _PLAIN_VALUES | _COMMON):
                    continue
                if len(key) >= _MIN_TEXT_LEN:
                    mapping[key] = tok
        self._text_map = mapping
        if mapping:
            alt = "|".join(re.escape(k) for k in sorted(mapping, key=len, reverse=True))
            self._text_re = re.compile(rf"(?<![{_WORD}])(?:{alt})(?![{_WORD}])", re.IGNORECASE)
        else:
            self._text_re = None

    def text(self, value):
        if value is None or not isinstance(value, str) or self._text_re is None:
            return value
        # Full names first, part by part; only names this export knows change, so a version
        # number or a SNOWFLAKE.* view stays as it is.
        value = _DOTTED_RE.sub(lambda m: self._known_fqn(m.group(1)), value)
        return self._text_re.sub(lambda m: self._text_map[m.group(0).lower()], value)

    def _known_fqn(self, text: str) -> str:
        parts = _split_fqn(text)
        if parts[0].strip().upper() in _SYSTEM["database"] or not self._known(parts[0], "database"):
            return text
        last = "task" if self._known(parts[-1], "task") and not self._known(parts[-1], "object") else "object"
        kinds = _fqn_kinds(len(parts), last)
        return ".".join(self.names[k].get(p.strip().lower(), p) if k in self.kinds else p for p, k in zip(parts, kinds))

    def _known(self, name: str, kind: str) -> bool:
        return name.strip().lower() in self.names[kind]

    # -- tables -------------------------------------------------------------------------------
    def collect(self, table: pa.Table) -> None:
        """Pass 1: learn every name in a table's name columns."""
        self._apply(table, collect_only=True)

    def mask_table(self, table: pa.Table) -> pa.Table:
        """Pass 2: the table with every text column masked (call freeze() first)."""
        return self._apply(table, collect_only=False)

    def _apply(self, table: pa.Table, collect_only: bool):
        names = table.column_names
        lower = [c.lower() for c in names]
        type_col = next((names[lower.index(t)] for t in _GRANTEE_TYPE_COLUMNS if t in lower), None)
        row_types = table.column(type_col).to_pylist() if type_col else None
        kind_col = next((names[lower.index(c)] for c in _ROW_KIND_COLUMNS if c in lower), None)
        row_kinds = table.column(kind_col).to_pylist() if kind_col else None
        out = []
        for field in table.schema:
            col = table.column(field.name)
            if not (pa.types.is_string(field.type) or pa.types.is_large_string(field.type)):
                out.append(col)
                continue
            handler, kind = self.column_rule(field.name, lower)
            if collect_only and {"user", "domain"} & self.kinds:
                for v in pc.unique(col).to_pylist():
                    if v and "@" in v:
                        self.learn(v)
            if collect_only and handler in ("text", "keep", "comment", "url"):
                continue
            values = col.to_pylist()
            if handler == "grantee":
                masked = [self.cell(handler, kind, v, t) for v, t in zip(values, row_types or [None] * len(values))]
            elif row_kinds and field.name.lower() in _NAMES_BY_ROW_KIND:
                masked = [self._row_kind_cell(handler, kind, v, k) for v, k in zip(values, row_kinds)]
            else:
                cache: dict = {}
                masked = []
                for v in values:
                    if v not in cache:
                        cache[v] = self.cell(handler, kind, v)
                    masked.append(cache[v])
            if not collect_only:
                if handler != "keep":
                    ips = not _VERSION_RE.search(field.name.lower())
                    seen = {v: self.inside(v, ips) for v in set(masked)}
                    masked = [seen[v] for v in masked]
                out.append(pa.array(masked, type=field.type))
        if collect_only:
            return None
        return pa.Table.from_arrays(out, schema=table.schema)

    def mask_json(self, obj):
        """A JSON-like object (the manifest) with names masked: name keys by their kind, the rest as text."""
        if isinstance(obj, dict):
            out = {}
            for k, v in obj.items():
                if k in ("columns", "masked"):  # the app reads these as they are
                    out[k] = v
                    continue
                handler, kind = self.column_rule(str(k), [])
                out[k] = self.inside(self.cell(handler, kind, v)) if isinstance(v, str) and handler not in ("text", "keep", "comment") else v if handler == "keep" and isinstance(v, str) else self.mask_json(v)
            return out
        if isinstance(obj, list):
            return [self.mask_json(v) for v in obj]
        if isinstance(obj, str):
            return self.inside(self.text(obj))
        return obj


def save_table(table: pa.Table, path: Path, held: dict | None = None) -> None:
    """Write a result, or with `held` keep it in memory (as parquet): a masked export writes nothing unmasked."""
    if held is None:
        pq.write_table(table, path)
        return
    sink = pa.BufferOutputStream()
    pq.write_table(table, sink)
    held[Path(path)] = sink.getvalue()


def left_in(table: pa.Table, masker: Masker) -> int:
    """How many different values of a masked table still hold an email or IP address that should be gone."""
    n = 0
    for field in table.schema:
        if pa.types.is_string(field.type) or pa.types.is_large_string(field.type):
            ips = "ip" in masker.kinds and not _VERSION_RE.search(field.name.lower())
            for v in pc.unique(table.column(field.name)).to_pylist():
                n += bool(v and (("user" in masker.kinds and _EMAIL_RE.search(v))
                                 or (ips and any(x not in _OPEN_IPS for x in _IP_RE.findall(v)))))
    return n


def mask_folder(folder: Path, kinds, salt: str | None = None, manifest: dict | None = None, held: dict | None = None) -> dict | None:
    """Mask every parquet file under folder, and every result in `held`, in two passes so a name seen in any
    of them is masked in all, and return the manifest (when given) with the same names masked. Does
    nothing when kinds is empty. Write report.md from the returned manifest, never from the original."""
    kinds = parse_kinds(kinds)
    if not kinds:
        return manifest
    masker = Masker(kinds, salt)
    held = held if held is not None else {}
    files = sorted({*Path(folder).rglob("*.parquet"), *held})

    def read(f: Path) -> pa.Table:
        return pq.read_table(pa.BufferReader(held[f])) if f in held else pq.read_table(f)

    for f in files:
        masker.collect(read(f))
    if manifest is not None:
        # The manifest's account block names the account; learn it so free text masks it too.
        acct = manifest.get("account") or {}
        for key in ("id", "name", "account_name", "organization_name"):
            masker.token("account", acct.get(key))
    masker.freeze()
    left = {}
    for f in files:
        table = masker.mask_table(read(f))
        if n := left_in(table, masker):
            left[f.stem] = n
            continue
        f.parent.mkdir(parents=True, exist_ok=True)
        pq.write_table(table, f)
        held.pop(f, None)
    if left:
        raise RuntimeError(f"masking left email or IP addresses in {left}; the export was not finished")
    return masker.mask_json(manifest) if manifest is not None else None
# ---- end of masking ----


# ---- the SQL -------------------------------------------------------------------------------


# ---- shared: a copy of tools/export_shared.py, made by tools/make_export_kit.py; edit it there ----
_SHIM_TOKEN_RE = re.compile(r"__SHIM_([A-Z_]+)__")


def shims_in(text: str) -> list[str]:
    """The shims a fallback reads."""
    return sorted(set(_SHIM_TOKEN_RE.findall(text)))


def info_schema_db(cur) -> str | None:
    """A database whose INFORMATION_SCHEMA the role can call table functions from: the session's own,
    else the first one SHOW DATABASES lists outside SNOWFLAKE (which needs IMPORTED PRIVILEGES)."""
    try:
        cur.execute("SELECT CURRENT_DATABASE()")
        current = cur.fetchone()[0]
        if current:
            return current
        cur.execute("SHOW TERSE DATABASES")
        rows = cur.fetchall()
        # A standard database first: a shared or application one may not run the table functions.
        names = ([r[1] for r in rows if len(r) > 2 and str(r[2] or "").upper() == "STANDARD"]
                 + [r[1] for r in rows])
    except Exception:  # noqa: BLE001 -- no database to use means no fallback, never a failed export
        return None
    return next((n for n in names if n.upper() != "SNOWFLAKE"), names[0] if names else None)


def has_monitor_usage(cur, ctx: dict) -> bool:
    """Whether the role sees account-wide usage in INFORMATION_SCHEMA (ACCOUNTADMIN or MONITOR USAGE).
    Every database has a storage row a day, and the table function returns none without the grant."""
    info = '"' + str(ctx.get("info_schema_db") or "").replace('"', '""') + '".INFORMATION_SCHEMA'
    try:
        cur.execute(f"SELECT COUNT(*) FROM TABLE({info}.DATABASE_STORAGE_USAGE_HISTORY("
                    f"DATE_RANGE_START => DATEADD(day, -3, CURRENT_DATE())))")
        return bool(cur.fetchone()[0])
    except Exception:  # noqa: BLE001 -- unreadable reads as no grant, never a failed export
        return False


def account_privileges(cur) -> set[str]:
    """The account-level privileges of the roles in this session, or {"ACCOUNTADMIN"} when it is one of
    them. MANAGE GRANTS is what lets SHOW list every user, role, grant and policy."""
    try:
        cur.execute("SELECT f.value::STRING FROM TABLE(FLATTEN(PARSE_JSON(CURRENT_AVAILABLE_ROLES()))) f "
                    "WHERE IS_ROLE_IN_SESSION(f.value::STRING)")
        roles = [r[0] for r in cur.fetchall()]
    except Exception:  # noqa: BLE001 -- unreadable reads as no privileges, never a failed export
        return set()
    if "ACCOUNTADMIN" in roles:
        return {"ACCOUNTADMIN"}
    privileges = {"MANAGE GRANTS"} if "SECURITYADMIN" in roles else set()
    # SHOW GRANTS ON ACCOUNT is quick; SHOW GRANTS TO ROLE can take a minute on a role with many grants.
    rows = show_rows(cur, ["SHOW GRANTS ON ACCOUNT"], "account privileges")[0] or []
    return privileges | {str(r.get("privilege")).upper() for r in rows
                         if str(r.get("granted_to")).upper() == "ROLE" and r.get("grantee_name") in roles}


def fallback_blocked(head: dict, ctx: dict) -> str | None:
    """Why a fallback cannot give a true answer for this role, or None. A table function that needs
    MONITOR USAGE returns no rows without it, and SHOW without MANAGE GRANTS lists only the objects the
    role holds a privilege on; either would read as "nothing found"."""
    needs = [n.strip().upper() for n in head.get("needs", "").split(",") if n.strip()]
    privileges = ctx.get("account_privileges") or set()
    missing = [n for n in needs if "ACCOUNTADMIN" not in privileges and not (
        ctx.get("monitor_usage") if n == "MONITOR USAGE" else n in privileges)]
    if missing:
        return (f"role_cannot_see: the INFORMATION_SCHEMA fallback ({head.get('reads')}) needs ACCOUNTADMIN "
                f"or the {' and '.join(missing)} privilege{'s' if len(missing) > 1 else ''}, and without it "
                f"returns only part or nothing")
    return None


def _literal(value) -> str:
    if value is None:
        return "CAST(NULL AS DOUBLE)"
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, (int, float)):
        return repr(value)
    return "'" + str(value).replace("'", "''") + "'"


RUN_ALL_IN_FLIGHT = 40  # statements one session keeps running at once


def run_all(cur, sqls: list[str], label: str) -> list[tuple[str | None, str | None]]:
    """Run the statements at once (async on a live session, at most RUN_ALL_IN_FLIGHT running), each
    under the session's statement timeout. Returns (query id, None) or (None, error) per statement, in
    order. Rows are not fetched: they stay in Snowflake's result cache for RESULT_SCAN."""
    out: list[tuple[str | None, str | None]] = []
    if not hasattr(cur, "execute_async"):
        for sql in sqls:
            try:
                cur.execute(sql)
                out.append((cur.sfqid, None))
            except Exception as exc:  # noqa: BLE001 -- one statement failing drops only its own part
                out.append((None, short(exc, 200)))
        return out
    conn = cur.connection
    done: dict[int, tuple[str | None, str | None]] = {}
    running: dict[int, str] = {}
    nxt = 0
    last_report = time.monotonic()
    while len(done) < len(sqls):
        while nxt < len(sqls) and len(running) < RUN_ALL_IN_FLIGHT:
            try:
                cur.execute_async(sqls[nxt])
                running[nxt] = cur.sfqid
            except Exception as exc:  # noqa: BLE001 -- e.g. a compile error on submit
                done[nxt] = (None, short(exc, 200))
            nxt += 1
        for i, sfqid in list(running.items()):
            try:
                if not conn.is_still_running(conn.get_query_status_throw_if_error(sfqid)):
                    done[i] = (sfqid, None)
                    del running[i]
            except Exception as exc:  # noqa: BLE001 -- one statement failing drops only its own part
                done[i] = (None, short(exc, 200))
                del running[i]
        if len(done) < len(sqls):
            if time.monotonic() - last_report > 10:
                print(f"{label}: {len(done)} of {len(sqls)} done", flush=True)
                last_report = time.monotonic()
            time.sleep(0.5 if len(sqls) > 1 else 1)
    return [done[i] for i in range(len(sqls))]


def _ident(name: str) -> str:
    return '"' + str(name).replace('"', '""') + '"'


def show_rows(cur, sqls: list[str], label: str) -> list[list[dict] | None]:
    """Run SHOW statements at once and fetch their rows as {column: value}; None for one that failed."""
    out: list[list[dict] | None] = []
    for sql, (sfqid, _err) in zip(sqls, run_all(cur, sqls, label)):
        if not sfqid:
            out.append(None)
            continue
        try:
            if hasattr(cur, "get_results_from_sfqid") and hasattr(cur, "execute_async"):
                cur.get_results_from_sfqid(sfqid)
            else:
                cur.execute(sql)
            rows = cur.fetchall()
            names = [c[0] for c in cur.description]  # set only once the rows are fetched
            out.append([dict(zip(names, row)) for row in rows])
        except Exception:  # noqa: BLE001 -- unreadable reads as not listed
            out.append(None)
    return out


_POLICY_KINDS = ("MASKING", "ROW ACCESS", "PROJECTION", "AGGREGATION")


def shim_items(cur, kind: str, ctx: dict) -> list[tuple[str, ...]]:
    """The objects an `each:` shim makes one call for, as name parts: the role's own databases (not
    shared or application ones), its warehouses, account roles, database roles, or data policies."""
    cache = ctx.setdefault("shim_items", {})
    if kind in cache:
        return cache[kind]
    if kind == "database":
        rows = show_rows(cur, ["SHOW TERSE DATABASES"], "databases")[0] or []
        items = [(r["name"],) for r in rows if str(r.get("kind") or "").upper() == "STANDARD"]
    elif kind == "warehouse":
        items = [(r["name"],) for r in show_rows(cur, ["SHOW WAREHOUSES"], "warehouses")[0] or []]
    elif kind == "role":
        items = [(r["name"],) for r in show_rows(cur, ["SHOW ROLES"], "roles")[0] or []]
    elif kind == "database_role":
        dbs = shim_items(cur, "database", ctx)
        lists = show_rows(cur, [f"SHOW DATABASE ROLES IN DATABASE {_ident(db)}" for (db,) in dbs], "database roles")
        items = [(db, r["name"]) for (db,), rows in zip(dbs, lists) for r in rows or []]
    elif kind == "policy":
        lists = show_rows(cur, [f"SHOW {k} POLICIES IN ACCOUNT" for k in _POLICY_KINDS], "policies")
        items = [(r["database_name"], r["schema_name"], r["name"]) for rows in lists for r in rows or []]
    else:
        raise ValueError(f"unknown shim item kind {kind!r}")
    cache[kind] = items
    return items


def _item_sql(text: str, kind: str, parts: tuple[str, ...]) -> str:
    """A shim's statement for one object: its quoted name, name as a string, and SHOW keyword."""
    ident = ".".join(_ident(p) for p in parts)
    return (text.replace("__ITEM_LITERAL__", _literal(ident)).replace("__ITEM_NAME__", _literal(parts[-1]))
            .replace("__ITEM_DB__", _literal(parts[0])).replace("__ITEM_KIND__", kind.upper().replace("_", " "))
            .replace("__ITEM__", ident))


def _empty_sql(columns: str) -> str:
    """A typed empty result from a shim's `columns:` header ("NAME TYPE, ...")."""
    cols = re.findall(r"([A-Za-z0-9_]+) ([A-Za-z_]+(?:\(\d+(?:,\s*\d+)?\))?)", columns)
    return "SELECT " + ", ".join(f'CAST(NULL AS {t}) AS "{n}"' for n, t in cols) + " WHERE FALSE"


def shim_gap_note(views: list[str], ctx: dict) -> str | None:
    """The note a fallback adds when a shim it reads (views) lost some of its parts."""
    gaps = [f"{v}: {ctx['shim_gaps'][v]}" for v in views if (ctx.get("shim_gaps") or {}).get(v)]
    return "; ".join(gaps) or None


SHIM_INLINE_ROWS = 5000


_SHIM_TYPES = {0: "NUMBER(38, {scale})", 1: "FLOAT", 2: "VARCHAR", 3: "DATE", 6: "TIMESTAMP_LTZ",
               7: "TIMESTAMP_LTZ", 8: "TIMESTAMP_LTZ", 13: "BOOLEAN"}


def _value_literal(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, (dt.datetime, dt.date)):
        return "'" + value.isoformat() + "'"
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, (int, float)) or type(value).__name__ == "Decimal":
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def shim_rows_sql(cur, sfqid: str) -> str:
    """How the checks read a shim's result: its rows as literal VALUES when it is small, else RESULT_SCAN.
    Snowflake aborts with an internal error (300010) when a statement reads table-function rows through
    a CTE used twice; literal rows avoid that."""
    scan = f"(SELECT * FROM TABLE(RESULT_SCAN({_literal(sfqid)})))"
    try:
        cur.execute(f"SELECT * FROM TABLE(RESULT_SCAN({_literal(sfqid)})) LIMIT {SHIM_INLINE_ROWS + 1}")
        rows = cur.fetchall()
        types = [_SHIM_TYPES[c.type_code].format(scale=c.scale or 0) for c in cur.description]
        names = [c.name for c in cur.description]
    except Exception:  # noqa: BLE001 -- an unknown type or a test cursor: read the result as is
        return scan
    if len(rows) > SHIM_INLINE_ROWS:
        return scan
    if not rows:
        return "(SELECT " + ", ".join(f'CAST(NULL AS {t}) AS "{n}"' for t, n in zip(types, names)) + " WHERE FALSE)"
    cols = ", ".join(f'CAST(column{i + 1} AS {t}) AS "{n}"' for i, (t, n) in enumerate(zip(types, names)))
    values = ", ".join("(" + ", ".join(_value_literal(v) for v in row) + ")" for row in rows)
    return f"(SELECT {cols} FROM VALUES {values})"


def query_feed_gap(ctx: dict) -> str | None:
    """The note a feed-reading fallback adds when some slices failed."""
    missing = ctx.get("query_feed_missing") or 0
    if not missing or not ctx.get("query_feed_ids"):
        return None
    return (f"{missing * 6} of the last 168 hours are missing (a six-hour slice of the query history "
            f"failed or timed out: {ctx.get('query_feed_error')})")


def normalise(table: pa.Table, renames: dict[str, str] | None = None) -> pa.Table:
    """Lower-case names (Snowflake upper-cases them) and turn NUMBER into int64/float64."""
    renames = renames or {}
    cols, names = [], []
    for field in table.schema:
        col = table.column(field.name)
        if pa.types.is_decimal(field.type):
            col = pc.cast(col, pa.int64() if field.type.scale == 0 else pa.float64())
        cols.append(col)
        names.append(renames.get(field.name.lower(), field.name.lower()))
    return pa.Table.from_arrays(cols, names=names)


def rate_sheet_sql(account_locator: str, as_of: dt.date) -> str:
    """The contract's latest USD rate per credit (warehouse compute) and per AI credit from the rate
    sheet: exact, where the invoice view's daily amounts are rounded to cents."""
    return f"""
SELECT kind AS usage_kind, MAX_BY(effective_rate, "DATE") AS rate
FROM (
  SELECT IFF(LOWER(rating_type) = 'ai_compute' OR REGEXP_LIKE(COALESCE(service_type, ''), '(^|.*_)(AI|CORTEX|COCO|COWORK)(_.*|$)'), 'ai', 'compute') AS kind, "DATE", effective_rate
  FROM SNOWFLAKE.ORGANIZATION_USAGE.RATE_SHEET_DAILY
  WHERE account_locator = {_literal(account_locator)} AND currency = 'USD'
    AND "DATE" < CAST('{as_of.isoformat()}' AS DATE)
    AND LOWER(billing_type) = 'consumption' AND COALESCE(is_adjustment, FALSE) = FALSE
    AND (LOWER(rating_type) = 'ai_compute'
         OR (LOWER(rating_type) = 'compute' AND (service_type = 'WAREHOUSE_METERING'
                                                  OR REGEXP_LIKE(COALESCE(service_type, ''), '(^|.*_)(AI|CORTEX|COCO|COWORK)(_.*|$)'))))
)
GROUP BY kind
"""


def short(exc: Exception, limit: int = 160) -> str:
    return " ".join(str(exc).split())[:limit]


def error_code(exc: Exception) -> str | None:
    """The Snowflake error number (or SQLSTATE) on a connector exception, for the report."""
    code = getattr(exc, "errno", None) or getattr(exc, "sqlstate", None)
    return str(code) if code else None


def not_assessed_rows(table: pa.Table) -> int:
    """Rows whose status column reads NOT_ASSESSED (the check could not look, which is not clean)."""
    if "status" not in table.column_names:
        return 0
    return sum(1 for v in table.column("status").to_pylist() if str(v or "").upper() == "NOT_ASSESSED")


def row_cap(params: dict, max_rows: int | None, default: int) -> int:
    """Rows kept per check and window: --max-rows when given, else the check's own :row_cap, else the default."""
    return int(max_rows or params.get("row_cap") or default)


QUERY_FEED_SCANS = "__IS_QUERY_HISTORY_SCANS__"
QUERY_FEED_SLICES = 28  # six-hour slices over the 7 days QUERY_HISTORY keeps


# What one call of an `each:` shim is made for, listed with SHOW.
SHIM_ITEM_KINDS = {"database": "database", "warehouse": "warehouse", "role": "role",
                   "database_role": "database role", "policy": "policy"}


SHIM_SHOW_CHUNK = 50  # reads of SHOW results joined into one statement
SHIM_UNION_CHUNK = 100  # results joined per statement when one shim ran in parts


def run_query_feed(cur, ctx: dict, queries: Path, render: Callable[[str], str],
                   check: Callable[[str], None]) -> None:
    """Read the fallbacks' INFORMATION_SCHEMA query history once, as 28 six-hour slices run at once, and
    keep their query ids in ctx, so each fallback check reads them with RESULT_SCAN. A slice that fails
    or times out drops only its six hours; the checks that read the feed say how many are missing.
    render fills a statement for 7 days (each runner has its own); check refuses anything but a read."""
    started = time.monotonic()
    text = (queries / "common" / "is_query_history_feed.sql").read_text(encoding="utf-8")
    # One fixed end for every slice; the oldest starts 5 minutes inside the 7-day limit when it runs.
    base = "'" + dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S") + "'::TIMESTAMP_LTZ"
    sqls = []
    for i in range(QUERY_FEED_SLICES):
        start = f"DATEADD(hour, -{6 * (i + 1)}, {base})"
        if i == QUERY_FEED_SLICES - 1:
            start = f"GREATEST({start}, DATEADD(minute, -10075, CURRENT_TIMESTAMP()))"
        end = base if i == 0 else f"DATEADD(hour, -{6 * i}, {base})"
        sql = render(text.replace("__SLICE_START__", start).replace("__SLICE_END__", end))
        check(sql)
        sqls.append(sql)
    try:
        results = run_all(cur, sqls, "query history for the INFORMATION_SCHEMA fallbacks")
    except Exception as exc:  # noqa: BLE001 -- the fallback checks then read "role can't see" with this reason
        results = [(None, short(exc, 200))] * QUERY_FEED_SLICES
    ids = [i for i, _ in results if i]
    errors = [e for _, e in results if e]
    ctx["query_feed_ids"] = ids
    ctx["query_feed_missing"] = len(errors)
    if errors:
        ctx["query_feed_error"] = errors[0]
        print(f"warning: {len(errors)} of {QUERY_FEED_SLICES} six-hour slices of the INFORMATION_SCHEMA query "
              f"history failed: {errors[0]}", file=sys.stderr)
    print(f"query history for the INFORMATION_SCHEMA fallbacks: {len(ids)} of {QUERY_FEED_SLICES} six-hour "
          f"slices, {time.monotonic() - started:.1f}s", flush=True)


# Large views a check can read from one saved result: the view and the time column it is cut on. A
# statement that reads QUERY_TEXT stays on the view, so no saved result ever holds query text.
SHARED_VIEWS = {"SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY": "query_start_time",
                "SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY": "start_time"}
SHARED_TIERS = (30, 90)  # smaller results cut from the first one, when it reads at least twice as far back
# where one read of a view ends: its WHERE stops at the next FROM, GROUP BY, QUALIFY, UNION or closing line
_VIEW_END = re.compile(r"\bFROM\b|\bGROUP\s+BY\b|\bQUALIFY\b|\bUNION\b|\n\)", re.IGNORECASE)
_DAYS_BACK_RE = re.compile(r"DATEADD\(\s*'?(day|week|month|hour)'?\s*,\s*-\s*([0-9+\-*\s]+?)\s*,", re.IGNORECASE)
_PER_DAY = {"day": 1.0, "week": 7.0, "month": 31.0, "hour": 1 / 24}


def days_needed(sql: str) -> int | None:
    """How many days back a rendered statement reads: the furthest DATEADD back it holds. None when it
    holds none (it may read every row)."""
    need = None
    for unit, expr in _DAYS_BACK_RE.findall(sql):
        if not re.fullmatch(r"[0-9+\-*\s]+", expr):
            return None
        days = eval(expr, {"__builtins__": {}}) * _PER_DAY[unit.lower()]  # digits and + - * only, checked above
        need = max(need or 0, int(days) + 1)
    return need


def view_days(view: str, sql: str) -> int | None:
    """How many days back a statement reads this view: the furthest DATEADD in the WHERE after each FROM of
    it, not elsewhere (a year of metering in the same statement says nothing about it). None when one read
    of it has no date bound that can be told: it then reads the view itself."""
    body = re.sub(r"--[^\n]*", "", sql)  # a header comment names the view too
    need = 0
    for m in re.finditer(re.escape(view), body, re.IGNORECASE):
        days = days_needed(_VIEW_END.split(body[m.end():], maxsplit=1)[0])
        if days is None:
            return None
        need = max(need, days)
    return need or None


def _shareable(view: str, sql: str) -> bool:
    up = sql.upper()
    return view in up and not (view.endswith("QUERY_HISTORY") and "QUERY_TEXT" in up)


def shared_needs(sqls, cap: int) -> dict[str, int]:
    """Per shared view, the most days any of these rendered statements reads from it, at most cap (the
    export's window): one check reading a year must not make every check wait on a year. A statement that
    reads further back, or has no date bound, reads the view itself."""
    out: dict[str, int] = {}
    for sql in sqls:
        for view in SHARED_VIEWS:
            days = view_days(view, sql) if _shareable(view, sql) else None
            if days is not None and days <= cap:
                out[view] = max(out.get(view, 0), days)
    return out


def run_shared_reads(cur, ctx: dict, needs: dict[str, int], render: Callable[[str], str],
                     check: Callable[[str], None]) -> None:
    """Read each view once for the days the checks need, then cut SHARED_TIERS from that result, not
    from the view, and keep each result's query id in ctx["shared"][view] as (days, id). A check reads
    the smallest that covers it (shared_swap). The views are read at the same time, then all their cuts.
    When a view's first read fails, its checks read the view."""
    ctx["shared"] = {}
    started, views = time.monotonic(), list(needs)
    since = lambda view, n: f"{SHARED_VIEWS[view]} >= DATEADD(day, -{n}, __AS_OF_DATE__)"  # noqa: E731
    base_sqls = [render(f"SELECT {'* EXCLUDE (query_text)' if v.endswith('QUERY_HISTORY') else '*'} FROM {v} WHERE {since(v, needs[v])}")
                 for v in views]
    for x in base_sqls:
        check(x)
    bases = dict(zip(views, run_all(cur, base_sqls, "ACCESS_HISTORY and QUERY_HISTORY, read once")))
    for view, (base_id, err) in bases.items():
        if not base_id:
            print(f"warning: the shared {view.rsplit('.', 1)[1]} read failed, so its checks read the view: {err}", file=sys.stderr)
    # a cut pays only when it is much smaller than the first read: 30 days out of 31 saves nothing
    cuts = [(v, n) for v in views if bases[v][0] for n in SHARED_TIERS if 2 * n <= needs[v]]
    cut_sqls = [render(f"SELECT * FROM TABLE(RESULT_SCAN('{bases[v][0]}')) WHERE {since(v, n)}") for v, n in cuts]
    for x in cut_sqls:
        check(x)
    cut_ids = run_all(cur, cut_sqls, "smaller cuts") if cut_sqls else []
    for view in views:
        if not bases[view][0]:
            continue
        tiers = [(n, i) for (v, n), (i, _) in zip(cuts, cut_ids) if v == view and i]
        ctx["shared"][view] = sorted(tiers) + [(needs[view], bases[view][0])]
        print(f"{view.rsplit('.', 1)[1]} read once for {needs[view]} days, {('cut to ' + ', '.join(str(n) for n, _ in tiers) + ' days') if tiers else 'no smaller cut'}, "
              f"{time.monotonic() - started:.1f}s", flush=True)


def shared_swap(sql: str, ctx: dict) -> str:
    """Point each shared view the statement reads at the smallest saved result that covers its days. A
    statement that reads further back than the first read, or whose days cannot be read, stays on the view."""
    for view, feed in (ctx.get("shared") or {}).items():
        if not _shareable(view, sql):
            continue
        need = view_days(view, sql)
        if need is None:
            continue
        qid = next((i for n, i in feed if n >= need), None)
        if qid:
            sql = re.sub(re.escape(view), f"(SELECT * FROM TABLE(RESULT_SCAN('{qid}')))", sql, flags=re.IGNORECASE)
    return sql


def run_shims(cur, ctx: dict, views: list[str], shims: dict[str, tuple[dict, str]],
              render: Callable[[str], str], check: Callable[[str], None]) -> None:
    """Run each shim the fallbacks need once, all at once, and keep its query id in ctx["shim_ids"], so
    every fallback reads it instead of calling the table functions again. A shim with `each:` runs once
    per database, warehouse, role or policy (after its `show:` statement when it has one), and the parts
    are joined; a part that fails drops only that object, and ctx["shim_gaps"] says how many. A shim
    that needs a privilege the role lacks is not run; a failure is kept and named by each check."""
    for key in ("shim_ids", "shim_errors", "shim_gaps", "shim_sql"):
        ctx.setdefault(key, {})
    started = time.monotonic()
    plans: dict[str, tuple[dict, str, list]] = {}
    for view in views:
        head, body = shims[view]
        why = fallback_blocked(head, ctx)
        if why:
            ctx["shim_errors"][view] = why  # each check that needs it names the missing privilege
            continue
        try:
            items: list = [None]
            if head.get("each"):
                items = [(k, parts) for k in (x.strip() for x in head["each"].split(","))
                         for parts in shim_items(cur, k, ctx)]
            plans[view] = (head, body, items)
        except Exception as exc:  # noqa: BLE001 -- the listing failing reads as the role gap
            ctx["shim_errors"][view] = short(exc, 200)
    if not plans:
        return
    # 1. The SHOW statements, all at once.
    show_jobs = [(view, i, _item_sql(head["show"], *item) if item else head["show"])
                 for view, (head, _b, items) in plans.items() if head.get("show") for i, item in enumerate(items)]
    for *_, sql in show_jobs:
        check(sql)
    show_ids = dict(zip([(v, i) for v, i, _ in show_jobs],
                        run_all(cur, [s for *_, s in show_jobs], "SHOW for the INFORMATION_SCHEMA stand-ins")))
    # 2. The bodies: one statement per object, or one per chunk of SHOW reads.
    jobs: list[tuple[str, str, int]] = []
    failed: dict[str, list[str]] = {}
    lost: dict[str, int] = {}
    for view, (head, body, items) in plans.items():
        parts = []
        for i, item in enumerate(items):
            sql = _item_sql(body, *item) if item else body
            if head.get("show"):
                sfqid, err = show_ids[(view, i)]
                if not sfqid:
                    failed.setdefault(view, []).append(err or "failed")
                    lost[view] = lost.get(view, 0) + 1
                    continue
                sql = sql.replace("__SHOW__", f"TABLE(RESULT_SCAN({_literal(sfqid)}))")
            try:
                sql = render(sql)
                check(sql)
            except Exception as exc:  # noqa: BLE001 -- e.g. the query feed it reads did not run
                failed.setdefault(view, []).append(short(exc, 200))
                lost[view] = lost.get(view, 0) + 1
                continue
            parts.append(sql)
        if head.get("show"):
            jobs += [(view, " UNION ALL ".join(f"SELECT * FROM ({p})" for p in parts[k:k + SHIM_SHOW_CHUNK]),
                      len(parts[k:k + SHIM_SHOW_CHUNK])) for k in range(0, len(parts), SHIM_SHOW_CHUNK)]
        else:
            jobs += [(view, p, 1) for p in parts]
    results = run_all(cur, [sql for _, sql, _n in jobs], "INFORMATION_SCHEMA stand-ins for the fallbacks") if jobs else []
    ids: dict[str, list[str]] = {view: [] for view in plans}
    for (view, _sql, n), (sfqid, err) in zip(jobs, results):
        if sfqid:
            ids[view].append(sfqid)
        else:
            failed.setdefault(view, []).append(err or "failed")
            lost[view] = lost.get(view, 0) + n
    # 3. Join the parts of each shim, a hundred results a statement, until one is left.
    while any(len(v) > 1 for v in ids.values()):
        joins = [(view, " UNION ALL ".join(f"SELECT * FROM TABLE(RESULT_SCAN({_literal(i)}))"
                                             for i in v[k:k + SHIM_UNION_CHUNK]))
                 for view, v in ids.items() if len(v) > 1 for k in range(0, len(v), SHIM_UNION_CHUNK)]
        for view in {v for v, _ in joins}:
            ids[view] = []
        for (view, _sql), (sfqid, err) in zip(joins, run_all(cur, [s for _, s in joins], "joining the stand-ins")):
            if sfqid:
                ids[view].append(sfqid)
            else:
                ids[view] = [None]  # a join failing loses the whole shim
                failed.setdefault(view, []).append(err or "failed")
        for view in [v for v, x in ids.items() if None in x]:
            ids[view] = []
    for view, (head, _b, items) in plans.items():
        errs = failed.get(view) or []
        if ids[view]:
            ctx["shim_ids"][view] = ids[view][0]
            ctx["shim_sql"][view] = shim_rows_sql(cur, ids[view][0])
        elif items == [] and head.get("columns"):
            ctx["shim_ids"][view] = "empty"
            ctx["shim_sql"][view] = "(" + _empty_sql(head["columns"]) + ")"
        else:
            ctx["shim_errors"][view] = errs[0] if errs else "nothing to read"
            print(f"warning: the INFORMATION_SCHEMA stand-in for {view} failed: {ctx['shim_errors'][view]}",
                  file=sys.stderr)
            continue
        if lost.get(view) and head.get("each"):
            kinds = " or ".join(SHIM_ITEM_KINDS.get(k.strip(), k.strip()) for k in head["each"].split(","))
            ctx["shim_gaps"][view] = f"{lost[view]} of {len(items)} ({kinds}) could not be read: {errs[0]}"
    print(f"INFORMATION_SCHEMA stand-ins: {len(ctx['shim_ids'])} of {len(views)} ran, "
          f"{time.monotonic() - started:.1f}s", flush=True)


# Standard credits per hour by QUERY_HISTORY's WAREHOUSE_SIZE (upper case, dashes and spaces dropped).
_SIZE_CREDITS = {"XSMALL": 1, "SMALL": 2, "MEDIUM": 4, "LARGE": 8, "XLARGE": 16, "XXLARGE": 32,
                 "2XLARGE": 32, "X2LARGE": 32, "XXXLARGE": 64, "3XLARGE": 64, "X3LARGE": 64,
                 "4XLARGE": 128, "X4LARGE": 128, "5XLARGE": 256, "X5LARGE": 256, "6XLARGE": 512, "X6LARGE": 512}
RUN_COST_LIMIT = 10000  # QUERY_HISTORY_BY_USER's most rows
_SNOWPARK_RATE = {"MEMORY_1X_X86": 1.1, "MEMORY_16X": 1.5, "MEMORY_16X_X86": 1.5625, "MEMORY_64X": 1.875,
                  "MEMORY_64X_X86": 2.0}


def rate_multiplier(wtype, constraint, generation, interactive, cloud) -> float | None:
    """A warehouse's rate against a Gen1 standard one of the same size, as app/queries/common/warehouse_config.sql
    reads it (Service Consumption Table 1(b)-1(d)); None for an adaptive warehouse, which has no fixed rate."""
    t, c = str(wtype or "").upper(), str(constraint or "").upper()
    if t == "ADAPTIVE":
        return None
    if t == "SNOWPARK-OPTIMIZED":
        return _SNOWPARK_RATE.get(c or "MEMORY_16X", 1.0)  # MEMORY_16X is the documented default
    if t == "INTERACTIVE" or str(interactive).lower() in ("true", "y"):
        return 0.6
    if c == "STANDARD_GEN_2" or str(generation) == "2":
        return 1.25 if str(cloud).upper() == "AZURE" else 1.35
    return 1.0


def _warehouse_kinds(cur) -> dict:
    """{name: (type, resource_constraint, generation, is_interactive)} from SHOW WAREHOUSES; {} when it fails.
    Query history has the type but not the generation or resource constraint."""
    try:
        cur.execute("SHOW WAREHOUSES")
        cols = [str(d[0]).lower() for d in cur.description]
        rows = [dict(zip(cols, r)) for r in cur.fetchall()]
    except Exception:  # noqa: BLE001 -- without it the rate falls back to the type from query history
        return {}
    return {r.get("name"): (r.get("type"), r.get("resource_constraint"), r.get("generation"), r.get("is_interactive"))
            for r in rows}


def _busy_seconds(spans: list) -> float:
    """Seconds covered by the union of (start, end) spans: statements running side by side count once."""
    total, end = 0.0, None
    for s, e in sorted(spans):
        if end is None or s > end:
            total += (e - s).total_seconds()
            end = e
        elif e > end:
            total += (e - end).total_seconds()
            end = e
    return total


def run_cost(cur, db: str | None, since: dt.datetime, query_tag: str, session_ids: list, cloud=None) -> dict:
    """This run's own statements, read at the end from INFORMATION_SCHEMA, which has no lag (ACCOUNT_USAGE
    has up to 45 min, so cost_audit_self_usage never sees the run in progress). Never fails the export."""
    if not db:
        return {"error": "no database to call INFORMATION_SCHEMA from"}
    ids = [int(i) for i in session_ids if i is not None]
    sql = ("SELECT warehouse_name, warehouse_size, warehouse_type, cluster_number, start_time, end_time, "
           "credits_used_cloud_services "
           f"FROM TABLE({_ident(db)}.INFORMATION_SCHEMA.QUERY_HISTORY_BY_USER("
           f"END_TIME_RANGE_START => TO_TIMESTAMP_LTZ({_literal(since.strftime('%Y-%m-%d %H:%M:%S +0000'))}), "
           f"RESULT_LIMIT => {RUN_COST_LIMIT})) WHERE query_tag = {_literal(query_tag)}"
           + (f" AND session_id IN ({', '.join(map(str, ids))})" if ids else ""))
    spans: dict = {}
    count: dict = {}
    types: dict = {}
    cs_credits = 0.0
    try:
        cur.execute(sql)
        rows = cur.fetchall()
        for wh, size, wtype, cluster, start, end, cs in rows:
            cs_credits += float(cs or 0)
            if wh and start and end:
                spans.setdefault((wh, size or "", cluster), []).append((start, end))
                count[wh] = count.get(wh, 0) + 1
                types[wh] = wtype
    except Exception as exc:  # noqa: BLE001 -- the run's cost is a note, never a failed export
        return {"error": short(exc, 200)}
    kinds = _warehouse_kinds(cur) if spans else {}
    warehouses: dict = {}
    for (wh, size, _), sp in spans.items():
        secs = _busy_seconds(sp)
        kind = kinds.get(wh)
        mult = rate_multiplier(*(kind or (types.get(wh), None, None, None)), cloud)
        base = _SIZE_CREDITS.get(re.sub(r"[-\s]", "", str(size)).upper())
        rate = None if base is None or mult is None else base * mult
        w = warehouses.setdefault(wh, {"warehouse": wh, "size": size, "type": (kind or (types.get(wh),))[0],
                                       "rate_multiplier": mult,
                                       "rate_basis": "SHOW WAREHOUSES" if kind else "query history type only",
                                       "statements": count[wh], "busy_s": 0.0, "est_credits": 0.0})
        w["busy_s"] = round(w["busy_s"] + secs, 1)
        w["est_credits"] = None if rate is None or w["est_credits"] is None else w["est_credits"] + secs / 3600 * rate
    for w in warehouses.values():
        w["est_credits"] = None if w["est_credits"] is None else round(w["est_credits"], 4)
    return {"statements": len(rows), "at_limit": len(rows) >= RUN_COST_LIMIT, "sessions": len(ids),
            "no_warehouse": len(rows) - sum(count.values()), "cloud_services_credits": round(cs_credits, 4),
            "warehouses": sorted(warehouses.values(), key=lambda w: -w["busy_s"])}


def run_cost_lines(cost: dict | None, credit_price: float | None) -> list[str]:
    """report.md: what this run itself cost, from run_cost()."""
    lines = ["", "### This run's own cost", ""]
    if not cost:
        return lines + ["not read (an older export)"]
    if cost.get("error"):
        return lines + [f"could not read INFORMATION_SCHEMA.QUERY_HISTORY_BY_USER: {cost['error']}"]
    whs = cost.get("warehouses") or []
    credits = [w["est_credits"] for w in whs]
    total = None if None in credits else sum(credits)
    usd = f" = ${total * credit_price:,.2f}" if total is not None and credit_price is not None else ""
    lines += [f"statements: {'at least ' if cost.get('at_limit') else ''}{cost['statements']} in "
              f"{cost.get('sessions') or '?'} sessions ({cost.get('no_warehouse', 0)} ran without a warehouse)",
              "warehouse: " + (f"~{total:.2f} credits{usd}" if total is not None else "a size or type without a known rate")
              + " (busy time x the warehouse's rate for its size, generation and type; others on the same "
              "warehouse make it lower, the idle time before auto-suspend higher)",
              f"cloud services: {cost.get('cloud_services_credits', 0):.4f} credits before the 10% adjustment "
              "(usually billed at $0)"]
    if whs:
        lines += ["", "| warehouse | size | rate | statements | busy | est. credits |", "|---|---|---|---|---|---|"]
        lines += [f"| {w['warehouse']} | {w['size']} | "
                  f"{'-' if w.get('rate_multiplier') is None else 'x' + format(w['rate_multiplier'], 'g')}"
                  f"{'' if w.get('rate_basis', 'SHOW WAREHOUSES') == 'SHOW WAREHOUSES' else ' (type only)'} | "
                  f"{w['statements']} | {w['busy_s'] / 60:.1f} min | "
                  f"{'-' if w['est_credits'] is None else format(w['est_credits'], '.2f')} |" for w in whs]
    return lines
# ---- end of shared ----


def load_shims(queries: Path) -> dict[str, tuple[dict, str]]:
    """{VIEW: (header, body)} for every queries/shims/*.sql file: an ACCOUNT_USAGE view rebuilt from
    INFORMATION_SCHEMA table functions."""
    out = {}
    for p in sorted((queries / "shims").glob("*.sql")):
        text = p.read_text(encoding="utf-8")
        head = {}
        for line in text.splitlines():
            if line.startswith("-- ") and ":" in line:
                key, _, value = line[3:].partition(":")
                head.setdefault(key.strip(), value.strip())
        body = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("--")).strip()
        out[p.stem.upper()] = (head, body)
    return out


# The access log reads as far back as the rest of the export: its look-back is the export window.
LOOKBACK_FOLLOWS_WINDOW = {"sf_use_access_log", "sf_use_access_hours"}


def with_window(qid: str, params: dict, windows: int) -> dict:
    return {**params, "lookback_days": int(windows)} if qid in LOOKBACK_FOLLOWS_WINDOW else params


def render(text: str, *, days: int, params: dict, ctx: dict) -> str:
    """Fill :params and the __PLACEHOLDERS__ into one runnable statement."""
    values = dict(params, period_days=days)
    sql = _PARAM_RE.sub(lambda m: _literal(values[m.group(1)]) if m.group(1) in values else m.group(0), text)
    for key, value in {
        "__AS_OF_DATE__": f"CAST('{ctx['as_of_date']}' AS DATE)",
        # Today, when the export keeps its partial day: a period comparison leaves it out on both sides.
        "__PARTIAL_DAY__": f"CAST('{ctx['partial_day']}' AS DATE)" if ctx.get("partial_day") else "CAST(NULL AS DATE)",
        "__ACCOUNT_ID__": _literal(ctx["account_id"]),
        "__CLOUD__": _literal(ctx["cloud"]),
        "__CREDIT_PRICE__": _literal(ctx.get("credit_price_usd")),
        "__AI_CREDIT_PRICE__": _literal(ctx.get("ai_credit_price_usd")),
        "__INFO_SCHEMA__": '"' + str(ctx.get("info_schema_db") or "").replace('"', '""') + '".INFORMATION_SCHEMA',
        "__STORAGE_PRICE_TB_MONTH__": _literal(ctx.get("storage_price_usd_tb_month")),
        # the egress check's defaults when the context has none
        "__TRANSFER_SAME_CLOUD_USD_TB__": _literal(ctx.get("transfer_same_cloud_usd_tb") or 20),
        "__TRANSFER_OTHER_CLOUD_USD_TB__": _literal(ctx.get("transfer_other_cloud_usd_tb") or 90),
        # Task health checks leave out Snowflake's own tasks (SNOWFLAKE database).
        "__WITH_SNOWFLAKE_TASKS__": _literal(bool(ctx.get("include_snowflake_tasks", False))),
    }.items():
        sql = sql.replace(key, value)
    if QUERY_FEED_SCANS in sql:
        # The fallback's shared query feed ran before the checks, in slices; read them all.
        if not ctx.get("query_feed_ids"):
            raise StopExport("the INFORMATION_SCHEMA query history did not run: "
                             + str(ctx.get("query_feed_error") or "not started"))
        sql = sql.replace(QUERY_FEED_SCANS, " UNION ALL ".join(
            f"SELECT * FROM TABLE(RESULT_SCAN({_literal(i)}))" for i in ctx["query_feed_ids"]))
    for view in shims_in(sql):
        # A shim ran once before the checks; read its result.
        if not (ctx.get("shim_ids") or {}).get(view):
            raise StopExport(f"the INFORMATION_SCHEMA stand-in for {view} did not run: "
                             + str((ctx.get("shim_errors") or {}).get(view) or "not started"))
        sql = sql.replace(f"__SHIM_{view}__", (ctx.get("shim_sql") or {}).get(view)
                          or f"(SELECT * FROM TABLE(RESULT_SCAN({_literal(ctx['shim_ids'][view])})))")
    leftover = _PARAM_RE.findall(_COMMENT_RE.sub("", sql))
    if leftover:
        raise StopExport(f"unresolved parameter(s): {sorted(set(leftover))}")
    return shared_swap(apply_sources(sql, _SOURCES).strip().rstrip(";"), ctx)


def assert_read_only(sql: str) -> None:
    """Refuse anything but one SELECT, WITH or SHOW statement."""
    body = _COMMENT_RE.sub("", sql).strip().rstrip(";")
    unquoted = re.sub(r"'(?:[^']|'')*'", "''", body)
    if not _READ_ONLY_RE.match(body) or ";" in unquoted:
        raise StopExport("refusing a statement that is not a single SELECT, WITH or SHOW")


def window_plan(days: int) -> list:
    """Each window label with the days it can use, e.g. 30 -> [(7,7),(30,30),(90,30)]."""
    return [(w, min(w, days)) for w in WINDOW_LABELS]


def single_window_plan(days: int) -> list:
    """Only the labels the asked days fill, e.g. 30 -> [(30,30),(90,30)]: one run per check."""
    return [(w, d) for w, d in window_plan(days) if d == days]


def window_sources(plan: list) -> list:
    """One (label, days) per distinct days value, at the smallest label that has it."""
    first: dict = {}
    for label, days in plan:
        first.setdefault(days, label)
    return [(label, days) for days, label in first.items()]


def window_aliases(plan: list) -> dict:
    source = {days: label for label, days in window_sources(plan)}
    return {label: source[days] for label, days in plan if source[days] != label}


# ---- talking to Snowflake ------------------------------------------------------------------


def load_env() -> dict:
    env = {k: v for k, v in os.environ.items() if k in ENV_VARS}
    dotenv = HERE / ".env"
    if dotenv.exists():
        for raw in dotenv.read_text(encoding="utf-8-sig").splitlines():
            key, sep, value = raw.strip().removeprefix("export ").partition("=")
            if sep and key.strip() in ENV_VARS and not env.get(key.strip()):
                env[key.strip()] = value.strip().strip("'\"")
    missing = [k for k in ("SNOWFLAKE_ACCOUNT", "SNOWFLAKE_USER") if not env.get(k)]
    if missing:
        raise StopExport("missing " + ", ".join(missing) + " (environment or .env next to this script)")
    return env


def connect(timeout_s: int, query_tag: str):
    import snowflake.connector

    env = load_env()
    kwargs = {
        # host: a PrivateLink address, where a network policy blocks the public one
        "account": env["SNOWFLAKE_ACCOUNT"], "host": env.get("SNOWFLAKE_HOST"), "user": env["SNOWFLAKE_USER"],
        "role": env.get("SNOWFLAKE_ROLE"), "warehouse": env.get("SNOWFLAKE_WAREHOUSE"),
        "session_parameters": {"TIMEZONE": "UTC", "QUERY_TAG": query_tag,
                               "STATEMENT_TIMEOUT_IN_SECONDS": int(timeout_s)},
    }
    if env.get("SNOWFLAKE_PRIVATE_KEY_FILE"):
        kwargs["private_key_file"] = env["SNOWFLAKE_PRIVATE_KEY_FILE"]
        if env.get("SNOWFLAKE_PRIVATE_KEY_PASSPHRASE"):
            kwargs["private_key_file_pwd"] = env["SNOWFLAKE_PRIVATE_KEY_PASSPHRASE"]
    elif env.get("SNOWFLAKE_PASSWORD"):
        kwargs["password"] = env["SNOWFLAKE_PASSWORD"]
    else:
        kwargs["authenticator"] = env.get("SNOWFLAKE_AUTHENTICATOR", "externalbrowser")
        # Reuses one browser sign-in across sessions and runs, where the account allows it (ALLOW_ID_TOKEN).
        kwargs["client_store_temporary_credential"] = True
    return snowflake.connector.connect(**{k: v for k, v in kwargs.items() if v is not None})


def run_show(cur, sql: str) -> None:
    """A SHOW that a check then reads with RESULT_SCAN; never fetched here."""
    assert_read_only(sql)
    cur.execute(sql)


def run_sql(cur, sql: str, name: str = "") -> pa.Table:
    sql = apply_sources(sql, _SOURCES)
    assert_read_only(sql)
    cur.execute(sql)
    table = cur.fetch_arrow_all()
    if table is None:
        table = pa.table({d[0]: pa.array([], pa.null()) for d in cur.description or []})
    return normalise(table, UPPER_CASE_COLUMNS.get(name, {}))


def normalise_edition(value) -> str | None:
    text = re.sub(r"[\s-]+", "_", str(value or "").strip().upper())
    if text in ("VPS", "VIRTUAL_PRIVATE_SNOWFLAKE"):
        return "VIRTUAL_PRIVATE_SNOWFLAKE"
    return text if text in EDITION_RANK else None


def detect_edition(cur) -> dict:
    """The edition from ORGANIZATION_USAGE.ACCOUNTS, else "at least Enterprise" from features only it has."""
    try:
        rows = run_sql(cur, "SELECT edition FROM SNOWFLAKE.ORGANIZATION_USAGE.ACCOUNTS "
                            "WHERE account_locator = CURRENT_ACCOUNT() AND deleted_on IS NULL").to_pylist()
        edition = normalise_edition(next((r.get("edition") for r in rows if r.get("edition")), None))
        if edition:
            return {"edition": edition, "source": "organization_usage.accounts", "evidence": []}
    except Exception:  # noqa: BLE001 -- no ORGADMIN access is normal
        pass
    evidence = []
    probes = (
        ("multi-cluster warehouse", "SELECT COUNT(*) AS n FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_EVENTS_HISTORY "
                                   "WHERE cluster_number > 1 AND timestamp >= DATEADD(day, -30, CURRENT_TIMESTAMP())"),
        ("masking policy", "SELECT COUNT(*) AS n FROM SNOWFLAKE.ACCOUNT_USAGE.MASKING_POLICIES WHERE deleted IS NULL"),
        ("time travel above 1 day", "SELECT COUNT(*) AS n FROM SNOWFLAKE.ACCOUNT_USAGE.TABLES "
                                    "WHERE retention_time > 1 AND deleted IS NULL"),
    )
    for name, sql in probes:
        try:
            if next(iter(run_sql(cur, sql).to_pylist()[0].values()), 0):
                evidence.append(name)
        except Exception:  # noqa: BLE001 -- a probe the role cannot read proves nothing
            continue
    if evidence:
        return {"edition": "ENTERPRISE", "source": "feature_evidence", "evidence": evidence}
    return {"edition": None, "source": None, "evidence": []}


def storage_rate_sql(account_locator: str, as_of: dt.date) -> str:
    """USD per TB-month of storage: the invoice's storage dollars over the TB actually stored on the same
    days (ORGANIZATION_USAGE.STORAGE_DAILY_HISTORY, in bytes). The invoice view's own storage USAGE unit is not documented (TB per
    day or a share of a TB-month), so it is never used; times 30 on it read 30 times too high."""
    end, start = f"CAST('{as_of.isoformat()}' AS DATE)", f"DATEADD(day, -90, CAST('{as_of.isoformat()}' AS DATE))"
    return f"""
WITH c AS (
  SELECT usage_date, SUM(usage_in_currency) AS usd
  FROM SNOWFLAKE.ORGANIZATION_USAGE.USAGE_IN_CURRENCY_DAILY
  WHERE account_locator = {_literal(account_locator)} AND currency = 'USD'
    AND LOWER(rating_type) = 'storage' AND LOWER(billing_type) = 'consumption'
    AND COALESCE(is_adjustment, FALSE) = FALSE AND COALESCE(LOWER(balance_source), '') <> 'overage'
    AND usage_date >= {start} AND usage_date < {end}
  GROUP BY 1
),
s AS (
  -- the org view the bill is made from: the same account and bytes (reader accounts too) as the $ above
  SELECT usage_date, SUM(average_bytes) / POWER(1024, 4) AS tb
  FROM SNOWFLAKE.ORGANIZATION_USAGE.STORAGE_DAILY_HISTORY
  WHERE account_locator = {_literal(account_locator)} AND service_type IN ('STORAGE', 'STORAGE_READER')
    AND usage_date >= {start} AND usage_date < {end}
  GROUP BY 1
)
SELECT SUM(c.usd) / NULLIF(SUM(s.tb), 0) * {DAYS_PER_MONTH} AS rate, COUNT(*) AS days
FROM c JOIN s ON s.usage_date = c.usage_date
"""


def org_rate_sql(account_locator: str, as_of: dt.date) -> str:
    """Effective USD per credit, per AI credit and per TB-day over 90 days of priced consumption
    (no overage or fees). The view stores rating and billing types in upper case."""
    day = as_of.isoformat()
    return f"""
-- AI service types billed as rating_type compute are AI credits too, at the contract's credit rate
SELECT CASE LOWER(rating_type) WHEN 'ai_compute' THEN 'ai'
         WHEN 'compute' THEN IFF(REGEXP_LIKE(COALESCE(service_type, ''), '(^|.*_)(AI|CORTEX|COCO|COWORK)(_.*|$)'), 'ai', 'compute')
         ELSE LOWER(rating_type) END AS usage_kind,
       SUM(usage_in_currency) / NULLIF(SUM(usage), 0) AS rate,
       SUM(usage) AS usage, COUNT(DISTINCT usage_date) AS days
FROM SNOWFLAKE.ORGANIZATION_USAGE.USAGE_IN_CURRENCY_DAILY
WHERE account_locator = {_literal(account_locator)} AND currency = 'USD'
  AND usage_date >= DATEADD(day, -90, CAST('{day}' AS DATE)) AND usage_date < CAST('{day}' AS DATE)
  AND LOWER(rating_type) IN ('compute', 'storage', 'ai_compute') AND LOWER(billing_type) = 'consumption'
  AND COALESCE(is_adjustment, FALSE) = FALSE
  AND COALESCE(LOWER(balance_source), '') <> 'overage'
GROUP BY 1
"""


def account_context(cur, *, as_of: dt.date, credit_price, storage_price, ai_credit_price=None,
                    defaults: dict | None = None) -> dict:
    """Account, cloud, and the prices: each is the command line, else the invoice view, else the kit's
    defaults, else unpriced."""
    defaults = defaults or {}
    row = run_sql(cur, "SELECT CURRENT_ACCOUNT() AS a, CURRENT_REGION() AS r, "
                       "CURRENT_ACCOUNT_NAME() AS n, CURRENT_ORGANIZATION_NAME() AS o").to_pylist()[0]
    region = (row.get("r") or "").upper()
    cloud = next((c for c in ("AWS", "AZURE", "GCP") if region.rsplit(".", 1)[-1].startswith(c)), None)
    prices = {"credit": [credit_price, "cli" if credit_price is not None else None],
              "storage": [storage_price, "cli" if storage_price is not None else None],
              "ai": [ai_credit_price, "cli" if ai_credit_price is not None else None]}
    by_type: dict = {}
    sheet: dict = {}
    storage_rate = None
    if any(v[0] is None for v in prices.values()):
        try:
            rates = run_sql(cur, org_rate_sql(row["a"], as_of)).to_pylist()
        except Exception as exc:  # noqa: BLE001 -- no ORGADMIN access is normal
            print(f"note: no org billing access ({short(exc, 120)}); using the kit's default prices", file=sys.stderr)
            rates = []
        by_type = {r.get("usage_kind"): r for r in rates if r.get("rate") is not None}
        try:
            sheet = {r.get("usage_kind"): r for r in run_sql(cur, rate_sheet_sql(row["a"], as_of)).to_pylist()
                     if r.get("rate") is not None}
        except Exception:  # noqa: BLE001 -- the rate sheet is optional; the invoice average stands
            sheet = {}
        try:
            found_rate = run_sql(cur, storage_rate_sql(row["a"], as_of)).to_pylist()[0]
            storage_rate = found_rate if found_rate.get("rate") is not None else None
        except Exception:  # noqa: BLE001 -- no stored-bytes view: storage falls back to the settings price
            storage_rate = None
    invoice = {"credit": "compute", "storage": "storage", "ai": "ai"}
    default = {"credit": "credit_price_usd", "storage": "storage_price_usd_tb_month", "ai": "ai_credit_price_usd"}
    for key, slot in prices.items():
        if slot[0] is not None:
            continue
        found = by_type.get(invoice[key]) if key != "storage" else storage_rate
        if key != "storage" and sheet.get(invoice[key]) is not None:
            slot[:] = [float(sheet[invoice[key]]["rate"]), "rate_sheet_daily"]
        elif found is not None:
            rate = float(found["rate"])
            slot[:] = [rate, "usage_in_currency_daily"]
        elif defaults.get(default[key]):
            slot[:] = [float(defaults[default[key]]), "settings"]
    # list storage is about $20-40 per TB-month; far outside that, a unit was misread somewhere
    if prices["storage"][0] is not None and not 5 <= prices["storage"][0] <= 100:
        print(f"note: storage price {prices['storage'][0]:.2f} USD per TB-month ({prices['storage'][1]}) is far from "
              "the usual 20-40; check it, or pass --storage-price", file=sys.stderr)
    return {"account_id": row["a"], "account_name": row.get("n") or row["a"], "true_account_name": row.get("n"),
            "organization_name": row.get("o"), "region": region, "cloud": cloud, "as_of_date": as_of.isoformat(),
            "credit_price_usd": prices["credit"][0], "price_source": prices["credit"][1],
            "storage_price_usd_tb_month": prices["storage"][0], "storage_price_source": prices["storage"][1],
            "ai_credit_price_usd": prices["ai"][0], "ai_price_source": prices["ai"][1],
            "rate_basis": {k: {"days": v.get("days"), "usage": v.get("usage")} for k, v in by_type.items()} or None}


def probe_visibility(cur, checks: dict, *, as_of: dt.date) -> dict:
    """Which views and SHOW commands the role can read (LIMIT 0), and warehouses SHOW leaves out."""
    views = sorted({src for c in checks.values() for src in c["sources"] if src.split(".")[0] in VIEW_SCHEMAS})
    shows = sorted({stmt for c in checks.values() for stmt in c["pre"]})
    out = {"probed": len(views) + len(shows), "unreadable": {}, "failed_pre": {}, "warehouses": None}
    for src in views:
        try:
            cur.execute(apply_sources(f"SELECT 1 FROM SNOWFLAKE.{src} LIMIT 0", _SOURCES))
        except Exception as exc:  # noqa: BLE001 -- any error means the check cannot read it
            code = error_code(exc)
            out["unreadable"][src] = f"{short(exc)} (error {code})" if code else short(exc)
    for stmt in shows:
        try:
            run_show(cur, stmt)
        except Exception as exc:  # noqa: BLE001
            out["failed_pre"][stmt] = short(exc)
    if not any("SHOW WAREHOUSES" in s.upper() for s in out["failed_pre"]) and \
            "ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY" not in out["unreadable"]:
        try:
            run_show(cur, "SHOW WAREHOUSES")
            row = run_sql(cur, f"""
SELECT COUNT(DISTINCT m.warehouse_name) AS metered,
       COUNT(DISTINCT IFF(s."name" IS NULL, m.warehouse_name, NULL)) AS missing_from_show
FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY m
LEFT JOIN TABLE(RESULT_SCAN(LAST_QUERY_ID())) s ON s."name" = m.warehouse_name
WHERE m.start_time >= DATEADD(day, -30, CAST('{as_of.isoformat()}' AS DATE))
  AND m.start_time < CAST('{as_of.isoformat()}' AS DATE)
  AND m.warehouse_name <> 'CLOUD_SERVICES_ONLY'""").to_pylist()[0]
            out["warehouses"] = {"metered": row["metered"], "missing_from_show": row["missing_from_show"]}
        except Exception as exc:  # noqa: BLE001 -- advice only
            print(f"note: warehouse visibility probe failed ({short(exc, 100)})", file=sys.stderr)
    return out


# ---- the export ----------------------------------------------------------------------------


def blank_unflagged_waste(table: pa.Table) -> pa.Table:
    """NULL the waste and saving $ on rows that are not WARN or CRITICAL, so sums count flagged rows only."""
    if "status" not in table.column_names:
        return table
    flagged = [str(v or "").upper() in ("WARN", "CRITICAL") for v in table.column("status").to_pylist()]
    for name in table.column_names:
        if _WASTE_COLUMN_RE.search(name):
            idx = table.column_names.index(name)
            values = [v if keep else None for v, keep in zip(table.column(name).to_pylist(), flagged)]
            table = table.set_column(idx, name, pa.array(values, type=table.schema.field(name).type))
    return table


def _labelled(table: pa.Table, label: int) -> pa.Table:
    if "window_days" in table.column_names:
        idx = table.column_names.index("window_days")
        table = table.set_column(idx, "window_days", pa.array([label] * table.num_rows, pa.int32()))
    return table


def run_windows(cur, name: str, text: str, *, labels_days, params, pre, ctx, max_rows, check: bool):
    """One check or tag source over its windows, each cut at max_rows; returns the rows and the cut windows."""
    tables, truncated = [], []
    for label, days in labels_days:
        for stmt in pre:
            run_show(cur, stmt)
        sql = render(text, days=days, params=params, ctx=ctx)
        table = run_sql(cur, f"{sql}\nLIMIT {int(max_rows) + 1}", name)
        if table.num_rows > max_rows:
            table, truncated = table.slice(0, max_rows), truncated + [label]
        table = _labelled(table, label)
        tables.append(blank_unflagged_waste(table) if check else table)
    return pa.concat_tables(tables, promote_options="permissive"), truncated


def is_access_error(exc: Exception) -> bool:
    """The same no-access rule as app/core/reasons.py: the role can't read it, not a fault or a timeout."""
    code = str(getattr(exc, "errno", None) or getattr(exc, "sqlstate", None) or "")
    return code in {"2003", "3001", "2043", "2014"} or bool(re.search(
        r"does not exist or not authorized|insufficient privileges|not authorized|access denied"
        r"|permission|forbidden|not allowed to", str(exc), re.I))


def _skipped(reason: str, cause: str, error: str, domain: str, unreadable=None) -> dict:
    return {"status": "not_assessed", "exported_rows": None, "truncated": False, "truncated_windows": [],
            "columns": None, "not_assessed_rows": None, "not_assessed_reason": reason, "cause": cause,
            "unreadable": unreadable or [], "error": error[:500], "duration_s": 0.0, "domain": domain}


def _md(text, limit: int = 120) -> str:
    s = (text or "").replace("|", "\\|").replace("\n", " ")
    return s[:limit - 3] + "..." if len(s) > limit else s


def render_report(manifest: dict) -> str:
    """report.md: failed first, then not assessed, then the rest."""
    order = {"failed": 0, "not_assessed": 1}
    entries = sorted(manifest["findings"].items(), key=lambda kv: (order.get(kv[1]["status"], 2), kv[0]))
    counts: dict = {}
    for _, f in entries:
        counts[f["status"]] = counts.get(f["status"], 0) + 1
    pricing = manifest["pricing"]
    price = (f"${pricing['credit_price_usd']:.4g} per credit ({pricing['source']})"
             if pricing.get("credit_price_usd") is not None else "no credit price: $ columns are empty")
    vis = manifest["visibility"]
    lines = ["# Snowflake export report", "",
             f"days: {manifest['days']}  as of: {manifest['as_of_date']}  exported: {manifest['as_of']}",
             f"price: {price}  edition: {manifest['edition'].get('edition') or 'unknown'}", "",
             f"**{len(entries)} checks** -- " + ", ".join(f"{k}: {v}" for k, v in sorted(counts.items())), "",
             f"role visibility: {vis['probed']} sources probed, "
             f"{len(vis['unreadable']) + len(vis['failed_pre'])} unreadable"]
    lines += [f"- cannot read {s}: {_md(m, 140)}" for s, m in vis["unreadable"].items()]
    lines += [f"- cannot run {s}: {_md(m, 140)}" for s, m in vis["failed_pre"].items()]
    if manifest.get("stopped_early"):
        lines += ["", "**The export was stopped before the end**: the checks marked not run have no data."]
    failed = [(qid, f) for qid, f in entries if f["status"] == "failed"]
    other = {**{f"tag source {k}": v for k, v in manifest["tag_sources"]["failed"].items()},
             **{f"dim {k}": v for k, v in (manifest.get("dims_failed") or {}).items()}}
    if failed or other:
        # The full error, so a syntax error or a missing table can be fixed from this file alone.
        lines += ["", f"## Errors ({len(failed)} checks, {len(other)} other)", ""]
        lines += [f"- **{qid}** [{f.get('error_code') or '-'}]: {' '.join((f.get('error') or '').split())}"
                  for qid, f in failed]
        lines += [f"- **{k}**: {' '.join((v or '').split())}" for k, v in other.items()]
    # Where the time went: the slowest checks and the timeouts are the ones to rewrite or skip first.
    ran = sorted(((q, f.get("duration_s") or 0.0, f) for q, f in entries if f.get("duration_s")), key=lambda r: -r[1])
    check_s = sum(s for _, s, _ in ran) or 1.0
    timeouts = sorted(q for q, f in entries if f.get("error_code") == "000630" or "timeout" in (f.get("error") or "").lower())
    wall = (manifest.get("timings") or {}).get("wall_s")
    lines += ["", "## Timings", "",
              (f"wall: {wall / 60:.1f} min  " if wall else "") + f"check time: {check_s / 60:.1f} min",
              f"timed out ({manifest.get('statement_timeout_s')} s): {len(timeouts)}" + (" -- " + ", ".join(timeouts) if timeouts else ""),
              "", "| slowest checks | seconds | status | share of check time |", "|---|---|---|---|"]
    lines += [f"| {q} | {sec:.0f} | {f['status']} | {sec / check_s:.0%} |" for q, sec, f in ran[:20]]
    lines += run_cost_lines(manifest.get("run_cost"), pricing.get("credit_price_usd"))
    lines += ["", "## All checks", "", "| check | status | rows | seconds | error |", "|---|---|---|---|---|"]
    for qid, f in entries:
        lines.append(f"| {qid} | {f['status']} | {f.get('exported_rows')} | {f.get('duration_s')} | {_md(f.get('error'))} |")
    return "\n".join(lines) + "\n"


def finish_folder(work: Path, out_dir: Path) -> None:
    """Moves the finished export into place. On Windows an antivirus or indexer scan of the files just
    written can refuse the rename for a few seconds: retry, then copy, so a finished export is never lost."""
    for _ in range(10):
        try:
            os.rename(work, out_dir)
            return
        except PermissionError:
            time.sleep(2)
    shutil.copytree(work, out_dir)
    shutil.rmtree(work, ignore_errors=True)


# --area names, and the check domain each one runs
AREAS = {"cost": "cost", "compute": "compute", "performance": "performance", "pipelines": "jobs_pipelines",
         "storage": "storage", "ai": "serving_ai", "governance": "governance_access"}


def run_export(out_dir: Path, *, windows: int = 30, max_rows: int | None = None, credit_price=None,
               storage_price=None, ai_credit_price=None, use_fallbacks: bool = False, only=None, include_today: bool | None = None, timeout_s: int = 300,
               connect_fn=None, now: dt.datetime | None = None, queries: Path = QUERIES,
               mask=None, mask_salt: str | None = None, sources=None, all_windows: bool = False,
               deep: bool = False, lite: bool = False, areas=None, access_history: str = "direct") -> dict:
    """Run every check, tag source and dim into out_dir; one failure is recorded and the rest go on.
    `mask` lists the kinds of names to replace with tokens before the manifest and report are written.
    `sources` maps SNOWFLAKE views or schemas to your copies ({"ACCOUNT_USAGE": "MY_DB.AU_COPY"})."""
    global _SOURCES
    run_started = time.monotonic()
    try:
        mask = parse_kinds(mask)
        _SOURCES = parse_sources(sources)
    except ValueError as exc:
        raise StopExport(str(exc)) from exc
    if _SOURCES:
        print("reading from your copies: " + ", ".join(f"SNOWFLAKE.{k} -> {v}" for k, v in _SOURCES.items()),
              file=sys.stderr)
    index = json.loads((queries / "index.json").read_text(encoding="utf-8"))
    defaults = index["defaults"]
    default_rows = int(defaults["max_rows"])
    include_today = defaults["include_today"] if include_today is None else include_today
    now = now or dt.datetime.now(dt.timezone.utc)
    # The first day left out: tomorrow when today's partial day is kept, else the day after the last full one.
    as_of = (now + dt.timedelta(days=1) if include_today else now - dt.timedelta(hours=LAG_HOURS)).date()
    checks = index["checks"]
    if only:
        unknown = sorted(set(only) - set(checks))
        if unknown:
            raise StopExport(f"no check called: {unknown}")
        checks = {q: checks[q] for q in only}
    areas = [a.strip().lower() for x in (areas or []) for a in str(x).split(",") if a.strip()]
    unknown = sorted(set(areas) - set(AREAS))
    if unknown:
        raise StopExport(f"no area called {', '.join(unknown)}; the areas are {', '.join(AREAS)}")
    if areas:
        checks = {q: m for q, m in checks.items() if m["domain"] in {AREAS[a] for a in areas}}
    lite = bool(lite) and not only
    skip_deep = (not deep or lite) and not only
    plan = window_plan(int(windows)) if all_windows else single_window_plan(int(windows))
    sources = window_sources(plan)

    work = out_dir.with_name(out_dir.name + ".tmp")
    held: dict | None = {} if mask else None  # a masked export keeps its results in memory until they are masked
    if work.exists():
        shutil.rmtree(work)
    for sub in ("findings", "dims", "tags_src"):
        (work / sub).mkdir(parents=True)
    try:
        conn = (connect_fn or (lambda: connect(timeout_s, defaults["query_tag"])))()
        cur = conn.cursor()
    except StopExport:
        shutil.rmtree(work, ignore_errors=True)
        raise
    except Exception as exc:  # noqa: BLE001 -- sign-in: one line, never a traceback
        shutil.rmtree(work, ignore_errors=True)
        raise StopExport(f"could not sign in: {type(exc).__name__} {error_code(exc) or ''} {short(exc, 200)}"
                         " -- check the account, user, role, warehouse and key in .env, and that the user's"
                         " public key is set (ALTER USER ... SET RSA_PUBLIC_KEY)") from exc
    try:
        try:
            ctx = account_context(cur, as_of=as_of, credit_price=credit_price, storage_price=storage_price,
                                  ai_credit_price=ai_credit_price, defaults=defaults)
            ctx["partial_day"] = (as_of - dt.timedelta(days=1)).isoformat() if include_today else None
            ctx["include_snowflake_tasks"] = bool(defaults.get("include_snowflake_tasks", False))
            egress = (index["checks"].get("sf_cost_data_transfer_egress") or {}).get("params") or {}
            # the egress check's $/TB, so cost_lines prices the same bytes at the same rate
            ctx["transfer_same_cloud_usd_tb"] = egress.get("same_cloud_usd_per_tb")
            ctx["transfer_other_cloud_usd_tb"] = egress.get("other_cloud_usd_per_tb")
        except Exception as exc:  # noqa: BLE001
            raise StopExport(f"the session cannot run a query (check SNOWFLAKE_WAREHOUSE and the role): "
                             f"{short(exc, 200)}") from exc
        visibility = probe_visibility(cur, checks, as_of=as_of)
        edition = detect_edition(cur)
        known = normalise_edition(edition["edition"])
        below_enterprise = known is not None and EDITION_RANK[known] < EDITION_RANK["ENTERPRISE"]
        ctx["info_schema_db"] = info_schema_db(cur) if any(m.get("fallback") for m in checks.values()) else None
        ctx["monitor_usage"] = has_monitor_usage(cur, ctx) if ctx["info_schema_db"] else False
        ctx["account_privileges"] = account_privileges(cur) if ctx["info_schema_db"] else set()
        to_run = [m["fallback"] for m in checks.values() if m.get("fallback")
                  and (use_fallbacks or any(src in visibility["unreadable"] for src in m["sources"]))]
        def render7(sql: str) -> str:
            return render(sql, days=7, params={}, ctx=ctx)

        if ctx["info_schema_db"] and any(fb.get("query_feed") for fb in to_run):
            run_query_feed(cur, ctx, queries, render7, assert_read_only)
        if ctx["info_schema_db"]:
            run_shims(cur, ctx, sorted({v for fb in to_run for v in fb.get("shims") or []}), load_shims(queries),
                      render7, assert_read_only)
        # "shared": ACCESS_HISTORY and QUERY_HISTORY are each read once, as far back as the checks need, and
        # every check reads that result; "direct" reads the views.
        if access_history == "shared" and checks:
            def as_run():
                for q, m in checks.items():
                    if (lite and not m.get("lite")) or (skip_deep and not m.get("lite") and m.get("tier") == "deep"):
                        continue
                    text = (queries / "checks" / f"{q}.sql").read_text(encoding="utf-8")
                    for w, d in (sources if m["windowed"] else [(0, int(windows))]):
                        try:
                            yield render(text, days=max(int(w), int(d)), params=with_window(q, m["params"], windows), ctx=ctx)
                        except Exception:  # noqa: BLE001 -- a check that cannot render fails on its own run
                            continue
            run_shared_reads(cur, ctx, shared_needs(as_run()), render7, assert_read_only)
        findings: dict = {}
        stopped = False
        for i, (qid, meta) in enumerate(checks.items(), start=1):
            if stopped:
                findings[qid] = {"status": "failed", "exported_rows": None, "truncated": False,
                                 "truncated_windows": [], "columns": None, "not_assessed_rows": None,
                                 "error": "not run: the export was stopped before this check",
                                 "duration_s": 0.0, "domain": meta["domain"]}
                continue
            started = time.monotonic()
            blocked = [s for s in meta["sources"] if s in visibility["unreadable"]]
            blocked += [s for s in meta["pre"] if s in visibility["failed_pre"]]
            if lite and not meta.get("lite"):
                # left out of a lite export on purpose
                findings[qid] = _skipped("lite_check", "lite_check",
                                         "lite_check: not in a lite export; this export ran with --lite", meta["domain"])
            elif skip_deep and not meta.get("lite") and meta.get("tier") == "deep":
                # left out of a standard export on purpose: role hierarchy, tags, lineage, who reads what
                findings[qid] = _skipped("deep_check", "deep_check",
                                         "deep_check: a deep check; this export ran with --standard", meta["domain"])
            elif below_enterprise and meta["needs_enterprise"]:
                findings[qid] = _skipped("edition_too_low", "edition_too_low",
                                         f"edition_too_low: needs Enterprise Edition or higher; this account is "
                                         f"{edition['edition']}", meta["domain"])
            elif (blocked or use_fallbacks) and meta.get("fallback") and ctx.get("info_schema_db"):
                # The role cannot read ACCOUNT_USAGE here: read the same check from INFORMATION_SCHEMA.
                fb = meta["fallback"]
                head = {"needs": fb.get("needs") or "", "reads": fb.get("reads")}
                note = fb.get("note")
                feed_gap = query_feed_gap(ctx) if fb.get("query_feed") else None
                if feed_gap:
                    note = f"{note}; {feed_gap}"
                gaps = shim_gap_note(fb.get("shims") or [], ctx)
                if gaps:
                    note = f"{note}; {gaps}"
                try:
                    blocked_why = fallback_blocked(head, ctx)
                    if blocked_why:
                        raise StopExport(blocked_why)
                    text = (queries / "fallback" / f"{qid}.sql").read_text(encoding="utf-8")
                    cap = row_cap(meta["params"], max_rows, default_rows)
                    table, truncated = run_windows(
                        cur, qid, text, labels_days=sources if meta["windowed"] else [(0, int(windows))],
                        params=with_window(qid, meta["params"], windows), pre=fb["pre"], ctx=ctx, max_rows=cap, check=True)
                    save_table(table, work / "findings" / f"{qid}.parquet", held)
                    entry = {"status": "ok" if table.num_rows else "empty", "exported_rows": table.num_rows,
                             "truncated": bool(truncated), "truncated_windows": truncated, "max_rows": cap,
                             "columns": table.column_names, "not_assessed_rows": not_assessed_rows(table),
                             "error": None}
                except KeyboardInterrupt:
                    # Ctrl+C: keep what ran, mark the rest not run, and still write the report.
                    stopped = True
                    print("stopped: writing the report for the checks that ran", file=sys.stderr)
                    entry = {"status": "failed", "exported_rows": None, "truncated": False,
                             "truncated_windows": [], "columns": None, "not_assessed_rows": None,
                             "error": "not run: the export was stopped during this check"}
                except Exception as exc:  # noqa: BLE001 -- the fallback failing: the role gap, or a real failure
                    why = fallback_blocked(head, ctx)
                    if why or "role_cannot_see" in str(exc) or is_access_error(exc):
                        entry = _skipped("role_cannot_see", "no_access", why or
                                         f"role_cannot_see; the INFORMATION_SCHEMA fallback failed too: {short(exc, 300)}",
                                         meta["domain"], blocked)
                    else:  # a timeout or a fault: the loader classifies the error text
                        entry = {"status": "failed", "exported_rows": None, "truncated": False,
                                 "truncated_windows": [], "columns": None, "not_assessed_rows": None,
                                 "error": f"the INFORMATION_SCHEMA fallback failed: {short(exc, 300)}"}
                entry.update({"source": "information_schema", "source_reads": fb.get("reads"),
                              "source_note": note, "unreadable": blocked,
                              "duration_s": round(time.monotonic() - started, 3), "domain": meta["domain"]})
                findings[qid] = entry
            elif blocked:
                why = {**visibility["unreadable"], **visibility["failed_pre"]}
                findings[qid] = _skipped("role_cannot_see", "no_access", "role_cannot_see: " + "; ".join(
                    f"{s}: {why.get(s, 'unreadable')}" for s in blocked), meta["domain"], blocked)
            else:
                try:
                    text = (queries / "checks" / f"{qid}.sql").read_text(encoding="utf-8")
                    cap = row_cap(meta["params"], max_rows, default_rows)
                    table, truncated = run_windows(
                        cur, qid, text, labels_days=sources if meta["windowed"] else [(0, int(windows))],
                        params=with_window(qid, meta["params"], windows), pre=meta["pre"], ctx=ctx, max_rows=cap, check=True)
                    save_table(table, work / "findings" / f"{qid}.parquet", held)
                    findings[qid] = {"status": "ok" if table.num_rows else "empty", "exported_rows": table.num_rows,
                                     "truncated": bool(truncated), "truncated_windows": truncated, "max_rows": cap,
                                     "columns": table.column_names, "not_assessed_rows": not_assessed_rows(table),
                                     "error": None}
                except KeyboardInterrupt:
                    # Ctrl+C: keep what ran, mark the rest not run, and still write the report.
                    stopped = True
                    print("stopped: writing the report for the checks that ran", file=sys.stderr)
                    findings[qid] = {"status": "failed", "exported_rows": None, "truncated": False,
                                     "truncated_windows": [], "columns": None, "not_assessed_rows": None,
                                     "error": "not run: the export was stopped during this check"}
                except Exception as exc:  # noqa: BLE001 -- one check's failure must not stop the rest
                    # No cause here: the app's loader classifies the error text itself.
                    findings[qid] = {"status": "failed", "exported_rows": None, "truncated": False,
                                     "truncated_windows": [], "columns": None, "not_assessed_rows": None,
                                     "error": f"{type(exc).__name__}: {exc}"[:500], "error_code": error_code(exc)}
                findings[qid]["duration_s"] = round(time.monotonic() - started, 3)
                findings[qid]["domain"] = meta["domain"]
            f = findings[qid]
            detail = (f"failed [{f.get('error_code') or '-'}]" if f["status"] == "failed"
                      else f"not assessed ({f.get('not_assessed_reason')})" if f["status"] == "not_assessed"
                      else f"{f['status']}, {f['exported_rows']} rows")
            print(f"[{i}/{len(checks)}] {qid}: {detail}, {f['duration_s']}s", flush=True)

        tags_ok, tags_failed, tags_cut, dims_ok, dims_failed = [], {}, [], [], {}
        for name, windowed in ({} if stopped else index["tag_sources"]).items():
            try:
                text = (queries / "tag_sources" / f"{name}.sql").read_text(encoding="utf-8")
                table, cut = run_windows(cur, name, text, labels_days=sources if windowed else [(0, int(windows))],
                                         params={}, pre=[], ctx=ctx, max_rows=max_rows or default_rows, check=False)
                save_table(table, work / "tags_src" / f"{name}.parquet", held)
                tags_ok.append(name)
                if cut:
                    tags_cut.append(name)
                    print(f"warning: tag source {name} was cut at {max_rows or default_rows} rows; spend by tag can read low", file=sys.stderr)
            except KeyboardInterrupt:
                stopped = True
                break
            except Exception as exc:  # noqa: BLE001 -- a missing source only leaves the tag pages empty
                tags_failed[name] = str(exc)[:300]
                print(f"warning: tag source {name} failed: {short(exc, 200)}", file=sys.stderr)
        for name in index["dims"]:
            if stopped:
                break
            try:
                text = (queries / "dims" / f"{name}.sql").read_text(encoding="utf-8")
                save_table(run_sql(cur, render(text, days=int(windows), params={}, ctx=ctx)),
                               work / "dims" / f"{name}.parquet", held)
                dims_ok.append(name)
            except KeyboardInterrupt:
                stopped = True
                break
            except Exception as exc:  # noqa: BLE001 -- the app falls back to a stub
                dims_failed[name] = str(exc)[:300]
                print(f"warning: dim {name} failed: {short(exc, 200)}", file=sys.stderr)
        # Last, so it sees every statement of this run: INFORMATION_SCHEMA has no lag.
        cost = None if stopped else run_cost(cur, ctx.get("info_schema_db") or info_schema_db(cur), now,
                                             defaults["query_tag"], [getattr(conn, "session_id", None)],
                                             ctx.get("cloud"))
    finally:
        try:
            conn.close()
        except Exception:  # noqa: BLE001 -- a dropped connection must not lose the results
            pass

    manifest = {
        "tool": "run_export.py", "tool_version": TOOL_VERSION, "git_commit": None, "queries_sha256": index.get("queries_sha256"),
        "as_of": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "as_of_date": as_of.isoformat(),
        "includes_today": bool(include_today), "mode": "query",
        "last_complete_day": ((now - dt.timedelta(hours=LAG_HOURS)).date() - dt.timedelta(days=1)).isoformat(),
        "export_date": now.date().isoformat(), "lag_hours": LAG_HOURS, "visibility": visibility,
        "sources": _SOURCES or {},
        "edition": edition, "statement_timeout_s": int(timeout_s), "deep": not skip_deep, "lite": lite, "areas": areas,
        "monitor_usage": ctx.get("monitor_usage"),
        "manage_grants": bool({"ACCOUNTADMIN", "MANAGE GRANTS"} & (ctx.get("account_privileges") or set())),
        "windows": [w for w, _ in plan], "window_coverage": {str(w): d for w, d in plan},
        "window_aliases": {str(a): str(s) for a, s in window_aliases(plan).items()}, "days": int(windows),
        "account": {"id": ctx["account_id"], "name": ctx["account_name"], "account_name": ctx["true_account_name"],
                    "organization_name": ctx["organization_name"], "cloud": ctx["cloud"], "region": ctx["region"]},
        "pricing": {"source": ctx["price_source"], "credit_price_usd": ctx["credit_price_usd"],
                    "storage_price_usd_tb_month": ctx["storage_price_usd_tb_month"],
                    "storage_source": ctx["storage_price_source"],
                    "ai_credit_price_usd": ctx["ai_credit_price_usd"], "ai_source": ctx["ai_price_source"],
                    "rate_basis": ctx["rate_basis"]},
        "max_rows": max_rows or default_rows, "masked": mask, "include_snowflake_tasks": bool(ctx.get("include_snowflake_tasks")),
        "findings": dict(sorted(findings.items())),
        "dims": {"available": dims_ok}, "dims_failed": dims_failed, "stopped_early": stopped,
        "tag_sources": {"available": tags_ok, "failed": tags_failed, "truncated": tags_cut},
        "run_cost": cost,
        "timings": {"workers": 1, "wall_s": round(time.monotonic() - run_started, 1)},
    }
    manifest = mask_folder(work, mask, mask_salt, manifest, held)
    (work / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (work / "report.md").write_text(render_report(manifest), encoding="utf-8")
    if out_dir.exists():
        shutil.rmtree(out_dir)
    finish_folder(work, out_dir)
    return manifest


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Run the Snowflake audit SQL and write parquet files.")
    p.add_argument("--out", type=Path, default=Path("sf-audit-out"), help="output folder (default sf-audit-out)")
    p.add_argument("--windows", type=int, default=30, help="days of history, run once (default 30)")
    p.add_argument("--all-windows", action="store_true", help="also run the shorter windows (7 and 30 days): slower")
    p.add_argument("--deep", action="store_true", default=True, help="run the deep checks too: role hierarchy, tags and sensitive data, lineage, who reads what (the default)")
    p.add_argument("--standard", dest="deep", action="store_false", help="leave the deep checks out (role hierarchy, tags and sensitive data, lineage, who reads what): faster on a large account")
    p.add_argument("--access-history", choices=["direct", "shared"], default="direct",
                   help="direct: each check reads ACCESS_HISTORY and QUERY_HISTORY (the default); shared: read each once, "
                        "then each check reads that result. Run both ways once to see which is faster on the account")
    p.add_argument("--lite", action="store_true", help="only the lite checks: cost, waste, performance, storage, pipelines, AI and basic audit; the fastest")
    p.add_argument("--area", action="append", metavar="AREAS", help="run just these areas, comma-separated: " + ", ".join(AREAS))
    p.add_argument("--credit-price", type=float, help="USD per credit, when the org billing view is not readable")
    p.add_argument("--ai-credit-price", type=float, help="USD per AI credit (Cortex, Copilot), same")
    p.add_argument("--use-fallbacks", action="store_true",
                   help="read the checks that have one from INFORMATION_SCHEMA even when ACCOUNT_USAGE is readable")
    p.add_argument("--storage-price", type=float, help="USD per TB-month of storage")
    p.add_argument("--only", nargs="+", help="run just these check ids")
    p.add_argument("--max-rows", type=int, help="rows kept per check and window (default: each check's own cap, else 50,000)")
    p.add_argument("--statement-timeout", type=int, default=300, metavar="SECONDS",
                   help="cancel any one statement after this long (default %(default)s)")
    p.add_argument("--no-zip", action="store_true", help="skip writing <out>.zip")
    p.add_argument("--mask", metavar="KINDS", help="replace these kinds of names with tokens, comma-separated: "
                   + ", ".join(MASK_KINDS) + " or all")
    p.add_argument("--mask-salt", metavar="TEXT", help="salt for the tokens, to keep them the same across runs")
    p.add_argument("--source", action="append", default=[], metavar="VIEW=COPY",
                   help="read a SNOWFLAKE view or schema from your copy, e.g. ACCOUNT_USAGE=MY_DB.AU_COPY "
                        "or ACCOUNT_USAGE.QUERY_HISTORY=MY_DB.AU_COPY.QH (repeat for more)")
    args = p.parse_args(argv)
    bad = [x for x in args.source if "=" not in x]
    if bad:
        print(f"error: --source needs VIEW=COPY, not {bad[0]!r}", file=sys.stderr)
        return 1
    try:
        manifest = run_export(args.out, windows=args.windows, max_rows=args.max_rows,
                              credit_price=args.credit_price, storage_price=args.storage_price,
                              ai_credit_price=args.ai_credit_price, use_fallbacks=args.use_fallbacks,
                              only=args.only, timeout_s=max(args.statement_timeout, 1),
                              mask=args.mask, mask_salt=args.mask_salt, all_windows=args.all_windows, deep=args.deep,
                              lite=args.lite, areas=args.area, access_history=args.access_history, sources=dict(x.split("=", 1) for x in args.source))
    except StopExport as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    counts: dict = {}
    for f in manifest["findings"].values():
        counts[f["status"]] = counts.get(f["status"], 0) + 1
    print(f"wrote {args.out}: " + ", ".join(f"{n} {s}" for s, n in sorted(counts.items())))
    if manifest["pricing"]["credit_price_usd"] is None:
        print("note: no credit price, so $ columns are empty; run again with --credit-price", file=sys.stderr)
    if not args.no_zip:
        zipped = shutil.make_archive(str(args.out), "zip", root_dir=args.out.parent, base_dir=args.out.name)
        print(f"send back: {zipped}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
