"""Demo area: shapes a large real export showed that the demo account lacked. Names are made up.

- Copies: CORE.PROJECT_TASKS and its staging table exist in SHOP_P, SHOP_Q and SHOP_D. Only the SHOP_P copy is
  loaded in the window and read by a view (REPORTING.SALES.V_TASK_UPDATES); the other two have no links.
- Names: 110-character full names, lower-case and spaced table names, two views that differ only by case.
- A view created again: VIEWS keeps the old row as live, and only the new one is read.
- Object kinds: stages, tasks, streams, functions and external tables in the dependencies; workspaces, semantic
  views, notebooks, directory and event tables in the access history; agents, MCP servers, workspaces, compute
  pools and file formats in the grants, and account privileges on PUBLIC.
- Procedure calls: priced whole, priced inside another call, and one nothing was attributed to.
- Queries: COMMIT, LIST_FILES, DESCRIBE, GET_FILES, SHOW and GRANT, some of them failed.
- People: a SNOWFLAKE_SERVICE user, people with no email, sign-ins by OAuth, ID token and key pair.
- Databases of type APPLICATION and PERSONAL DATABASE.
"""
from __future__ import annotations

import datetime as dt

OWNER, USER, ROLE = "DATA_ADMIN", "SVC_ETL", "ETL_ROLE"
WH = dict(warehouse_id=1003, warehouse_name="WH_BI")
COPIES = ("SHOP_P", "SHOP_Q", "SHOP_D")
LONG_DB = "SHOP_REGIONAL_DISTRIBUTION_AND_FULFILMENT_HISTORY"
LONG_VIEW = "V_MONTHLY_DISTRIBUTION_CENTRE_REPLENISHMENT_FORECAST_VS_ACTUAL"
CALLS = 12                                     # LOAD_TASKS calls; the newest is unpriced


class _R:
    def __init__(self, b):
        self.b, self.w, self.n, self.ids = b, b.w, 0, 990000

    def id(self) -> int:
        self.ids += 1
        return self.ids

    def db(self, name: str, kind: str = "STANDARD") -> None:
        self.w.dbs[name] = self.id()
        self.b.au("DATABASES", database_id=self.w.dbs[name], database_name=name, database_owner=OWNER, is_transient="NO",
                  type=kind, retention_time=1, created=self.b.ts(300, 9), last_altered=self.b.ts(2, 9), owner_role_type="ROLE")

    def schema(self, db: str, name: str) -> None:
        i = self.w.schema_id[(db, name)] = self.id()
        self.b.au("SCHEMATA", schema_id=i, schema_name=name, catalog_id=self.w.dbs[db], catalog_name=db, schema_owner=OWNER,
                  retention_time=1, is_transient="NO", is_managed_access="NO", created=self.b.ts(300, 9),
                  last_altered=self.b.ts(300, 9), schema_type="STANDARD", owner_role_type="ROLE")

    def at(self, db: str, sch: str, name: str) -> dict:
        return dict(table_name=name, table_schema_id=self.w.schema_id[(db, sch)], table_schema=sch,
                    table_catalog_id=self.w.dbs[db], table_catalog=db)

    def table(self, db: str, sch: str, name: str, kind: str = "BASE TABLE") -> dict:
        i, at = self.id(), self.at(db, sch, name)
        self.b.au("TABLES", table_id=i, table_owner=OWNER, table_type=kind, is_transient="NO", auto_clustering_on="NO",
                  row_count=40_000, bytes=25_000_000, retention_time=1, created=self.b.ts(200, 9), last_altered=self.b.ts(1, 4),
                  last_ddl=self.b.ts(200, 9), last_ddl_by=OWNER, is_iceberg="NO", is_dynamic="NO", is_hybrid="NO", **at)
        if kind == "BASE TABLE":
            self.b.au("TABLE_STORAGE_METRICS", id=i, clone_group_id=i, is_transient="NO", active_bytes=25_000_000,
                      time_travel_bytes=1_000_000, failsafe_bytes=2_000_000, retained_for_clone_bytes=0, deleted=False,
                      table_created=self.b.ts(200, 9), schema_created=self.b.ts(300, 9), catalog_created=self.b.ts(300, 9), **at)
        return self.obj("Table" if kind == "BASE TABLE" else "External table", db, sch, name, i)

    def view(self, db: str, sch: str, name: str, created: int = 180) -> dict:
        i = self.id()
        self.b.au("VIEWS", table_id=i, table_owner=OWNER, is_secure="NO", created=self.b.ts(created, 9), last_altered=self.b.ts(created, 9),
                  last_ddl=self.b.ts(created, 9), last_ddl_by=OWNER, owner_role_type="ROLE", **self.at(db, sch, name))
        return self.obj("View", db, sch, name, i)

    def obj(self, domain: str, db: str, sch: str, name: str, i: int | None = None) -> dict:
        return {"objectDomain": domain, "objectName": f"{db}.{sch}.{name}", "objectId": i or self.id(),
                "columns": [{"columnId": 1, "columnName": "ID"}]}

    def needs(self, src: dict, dst: dict) -> None:
        """dst is built on src."""
        (sd, ss, sn), (td, ts, tn) = src["objectName"].split(".", 2), dst["objectName"].split(".", 2)
        self.b.au("OBJECT_DEPENDENCIES", referenced_database=sd, referenced_schema=ss, referenced_object_name=sn,
                  referenced_object_id=src["objectId"], referenced_object_domain=src["objectDomain"].upper(),
                  referencing_database=td, referencing_schema=ts, referencing_object_name=tn,
                  referencing_object_id=dst["objectId"], referencing_object_domain=dst["objectDomain"].upper(),
                  dependency_type="BY_NAME")

    def query(self, kind: str, at: dt.datetime, ms: int = 900, error: tuple | None = None, user: str = USER, role: str = ROLE,
              parent: str | None = None, root: str | None = None, credits: float | None = None, **access) -> str:
        self.n += 1
        qid, h = f"01real-{self.n:05d}", f"realh{kind.lower()}"
        end = at + dt.timedelta(milliseconds=ms)
        self.b.au("QUERY_HISTORY", query_id=qid, user_name=user, role_name=role, session_id=99001, query_type=kind,
                  execution_status="FAIL" if error else "SUCCESS", error_code=error and error[0], error_message=error and error[1],
                  start_time=at, end_time=end, execution_time=0 if error else ms, total_elapsed_time=ms, compilation_time=0,
                  query_hash=h, query_parameterized_hash=h, **WH)
        if not error:
            self.b.au("ACCESS_HISTORY", query_id=qid, query_start_time=at, user_name=user, parent_query_id=parent,
                      root_query_id=root, **{"direct_objects_accessed": [], "base_objects_accessed": [], "objects_modified": [],
                                             "policies_referenced": [], **access})
        if credits is not None:
            self.b.au("QUERY_ATTRIBUTION_HISTORY", query_id=qid, parent_query_id=parent, root_query_id=root or qid, query_hash=h,
                      query_parameterized_hash=h, user_name=user, start_time=at, end_time=end,
                      credits_attributed_compute=credits, **WH)
        return qid


def add(b) -> None:
    r = _R(b)
    raw, core = _copies(r)
    _names(r)
    _kinds(r, core)
    _calls(r, raw, core)
    _queries(r)
    _grants(r)
    _people(r)
    _hub(r, core)
    _chains(r)
    r.db("SHOP_MONITORING_APP", "APPLICATION")
    r.db("USER$ANALYST_CARA", "PERSONAL DATABASE")


def _copies(r: _R) -> tuple:
    out = {}
    for db in COPIES:
        r.db(db)
        for sch in ("CORE", "STAGING"):
            r.schema(db, sch)
        out[db] = (r.table(db, "STAGING", "PROJECT_TASKS_RAW"), r.table(db, "CORE", "PROJECT_TASKS"))
    r.db("REPORTING")
    r.schema("REPORTING", "SALES")
    view = r.view("REPORTING", "SALES", "V_TASK_UPDATES")
    raw, core = out["SHOP_P"]
    r.view("REPORTING", "SALES", "V_RECREATED", 200)
    again = r.view("REPORTING", "SALES", "V_RECREATED", 100)
    r.query("SELECT", r.b.ts(2, 10), direct_objects_accessed=[again], base_objects_accessed=[core])
    r.needs(core, view)
    for k in range(1, 15):
        r.query("SELECT", r.b.ts(k, 9, 30), user="ANALYST_CARA", role="ANALYST_ROLE", direct_objects_accessed=[view],
                base_objects_accessed=[core])
    return raw, core


def _hub(r: _R, core: dict) -> None:
    """A table copied into 240 tables over 3 databases and 24 schemas: lineage rolls it up by schema. Each copy
    names its column, through a view for every fifth, so column lineage has direct and through-a-view hops."""
    src = {**core, "columnName": "ID"}
    view = r.view("REPORTING", "SALES", "V_TASKS_FOR_HUB")
    for k in range(240):
        db, sch = f"HUB_{'ABC'[k % 3]}", f"FEED_{k % 24:02d}"
        if k < 24:
            r.db(db) if k < 3 else None
            r.schema(db, sch)
        t = r.table(db, sch, f"TASKS_COPY_{k:03d}")
        direct = [{"objectDomain": "View", "objectName": view["objectName"], "objectId": view["objectId"], "columnName": "ID"}] if k % 5 == 0 else [src]
        cols = [{"columnId": 1, "columnName": "ID", "directSources": direct, "baseSources": [src]}]
        r.query("INSERT", r.b.ts(1 + k % 20, 6), direct_objects_accessed=[view if k % 5 == 0 else core], base_objects_accessed=[core],
                objects_modified=[{"objectDomain": "Table", "objectName": t["objectName"], "objectId": t["objectId"], "columns": cols}])


def _chains(r: _R) -> None:
    """Two lineage shapes for picking several tables: STEP_0 .. STEP_8 in one chain (STEP_1 and STEP_7 are six levels
    apart), and SHARED_SRC feeding NEAR_TARGET in one hop and FAR_TARGET through six tables, so it is one level up from
    one and seven from the other."""
    r.db("CHAIN_DB")
    r.schema("CHAIN_DB", "FLOW")

    def copy(src: dict, dst: dict, day: int) -> None:
        cols = [{"columnId": 1, "columnName": "ID", "directSources": [{**src, "columnName": "ID"}], "baseSources": [{**src, "columnName": "ID"}]}]
        r.query("INSERT", r.b.ts(day, 5), direct_objects_accessed=[src], base_objects_accessed=[src],
                objects_modified=[{"objectDomain": "Table", "objectName": dst["objectName"], "objectId": dst["objectId"], "columns": cols}])

    steps = [r.table("CHAIN_DB", "FLOW", f"STEP_{k}") for k in range(9)]
    for k in range(8):
        copy(steps[k], steps[k + 1], 1 + k)
    # a write that also joins a lookup table: no column comes from it, a joined hop
    lookup = r.table("CHAIN_DB", "FLOW", "STEP_LOOKUP")
    r.query("INSERT", r.b.ts(2, 5), direct_objects_accessed=[steps[2], lookup], base_objects_accessed=[steps[2], lookup],
            objects_modified=[{"objectDomain": "Table", "objectName": steps[3]["objectName"], "objectId": steps[3]["objectId"],
                               "columns": [{"columnId": 1, "columnName": "ID", "directSources": [{**steps[2], "columnName": "ID"}],
                                            "baseSources": [{**steps[2], "columnName": "ID"}]}]}])
    # a monitoring tool reading Snowflake's own usage views: the access log marks it, never drops it
    usage = r.obj("View", "SNOWFLAKE", "ACCOUNT_USAGE", "QUERY_HISTORY")
    for d in (1, 2, 3):
        r.query("SELECT", r.b.ts(d, 7), user="SVC_MONITOR", direct_objects_accessed=[usage], base_objects_accessed=[usage])
    # files loaded from a stage: COPY INTO records the stage it read and no column source, an object-level hop
    landing = r.obj("Stage", "CHAIN_DB", "FLOW", "LANDING_STAGE")
    r.query("COPY", r.b.ts(1, 4), direct_objects_accessed=[landing], base_objects_accessed=[landing],
            objects_modified=[{"objectDomain": "Table", "objectName": steps[0]["objectName"], "objectId": steps[0]["objectId"],
                               "columns": [{"columnId": 1, "columnName": "ID"}]}])
    # a table dropped since: a copy into it and a view built on it still name it
    old = r.table("CHAIN_DB", "FLOW", "STEP_9_DROPPED")
    for row in r.w.rows[("account_usage", "TABLES")]:
        if row.get("table_name") == "STEP_9_DROPPED":
            row["deleted"] = r.b.ts(5, 9)
    copy(steps[8], old, 20)
    r.needs(old, r.view("CHAIN_DB", "FLOW", "V_ON_DROPPED"))
    src, near, far = (r.table("CHAIN_DB", "FLOW", n) for n in ("SHARED_SRC", "NEAR_TARGET", "FAR_TARGET"))
    copy(src, near, 2)
    # a report only one of the two feeds: not shared, so "only what they share" leaves it out
    copy(near, r.table("CHAIN_DB", "FLOW", "NEAR_REPORT"), 1)
    hops = [r.table("CHAIN_DB", "FLOW", f"FAR_HOP_{k}") for k in range(6)]
    for a, b in zip([src] + hops, hops + [far]):
        copy(a, b, 3)


def _names(r: _R) -> None:
    r.db(LONG_DB)
    r.schema(LONG_DB, "DISTRIBUTION_CENTRES")
    for name in (LONG_VIEW, "V_STOCK", "v_stock"):           # the last two differ only by case
        r.view(LONG_DB, "DISTRIBUTION_CENTRES", name)
    r.schema(LONG_DB, "landing")
    for name in ("daily_stock", "Stock Count 2026"):
        r.table(LONG_DB, "landing", name)


def _kinds(r: _R, core: dict) -> None:
    db, sch = "SHOP_P", "STAGING"
    stage, ext = r.obj("Stage", db, sch, "TASK_FILES"), r.table(db, sch, "PROJECT_TASKS_EXT", "EXTERNAL TABLE")
    r.b.au("STAGES", stage_id=stage["objectId"], stage_name="TASK_FILES", stage_schema_id=r.w.schema_id[(db, sch)],
           stage_schema=sch, stage_catalog_id=r.w.dbs[db], stage_catalog=db, stage_type="Internal Named", stage_owner=OWNER,
           created=r.b.ts(200, 9), last_altered=r.b.ts(200, 9), owner_role_type="ROLE")
    r.needs(stage, ext)
    for kind, name in (("Stream", "PROJECT_TASKS_STREAM"), ("Function", "TASK_LABEL"), ("Task", "LOAD_TASKS_NIGHTLY"),
                       ("Materialized view", "MV_OPEN_TASKS"), ("Dynamic table", "DT_TASKS_DAILY")):
        r.needs(core, r.obj(kind, db, "CORE", name))
    r.needs(ext, r.view(db, sch, "V_TASKS_EXT"))
    for k, kind in enumerate(("Workspace", "Semantic view", "Notebook", "Directory table", "Event table", "Table function"), 1):
        o = r.obj(kind, db, "CORE", "SHOP_" + kind.upper().replace(" ", "_"))
        r.query("SELECT", r.b.ts(k, 11), user="ANALYST_DAN", role="ANALYST_ROLE", direct_objects_accessed=[o], base_objects_accessed=[o])
    for k, kind in enumerate(("User", "Session", "Tag", "Stage", "Function", "Procedure", "Row access policy", "External table",
                              "Streamlit"), 1):
        r.query("ALTER", r.b.ts(k, 12), object_modified_by_ddl={
            "objectDomain": kind, "objectId": r.id(), "objectName": f"{db}.CORE.CHANGED_{kind.upper().replace(' ', '_')}",
            "operationType": "ALTER"})


def _calls(r: _R, raw: dict, core: dict) -> None:
    db, sch = "SHOP_P", "CORE"
    for name in ("LOAD_TASKS", "NIGHTLY"):
        r.b.au("PROCEDURES", procedure_catalog_id=r.w.dbs[db], procedure_catalog=db, procedure_schema_id=r.w.schema_id[(db, sch)],
               procedure_schema=sch, procedure_name=name, procedure_owner=OWNER, argument_signature="(D DATE)",
               procedure_language="SQL", created=r.b.ts(200, 9), last_altered=r.b.ts(200, 9))
    inner = {"objectDomain": "Procedure", "objectName": f"{db}.{sch}.LOAD_TASKS(DATE)"}
    outer = {"objectDomain": "Procedure", "objectName": f"{db}.{sch}.NIGHTLY(DATE)"}
    # the load that links staging to core: a MERGE with its column sources
    cols = [{"columnId": 1, "columnName": "ID", "directSources": [], "baseSources": [
        {"columnName": "ID", "objectDomain": "Table", "objectId": raw["objectId"], "objectName": raw["objectName"]}]}]
    for k in range(1, CALLS + 1):
        at = r.b.ts(k, 3)
        root = parent = None
        if k % 4 == 0:                                       # every fourth night NIGHTLY calls it
            root = parent = r.query("CALL", at - dt.timedelta(seconds=5), 60_000, credits=0.0, direct_objects_accessed=[outer])
        paid = k > 1                                         # the newest call: attribution has not arrived yet
        call = r.query("CALL", at, 40_000, parent=parent, root=root, credits=0.0 if paid else None, direct_objects_accessed=[inner])
        r.query("MERGE", at + dt.timedelta(seconds=2), 30_000, parent=call, root=root or call, credits=0.001 * k if paid else None,
                direct_objects_accessed=[raw], base_objects_accessed=[raw], objects_modified=[{**core, "columns": cols}])


def _queries(r: _R) -> None:
    denied = (3001, "SQL access control error: Insufficient privileges")
    kinds = (("COMMIT", None), ("LIST_FILES", denied), ("DESCRIBE", denied), ("GET_FILES", denied), ("SHOW", denied),
             ("GRANT", denied), ("TRUNCATE_TABLE", None), ("LIST_FILES", None))
    for k in range(1, 8):
        for i, (kind, error) in enumerate(kinds):
            r.query(kind, r.b.ts(k, 13, i), 300, error)


def _grants(r: _R) -> None:
    def grant(privilege, kind, name, role, db=None, sch=None):
        r.b.au("GRANTS_TO_ROLES", created_on=r.b.ts(30, 10), modified_on=r.b.ts(30, 10), privilege=privilege, granted_on=kind,
               name=name, table_catalog=db, table_schema=sch, granted_to="ROLE", grantee_name=role, grant_option=False,
               granted_by=OWNER, granted_by_role_type="ROLE")

    for kind in ("AGENT", "MCP SERVER", "WORKSPACE", "SEMANTIC VIEW", "FILE FORMAT", "NETWORK RULE", "MATERIALIZED VIEW",
                 "EXTERNAL TABLE"):
        grant("OWNERSHIP", kind, "SHOP_" + kind.replace(" ", "_"), OWNER, "SHOP_P", "CORE")
    for kind in ("AI GATEWAY", "COMPUTE POOL", "NETWORK POLICY", "RESOURCE MONITOR"):
        grant("USAGE", kind, "SHOP_" + kind.replace(" ", "_"), "ANALYST_ROLE")
    for privilege in ("VIEW LINEAGE", "BIND SERVICE ENDPOINT", "EXECUTE AGENT TASK", "MANAGE ARTIFACT PUBLICATION"):
        grant(privilege, "ACCOUNT", "FAKE_ACCOUNT", "PUBLIC")


def _people(r: _R) -> None:
    for i, (name, kind, auth, client, factor, login) in enumerate((
            ("PLATFORM_AGENT", "SNOWFLAKE_SERVICE", "OAuth", "Snowflake UI", "OAUTH_ACCESS_TOKEN", "SNOWFLAKE_UI"),
            ("SHOP_PERSON_1", "PERSON", "ID Token", "ODBC 3.4.1", "ID_TOKEN", "ODBC_DRIVER"),
            ("SHOP_PERSON_2", "PERSON", "RSA key pair", "PythonSnowpark 1.30.0", "RSA_KEYPAIR", "PYTHON_SNOWPARK"))):
        r.b.au("USERS", user_id=r.id(), name=name, login_name=name, email=None, type=kind, disabled=False, snowflake_lock=False,
               has_password=False, must_change_password=False, has_mfa=False, ext_authn_duo=False,
               has_rsa_public_key=auth == "RSA key pair", has_pat=False, has_workload_identity=False,
               last_success_login=r.b.ts(1, 8), created_on=r.b.ts(200, 9), owner="USERADMIN", default_role=None,
               is_from_organization_user=False)
        r.b.au("GRANTS_TO_USERS", created_on=r.b.ts(200, 9), role="ACCOUNTADMIN" if i else "ANALYST_ROLE", granted_to="USER",
               grantee_name=name, granted_by="USERADMIN")
        for k in range(1, 4):
            sid = r.id()
            r.b.au("LOGIN_HISTORY", event_id=sid, event_timestamp=r.b.ts(k, 8), event_type="LOGIN", user_name=name,
                   client_ip="203.0.113.40", reported_client_type=login, reported_client_version="1.30.0",
                   first_authentication_factor=factor, is_success="YES", login_details="{}")
            r.b.au("SESSIONS", session_id=sid, created_on=r.b.ts(k, 8), user_name=name, authentication_method=auth,
                   login_event_id=sid, client_application_id=client, client_environment="{}", is_open="NO")
