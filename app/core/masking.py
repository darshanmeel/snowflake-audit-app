"""Mask chosen kinds of names in an export, at export time, so the files never hold the real ones.

Off by default. tools/export_results.py (--mask, or privacy.mask_fields for Refresh) and the export
kit keep the results in memory until mask_folder() writes them masked, then write the manifest and report.
This file uses only the standard library and pyarrow: tools/make_export_kit.py copies it into the
kit's single run_export.py.

Kinds: user, warehouse, database, schema, object (tables, views, stages, pipes, streams, dynamic
tables, functions, procedures, alerts, notebooks), role, task, account, domain (the company name from
email addresses wherever it stands, URLs, host names, storage paths), ip, tag (tag and query-tag values;
the keys stay) and other (policies, integrations, shares, pools, services, agents, budgets, comments).
With user, every email address and the last names in them are masked in any text.

- A name becomes the same token everywhere in the export (checks, dims, tag sources, manifest), so
  joins, name (id) labels and per-name totals still work. A user keeps the app's identity format
  "<8 hex> <first 2 chars>***"; every other kind reads "<prefix>_<8 hex>", e.g. wh_3f2a9c1b.
- Names are matched without case (Snowflake folds unquoted names to upper case).
- A full name (DB.SCHEMA.TABLE, a task's full name) is masked part by part.
- Every other text cell (reasons, notes, error text, JSON) gets the same replacement wherever a known
  name appears as a whole word, so a name cannot leak through free text.
- The hash is salted: a random salt per export unless one is given, so a common name such as
  COMPUTE_WH cannot be looked up from its token. The salt is never written anywhere.
- System names are never masked: the SNOWFLAKE database, INFORMATION_SCHEMA, the system roles and
  placeholders such as "(warehouse idle)".
"""
from __future__ import annotations

import hashlib
import json
import re
import secrets
from pathlib import Path

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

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
