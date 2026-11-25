"""Dependent columns, derived the way Snowflake derives them, after every fake builder has run.

Builders set the primary figures (query timings, compute and cloud-services credits, attributed
credits, serverless histories, bytes stored); this pass makes every total, every daily roll-up and
every invoice line follow from them, so no builder can leave a figure that does not tie
(tests/fake_snowflake/rules.py checks the result).
"""
from __future__ import annotations

import collections
import datetime as dt
import statistics

AU = "account_usage"
OU = "organization_usage"
DAYS_PER_MONTH = 30.4
TB = 1024 ** 4
HOUR = dt.timedelta(hours=1)
STORAGE_SERVICES = ("STORAGE", "STORAGE_READER")


def finalize(w, storage_price_tb_month: float, account_locator: str) -> None:
    _query_timings(w)
    _task_query_hashes(w)
    _resume_queries(w)
    _cold_after_suspend(w)
    _metered_query_hours(w)
    _serverless_daily(w)
    _storage_views(w, account_locator)
    _credit_totals(w)
    _attribution_within_metering(w)
    _invoice_compute(w)
    _invoice_storage(w, storage_price_tb_month)
    _values(w)


def _task_query_hashes(w) -> None:
    """A task run carries the hash of the statement it ran, as TASK_HISTORY does."""
    qh = {r["query_id"]: r for r in _rows(w, "account_usage", "QUERY_HISTORY")}
    for r in _rows(w, "account_usage", "TASK_HISTORY"):
        q = qh.get(r.get("query_id"))
        if q:
            r.setdefault("query_hash", q.get("query_hash"))
            r.setdefault("query_parameterized_hash", q.get("query_parameterized_hash"))


def _resume_queries(w) -> None:
    """An automatic resume names the query that woke the warehouse, and no user; a few queries are not in history."""
    import bisect
    by = collections.defaultdict(list)
    for q in _rows(w, AU, "QUERY_HISTORY"):
        if q.get("warehouse_id") is not None and q.get("start_time") is not None:
            by[q["warehouse_id"]].append((q["start_time"], q["query_id"]))
    for qs in by.values():
        qs.sort()
    for i, r in enumerate(x for x in _rows(w, AU, "WAREHOUSE_EVENTS_HISTORY")
                          if x.get("event_name") == "RESUME_WAREHOUSE" and x.get("event_reason") == "WAREHOUSE_AUTORESUME"):
        qs = by.get(r["warehouse_id"]) or []
        j = bisect.bisect_left(qs, (r["timestamp"] - dt.timedelta(minutes=2), ""))
        near = j < len(qs) and qs[j][0] - r["timestamp"] < dt.timedelta(hours=6)
        r.update(user_name=None, role_name=None, query_id=qs[j][1] if near else f"01gone-{i}")


def _cold_after_suspend(w) -> None:
    """A suspend empties the warehouse cache: on a busy warehouse the first queries after it read little from it."""
    import bisect
    by = collections.defaultdict(list)
    for r in _rows(w, AU, "WAREHOUSE_EVENTS_HISTORY"):
        if r.get("event_name") == "SUSPEND_WAREHOUSE":
            by[r["warehouse_id"]].append(r["timestamp"])
    for ts in by.values():
        ts.sort()
    seen = collections.Counter()
    if len(_rows(w, AU, "WAREHOUSE_EVENTS_HISTORY")) < 12000:  # the small test account keeps its warm warehouses
        return
    busy = collections.Counter(q.get("warehouse_id") for q in _rows(w, AU, "QUERY_HISTORY"))
    for q in sorted((q for q in _rows(w, AU, "QUERY_HISTORY") if q.get("warehouse_id") in by and q.get("bytes_scanned") and busy[q["warehouse_id"]] >= 500), key=lambda q: q["start_time"]):
        i = bisect.bisect_right(by[q["warehouse_id"]], q["start_time"])
        seen[(q["warehouse_id"], i)] += 1
        if i and seen[(q["warehouse_id"], i)] <= 3:
            q["percentage_scanned_from_cache"] = round((q.get("percentage_scanned_from_cache") or 0) * 0.08, 4)


def _rows(w, schema: str, view: str) -> list[dict]:
    return w.rows.get((schema, view), [])


def _day(t) -> dt.date:
    return t.date() if isinstance(t, dt.datetime) else t


def _hour(t: dt.datetime) -> dt.datetime:
    return t.replace(minute=0, second=0, microsecond=0)


# ---- queries --------------------------------------------------------------------------------------------------

def _query_timings(w) -> None:
    """total_elapsed_time is end - start in ms; its parts fit inside it; a statement that failed to
    compile never ran."""
    parts = ("compilation_time", "queued_provisioning_time", "queued_repair_time", "queued_overload_time",
             "transaction_blocked_time")
    for q in _rows(w, AU, "QUERY_HISTORY"):
        if str(q.get("error_message") or "").startswith("SQL compilation error"):
            q["execution_time"] = 0
            q["bytes_scanned"] = 0
        if q.get("start_time") is not None and q.get("end_time") is not None:
            q["total_elapsed_time"] = int((q["end_time"] - q["start_time"]).total_seconds() * 1000)
        total = q.get("total_elapsed_time")
        if total is None:
            continue
        other = sum(q.get(c) or 0 for c in parts)
        if other > total and q.get("start_time") is not None:
            # the waits a builder set are the signal: the statement lasts at least that long
            total = other + (q.get("execution_time") or 0)
            q["total_elapsed_time"] = total
            q["end_time"] = q["start_time"] + dt.timedelta(milliseconds=total)
        elif other + (q.get("execution_time") or 0) > total:
            q["execution_time"] = max(0, total - other)


def _metered_query_hours(w) -> None:
    """A warehouse that ran a query (100 ms or more) in an hour is metered for that hour, and its
    queries' cloud services fit in what was metered. A missing hour is billed at its run time."""
    wmh = _rows(w, AU, "WAREHOUSE_METERING_HISTORY")
    by_hour = {(r["warehouse_id"], r["start_time"]): r for r in wmh}
    ran: dict = collections.defaultdict(lambda: [0.0, 0.0, None])  # run ms, cloud services, warehouse name
    queries: dict = collections.defaultdict(list)
    for q in _rows(w, AU, "QUERY_HISTORY"):
        if q.get("warehouse_id") is None or (q.get("execution_time") or 0) < 100 or q.get("start_time") is None:
            continue
        k = (q["warehouse_id"], _hour(q["start_time"]))
        queries[k].append(q)
        ran[k][0] += q["execution_time"]
        ran[k][1] += q.get("credits_used_cloud_services") or 0.0
        ran[k][2] = q.get("warehouse_name")
    daily = {(r["usage_date"], r["service_type"]): r for r in _rows(w, AU, "METERING_DAILY_HISTORY")}
    for (wid, h), (ms, cs, name) in ran.items():
        r = by_hour.get((wid, h))
        if r is None:
            compute = max(ms / 3_600_000, 1 / 60)  # at least a minute, billed per second after it
            r = dict(start_time=h, end_time=h + HOUR, warehouse_id=wid, warehouse_name=name, credits_used_compute=compute,
                     credits_used_cloud_services=cs, credits_attributed_compute_queries=None)
            w.au("WAREHOUSE_METERING_HISTORY", r)
            w.au("METERING_HISTORY", dict(service_type="WAREHOUSE_METERING", start_time=h, end_time=h + HOUR, entity_id=wid,
                                          entity_type="WAREHOUSE", name=name, credits_used_compute=compute,
                                          credits_used_cloud_services=cs))
            d = daily.get((h.date(), "WAREHOUSE_METERING"))
            if d is not None:
                d["credits_used_compute"] = (d.get("credits_used_compute") or 0.0) + compute
                d["credits_used_cloud_services"] = (d.get("credits_used_cloud_services") or 0.0) + cs
            by_hour[(wid, h)] = r
        elif cs > (r.get("credits_used_cloud_services") or 0.0):
            k = (r.get("credits_used_cloud_services") or 0.0) / cs
            for q in queries[(wid, h)]:
                if q.get("credits_used_cloud_services"):
                    q["credits_used_cloud_services"] *= k


# ---- serverless -----------------------------------------------------------------------------------------------

def _serverless_daily(w) -> None:
    """METERING_DAILY_HISTORY for a serverless feature is the day's sum of the feature's own history."""
    daily = {(r["usage_date"], r["service_type"]): r for r in _rows(w, AU, "METERING_DAILY_HISTORY")}
    for view, service in (("PIPE_USAGE_HISTORY", "PIPE"), ("SEARCH_OPTIMIZATION_HISTORY", "SEARCH_OPTIMIZATION")):
        per_day: dict = collections.defaultdict(float)
        for r in _rows(w, AU, view):
            per_day[_day(r["start_time"])] += r.get("credits_used") or 0.0
        days = set(per_day) | {d for d, s in daily if s == service}
        for d in days:
            r = daily.get((d, service))
            if r is None:
                r = dict(service_type=service, usage_date=d, credits_used_cloud_services=0.0,
                         credits_adjustment_cloud_services=0.0)
                w.au("METERING_DAILY_HISTORY", r)
                daily[(d, service)] = r
            r["credits_used_compute"] = per_day.get(d, 0.0)


# ---- storage --------------------------------------------------------------------------------------------------

def _storage_views(w, account_locator: str) -> None:
    """A database is billed for at least what its tables hold, and the account's org storage row is
    its STORAGE_USAGE (database, stage, Time Travel and Fail-safe)."""
    tsm_live: dict = collections.defaultdict(float)
    tsm_fs: dict = collections.defaultdict(float)
    for r in _rows(w, AU, "TABLE_STORAGE_METRICS"):
        db = r.get("table_catalog_id")
        tsm_live[db] += (r.get("active_bytes") or 0) + (r.get("time_travel_bytes") or 0) + (r.get("retained_for_clone_bytes") or 0)
        tsm_fs[db] += r.get("failsafe_bytes") or 0
    dsuh = _rows(w, AU, "DATABASE_STORAGE_USAGE_HISTORY")
    last: dict = {}
    for r in dsuh:
        if r.get("database_id") is not None and (r["database_id"] not in last or r["usage_date"] > last[r["database_id"]]["usage_date"]):
            last[r["database_id"]] = r
    add_live = {db: tsm_live[db] - (r.get("average_database_bytes") or 0) for db, r in last.items()
                if tsm_live[db] > 1.1 * (r.get("average_database_bytes") or 0) + 1e9}
    add_fs = {db: tsm_fs[db] - (r.get("average_failsafe_bytes") or 0) for db, r in last.items()
              if tsm_fs[db] > 1.1 * (r.get("average_failsafe_bytes") or 0) + 1e9}
    day_live: dict = collections.defaultdict(float)
    day_fs: dict = collections.defaultdict(float)
    for r in dsuh:
        db = r.get("database_id")
        if db in add_live:
            r["average_database_bytes"] = (r.get("average_database_bytes") or 0) + add_live[db]
            day_live[r["usage_date"]] += add_live[db]
        if db in add_fs:
            r["average_failsafe_bytes"] = (r.get("average_failsafe_bytes") or 0) + add_fs[db]
            day_fs[r["usage_date"]] += add_fs[db]
    account: dict = {}
    for r in _rows(w, AU, "STORAGE_USAGE"):
        d = r["usage_date"]
        r["storage_bytes"] = (r.get("storage_bytes") or 0) + day_live.get(d, 0)
        r["failsafe_bytes"] = (r.get("failsafe_bytes") or 0) + day_fs.get(d, 0)
        account[d] = account.get(d, 0) + (r.get("storage_bytes") or 0) + (r.get("stage_bytes") or 0) + (r.get("failsafe_bytes") or 0)
    for r in _rows(w, OU, "STORAGE_DAILY_HISTORY"):
        if r.get("account_locator") == account_locator and r.get("service_type") == "STORAGE" and r["usage_date"] in account:
            r["average_bytes"] = float(account[r["usage_date"]])


# ---- credits and the invoice ----------------------------------------------------------------------------------

def _credit_totals(w) -> None:
    """credits_used = compute + cloud services. Per day, cloud services are billed only above 10% of the
    warehouses' compute: the adjustment -min(cloud services, 10% of it) is shared by the day's rows."""
    for view in ("WAREHOUSE_METERING_HISTORY", "METERING_HISTORY", "METERING_DAILY_HISTORY"):
        for r in _rows(w, AU, view):
            if r.get("credits_used_compute") is not None or r.get("credits_used_cloud_services") is not None:
                r["credits_used"] = (r.get("credits_used_compute") or 0.0) + (r.get("credits_used_cloud_services") or 0.0)
    for schema in (AU, OU):
        groups: dict = collections.defaultdict(list)
        for r in _rows(w, schema, "METERING_DAILY_HISTORY"):
            groups[(r.get("account_locator"), r["usage_date"])].append(r)
        for rows in groups.values():
            cs = sum(r.get("credits_used_cloud_services") or 0.0 for r in rows)
            wh = sum(r.get("credits_used_compute") or 0.0 for r in rows if r.get("service_type") == "WAREHOUSE_METERING")
            adj = min(cs, 0.1 * wh)
            for r in rows:
                if schema == OU:
                    r["credits_used"] = (r.get("credits_used_compute") or 0.0) + (r.get("credits_used_cloud_services") or 0.0)
                r["credits_adjustment_cloud_services"] = -adj * (r.get("credits_used_cloud_services") or 0.0) / cs if cs else 0.0
                r["credits_billed"] = r["credits_used"] + r["credits_adjustment_cloud_services"]


def _attribution_within_metering(w) -> None:
    """Attribution is a share of a warehouse's metered compute (idle time is left out), so a
    warehouse-day never attributes more than it metered: its attributed credits are scaled down."""
    attributed: dict = collections.defaultdict(float)
    qah = _rows(w, AU, "QUERY_ATTRIBUTION_HISTORY")
    for r in qah:
        attributed[(r["warehouse_id"], _day(r["start_time"]))] += r.get("credits_attributed_compute") or 0.0
    metered: dict = collections.defaultdict(float)
    for r in _rows(w, AU, "WAREHOUSE_METERING_HISTORY"):
        metered[(r["warehouse_id"], _day(r["start_time"]))] += r.get("credits_used_compute") or 0.0
    scale = {k: 0.95 * metered[k] / a for k, a in attributed.items() if a > metered[k] * 0.95 and a > 0}
    for r in qah:
        k = (r["warehouse_id"], _day(r["start_time"]))
        if k in scale and r.get("credits_attributed_compute") is not None:
            r["credits_attributed_compute"] *= scale[k]
            if r.get("credits_used_query_acceleration"):
                r["credits_used_query_acceleration"] *= scale[k]


def _invoice_compute(w) -> None:
    """The invoice's compute usage per account and day is the credits billed that day, each line keeping its rate."""
    billed: dict = collections.defaultdict(float)
    for r in _rows(w, OU, "METERING_DAILY_HISTORY"):
        billed[(r.get("account_locator"), r["usage_date"])] += r.get("credits_billed") or 0.0
    lines: dict = collections.defaultdict(list)
    for r in _rows(w, OU, "USAGE_IN_CURRENCY_DAILY"):
        if str(r.get("rating_type") or "").lower() == "compute" and str(r.get("billing_type") or "").lower() == "consumption" \
                and not r.get("is_adjustment") and (r.get("account_locator"), r["usage_date"]) in billed:
            lines[(r.get("account_locator"), r["usage_date"])].append(r)
    for k, rows in lines.items():
        used = sum(r.get("usage") or 0.0 for r in rows)
        for r in rows:
            rate = (r.get("usage_in_currency") or 0.0) / r["usage"] if r.get("usage") else None
            r["usage"] = billed[k] * ((r.get("usage") or 0.0) / used if used else 1 / len(rows))
            if rate is not None:
                r["usage_in_currency"] = r["usage"] * rate


def _invoice_storage(w, price: float) -> None:
    """The invoice's storage $ per day = TB stored that day x the price per TB-month / days; its
    usage is that day's share of a TB-month."""
    tb: dict = collections.defaultdict(float)
    for r in _rows(w, OU, "STORAGE_DAILY_HISTORY"):
        if r.get("service_type") in STORAGE_SERVICES:
            tb[(r["account_locator"], r["usage_date"])] += (r.get("average_bytes") or 0.0) / TB
    lines: dict = collections.defaultdict(list)
    for r in _rows(w, OU, "USAGE_IN_CURRENCY_DAILY"):
        k = (r.get("account_locator"), r.get("usage_date"))
        if str(r.get("rating_type") or "").lower() == "storage" and str(r.get("billing_type") or "").lower() == "consumption" \
                and r.get("service_type", "STORAGE") in STORAGE_SERVICES and tb.get(k):
            lines[k].append(r)
    for k, rows in lines.items():  # a day billed on several lines shares that day's figure
        for r in rows:
            r["usage"] = tb[k] / DAYS_PER_MONTH / len(rows)
            r["usage_in_currency"] = tb[k] * price / DAYS_PER_MONTH / len(rows)


# ---- values Snowflake fixes -----------------------------------------------------------------------------------

def _values(w) -> None:
    for r in _rows(w, AU, "DYNAMIC_TABLE_REFRESH_HISTORY"):
        if r.get("state") == "UPSTREAM_FAILED":
            r["query_id"] = None  # skipped: no refresh query ran
    for r in _rows(w, AU, "COPY_HISTORY"):
        if r.get("status") == "Load failed":
            r["row_count"] = 0
        if r.get("row_count") is not None and (r.get("row_parsed") or 0) < r["row_count"]:
            r["row_parsed"] = r["row_count"]
    for r in _rows(w, AU, "TAG_REFERENCES"):
        if r.get("tag_database") == "SNOWFLAKE" and r.get("tag_schema") == "CORE":
            r["tag_id"] = None  # system tags carry no id
    for r in _rows(w, AU, "GRANTS_TO_ROLES"):
        if r.get("granted_on") == "SCHEMA" and r.get("privilege") in ("SELECT", "INSERT", "UPDATE", "DELETE"):
            r["privilege"] = "USAGE"  # a table privilege is never granted on a schema
    rates: dict = collections.defaultdict(list)
    cortex = _rows(w, AU, "CORTEX_FUNCTIONS_USAGE_HISTORY")
    for r in cortex:
        if r.get("tokens"):
            rates[(r.get("function_name"), r.get("model_name"))].append((r.get("token_credits") or 0.0) / r["tokens"])
    for r in cortex:  # one rate per function and model
        k = (r.get("function_name"), r.get("model_name"))
        if r.get("tokens") and rates.get(k):
            r["token_credits"] = r["tokens"] * statistics.median(rates[k])
