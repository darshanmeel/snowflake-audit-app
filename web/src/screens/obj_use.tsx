// web/src/screens/obj_use.tsx -- what one object is used for, in one place: reads, writes and DDL with their cost, who reads it, the queries
// on it and how heavy they are, what fills it, and what is read with it. Each part is one check's rows of this object only.
import React from "react";
import { Api } from "../api";
import { fmtDayShort, fmtInt } from "../format";
import { numOrZero, useFindingAgg, useFindingData } from "../components/hooks";
import { LoadingRows } from "../components/kit";
import { Fact } from "./cost_kit";
import { Rows, cash, n1, pct, secs, usd } from "./topic_kit";
import type { Col } from "./topic_kit";
import { TIME_COLS, TimeSplit } from "./time_went";
import { DayBars, StackDays } from "../components/pics";
import { datesOf, srcOf, windowDayList } from "./totals";
import type { Src } from "./totals";
import { num } from "./today_data";
import type { ScreenProps } from "./registry";
import type { Row } from "../types";

function useOf(id: string, col: string, name: string, p: ScreenProps): Src {
  const has = !!p.findingsById[id], st = useFindingData(has ? id : null, p.filters.window, p.filters.accountIds, 2000, null, false, [`${col}:${name}`]);
  const s = srcOf(id, st, has);
  // No row of this object: the check ran and has none for it.
  return has && st.phase === "ready" && st.outcome === "ok_empty_filters" ? { ...s, rows: [], why: null, empty: true } : s;
}
const many = (v: unknown) => String(v || "").split(", ").filter(Boolean).length;
/** The price of these query patterns, all warehouses together; asked once for the listed ones. */
function usePrices(hashes: string[], p: ScreenProps): Map<string, { usd: number | null; task: string | null; runs: number }> {
  const want = [...new Set(hashes.filter(Boolean))].slice(0, 100), key = `${want.join("|")}|${p.filters.window}`, id = "sf_query_shape_names";
  const [st, setSt] = React.useState<{ key: string; m: Map<string, { usd: number | null; task: string | null; runs: number }> }>({ key: "", m: new Map() });
  React.useEffect(() => {
    if (!want.length || !p.findingsById[id]) return undefined;
    let gone = false;
    Api.finding(id, p.filters.window, p.filters.accountIds, 5000, 0, undefined, null, want.map((h) => `query_parameterized_hash:${h}`)).then((d: any) => {
      if (gone) return;
      const m = new Map<string, { usd: number | null; task: string | null; runs: number }>(), off = 1 - numOrZero(d.discount_pct) / (numOrZero(d.discount_pct) > 1 ? 100 : 1);
      (d.rows || []).forEach((r: Row) => {
        const k = String(r.query_parameterized_hash), x = m.get(k) || { usd: null, task: null, runs: 0 }, v = num(r.est_usd_list_disc) ?? (num(r.est_usd_list) == null ? null : num(r.est_usd_list)! * off);
        if (v != null) x.usd = (x.usd ?? 0) + v;
        x.task = x.task || (r.task_full_name ? String(r.task_full_name) : null);
        x.runs += numOrZero(r.runs);
        m.set(k, x);
      });
      setSt({ key, m });
    }).catch(() => {});
    return () => { gone = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return st.key === key ? st.m : new Map();
}

function Part({ title, s, open, children }: { title: string; s: Src; open?: boolean; children: React.ReactNode }) {
  if (!s.loading && s.rows && !s.rows.length) return <p className="k-sm k-mut">{`${title}: none recorded.`}</p>;
  return <details className="k-fold" open={open}><summary>{title}{s.rows ? <small>{` ${fmtInt(s.total || s.rows.length)}`}</small> : null}</summary><div>{children}</div></details>;
}
const U: Col = { k: "user_name", label: "Who", link: "user" };

export function UsedBy({ name, p }: { name: string; p: ScreenProps }) {
  const act = useOf("sf_use_table_activity", "table_fqn", name, p), read = useOf("sf_use_table_readers", "table_fqn", name, p), q = useOf("sf_use_top_query_shapes", "table_fqn", name, p), pr = useOf("sf_use_table_procedures", "table_fqn", name, p),
    tk = useOf("sf_task_tables", "table_fqn", name, p), rel = useOf("sf_use_related_tables", "table_fqn", name, p), cost = useOf("sf_storage_table_compute_cost", "table_fqn", name, p), col = useOf("sf_use_table_columns", "table_fqn", name, p), calls = useOf("sf_use_procedure_calls", "procedure_name", name, p);
  const prof = useOf("sf_use_query_profile", "table_fqn", name, p);
  const perDay = useOf("sf_use_table_cost_daily", "table_fqn", name, p);
  const daily = useOf("sf_use_table_daily", "table_fqn", name, p), shR = useOf("sf_query_shape_objects", "main_read_object", name, p), shW = useOf("sf_query_shape_objects", "main_written_object", name, p);
  // Fewer tables have their top queries listed than are read: the patterns whose main table this is stand in.
  const seen = new Set<string>(), more = [...(shR.rows || []), ...(shW.rows || [])].filter((r) => { const h = String(r.query_parameterized_hash || ""); return h && !seen.has(h) && seen.add(h); });
  const price = usePrices([...(q.rows || []).map((r) => String(r.shape_hash)), ...more.map((r) => String(r.query_parameterized_hash))], p);
  const days = windowDayList(p.meta, p.filters.window, (daily.rows || []).map((r) => String(r.usage_date).slice(0, 10))), byDay = new Map((daily.rows || []).map((r) => [String(r.usage_date).slice(0, 10), r]));
  const per = (k: string) => days.map((d) => (byDay.has(d) ? num(byDay.get(d)![k]) ?? 0 : null)), all = (k: string) => (daily.rows || []).reduce((x, r) => x + numOrZero(r[k]), 0), partial = datesOf(p.meta, p.filters.window).partialDay;
  const MORE: Col[] = [{ k: "query_parameterized_hash", id: "query_parameterized_hash", label: "Query", link: "query", width: "minmax(280px, 3fr)" }, { k: "it", label: "It", value: (r) => (r.main_written_object === name ? "writes it" : "reads it"), render: (r) => (r.main_written_object === name ? "writes it" : "reads it") },
    { k: "nr", label: "Runs", num: true, value: (r) => price.get(String(r.query_parameterized_hash))?.runs ?? null, render: (r) => { const v = price.get(String(r.query_parameterized_hash))?.runs; return v ? fmtInt(v) : "–"; } },
    { k: "cost", label: "Spend of all its runs", num: true, value: (r) => price.get(String(r.query_parameterized_hash))?.usd ?? null, render: (r) => { const v = price.get(String(r.query_parameterized_hash))?.usd; return v == null ? "–" : cash(v); } }];
  if (act.loading || read.loading || q.loading) return <LoadingRows rows={4} />;
  const a = (act.rows || []).find((r) => r.row_level === "table" || r.table_fqn), c = (cost.rows || [])[0], compute = c ? usd(c, "est_compute_usd_list") : null, month = c ? usd(c, "est_storage_usd_month") : null;
  const byTask = [...new Set([...price.values()].map((x) => x.task).filter(Boolean))] as string[];
  const users = new Set((read.rows || []).filter((r) => numOrZero(r.read_queries) > 0).map((r) => r.user_name)).size;
  const Q: Col[] = [
    { k: "shape_hash", id: "shape_hash", label: "Query", link: "query", width: "minmax(260px, 3fr)" }, { k: "runs", label: "Runs" },
    { k: "cost", label: "Spend of all its runs", num: true, help: "What this query pattern cost on every warehouse in this period. A query on several tables is in the list of each, so never add it up.", value: (r) => price.get(String(r.shape_hash))?.usd ?? null, render: (r) => { const x = price.get(String(r.shape_hash)); return x && x.usd != null ? cash(x.usd) : "–"; } },
    { k: "avg_elapsed_s", label: "Each run", num: true, value: (r) => num(r.avg_elapsed_s), render: (r) => (num(r.avg_elapsed_s) == null ? "–" : secs(num(r.avg_elapsed_s)!)) },
    { k: "nt", label: "Tables it reads", num: true, help: "More tables and join columns make a query harder to change.", value: (r) => many(r.tables_read), render: (r) => <span title={String(r.tables_read || "")}>{r.tables_read ? fmtInt(many(r.tables_read)) : "–"}</span> },
    { k: "nj", label: "Join columns", num: true, value: (r) => many(r.join_columns), render: (r) => <span title={String(r.join_columns || "")}>{r.join_columns ? fmtInt(many(r.join_columns)) : "–"}</span> },
    { k: "scan_pct", label: "Of the table read", help: "Share of the table's partitions it read. High means no filter helps." , num: true, value: (r) => num(r.scan_pct), render: (r) => (num(r.scan_pct) == null ? "–" : pct(num(r.scan_pct)!)) },
    { k: "spill_runs", label: "Runs that spill" }, { k: "tables_written", label: "Writes to", render: (r) => <span title={String(r.tables_written || "")}>{r.tables_written ? String(r.tables_written).split(", ").map((x: string) => x.split(".").pop()).slice(0, 2).join(", ") : "–"}</span> },
    { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, ...TIME_COLS,
  ];
  return (
    <div>
      {(a || c) && (
        <div className="k-facts">
          {a && <Fact k="Read" v={n1(numOrZero(a.read_queries), "query", "queries")} n={`${n1(numOrZero(a.readers), "user")}${a.last_read_at ? `, last ${fmtDayShort(String(a.last_read_at).slice(0, 10))}` : ""}`} />}
          {a && <Fact k="Written" v={n1(numOrZero(a.write_queries), "query", "queries")} n={`${n1(numOrZero(a.writers), "user")}${a.last_write_at ? `, last ${fmtDayShort(String(a.last_write_at).slice(0, 10))}` : ""}`} />}
          {a && <Fact k="Changed (DDL)" v={n1(numOrZero(a.ddl_queries), "time")} n={a.last_ddl_at ? `last ${fmtDayShort(String(a.last_ddl_at).slice(0, 10))}${a.last_ddl_user_name ? ` by ${a.last_ddl_user_name}` : ""}` : "none in this period"} />}
          {c && <Fact k="Cost of its queries" v={compute == null ? "–" : cash(compute)} n={[usd(c, "est_read_usd_list") != null ? `reading ${cash(usd(c, "est_read_usd_list")!)}` : null, usd(c, "est_write_usd_list") != null ? `writing ${cash(usd(c, "est_write_usd_list")!)}` : null].filter(Boolean).join(", ") || undefined} />}
          {c && month != null && <Fact k="Storage" v={`${cash(month)} a month`} />}
        </div>
      )}
      <TimeSplit rows={(prof.rows || []).some((r) => r.row_level === "table") ? (prof.rows || []).filter((r) => r.row_level === "table") : perDay.rows || []} what="across all its queries" />
      {daily.rows && daily.rows.length > 0 && <>
        <h3 className="k-tk-h3">What happened to it each day</h3>
        <StackDays days={days} fmt={fmtInt} height={120} partial={partial} label="Reads, writes and DDL a day" series={[{ key: "r", label: "reads", color: "var(--p4)", values: per("read_queries") }, { key: "w", label: "writes (DML)", color: "var(--p6)", values: per("write_queries") }, { key: "d", label: "DDL", color: "var(--p3)", values: per("ddl_queries") }]} />
        {all("dml_rows") > 0 && <><h3 className="k-tk-h3">Rows changed a day</h3><DayBars days={days.map((d, i) => ({ day: d, value: per("dml_rows")[i] }))} unit="rows" height={80} partial={partial} color="var(--p5)" label="Rows changed a day" /></>}
      </>}
      {q.rows && !q.rows.length && more.length > 0 ? <details className="k-fold" open><summary>Queries on it<small>{` ${fmtInt(more.length)}`}</small></summary><div><Rows p={p} s={{ ...shR, rows: more, why: null, empty: false }} rows={more} sort="cost" n={10} noun="queries" keyCol="query_parameterized_hash" cols={MORE} /></div></details>
        : <Part title="Queries on it, how heavy and what they cost" s={q} open><Rows p={p} s={q} sort="runs" n={10} noun="queries" cols={Q} keyCol="shape_hash" /></Part>}
      <Part title="Tables queried with it" s={rel} open><Rows p={p} s={rel} sort="shared_queries" n={10} noun="tables" keyCol="related_fqn" cols={[{ k: "related_fqn", label: "Table", link: "table" }, { k: "shared_queries", label: "Queries with both" }, { k: "share_of_reads", label: "Of this table's reads", help: "Of all queries that read the table on this page, the share that also read the other one.", value: (r) => (r.share_of_reads == null ? null : Number(r.share_of_reads)), render: (r) => (r.share_of_reads == null ? "–" : pct(100 * Number(r.share_of_reads))) }, { k: "users", label: "Users" }, { k: "last_at", label: "Last" }]} /></Part>
      <Part title="Who reads and writes it" s={read} open><Rows p={p} s={read} sort="read_queries" n={10} noun="users" cols={[U, { k: "user_type", label: "Kind" }, { k: "role_name", label: "With role", link: "role" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "ddl_queries", label: "DDL" }, { k: "active_days", label: "Days" }, { k: "last_at", label: "Last" }]} foot={users ? `${n1(users, "user")} ${users === 1 ? "reads" : "read"} it.` : undefined} /></Part>
      <Part title="Procedures that use it" s={pr}><Rows p={p} s={pr} sort="calls" n={10} noun="procedures" cols={[{ k: "procedure_name", label: "Procedure", link: "object" }, { k: "calls", label: "Calls" }, { k: "reads", label: "Reads" }, { k: "writes", label: "Writes" }, { k: "ddl_statements", label: "DDL" }, { k: "users", label: "Users" }, { k: "last_at", label: "Last" }]} /></Part>
      <Part title="Tasks that use it" s={tk}><Rows p={p} s={tk} sort="runs" n={10} noun="tasks" cols={[{ k: "task_full_name", label: "Task", link: "task" }, { k: "link_kind", label: "It" }, { k: "runs", label: "Runs" }, { k: "last_at", label: "Last" }]} /></Part>
      {!tk.rows && byTask.length > 0 && <p className="k-sm">{`Tasks seen in its queries: ${byTask.slice(0, 5).map((t) => t.split(".").pop()).join(", ")}${byTask.length > 5 ? ` and ${fmtInt(byTask.length - 5)} more` : ""}.`}</p>}
      <Part title="Its columns, as queries use them" s={col}><Rows p={p} s={col} sort="queries" n={10} noun="columns" cols={[{ k: "column_name", label: "Column" }, { k: "access_type", label: "Used in" }, { k: "queries", label: "Queries" }, { k: "prune_pct", label: "Partitions skipped" }]} /></Part>
      {calls.rows && calls.rows.length > 0 && <Part title="Its calls" s={calls} open><Rows p={p} s={calls} sort="started_at" n={10} noun="calls" cols={[{ k: "started_at", label: "When", kind: "text" }, U, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "elapsed_s", label: "Took" }, { k: "est_usd_list", label: "Spend" }]} /></Part>}
    </div>
  );
}

const LOG = "sf_use_access_log";
// what a read of each kind is, and which table-only parts say nothing about it, in one line
const READ_WORD: Record<string, string> = { view: "Reads", procedure: "Calls", function: "Calls", stage: "Reads and loads", stream: "Reads", pipe: "Loads", task: "Uses" };
export const NOT_FOR: Record<string, string> = {
  view: "A view holds no data and is never written: it has no writes, DML or storage. Snowflake prices a query, not the view; the cost, query patterns and columns sit on the tables behind it (Lineage).",
  procedure: "A procedure is called, not read or written: what it reads and writes is on those tables, and its runs below are its calls.",
  function: "A function is called inside queries: it has no writes, storage or columns of its own.",
  stage: "A stage holds files, not rows: no DML, query patterns or columns; loads from it show on the tables they fill (Lineage).",
  stream: "A stream is read to consume changes; its table is written, not the stream. Staleness is under Pipelines.",
  pipe: "A pipe loads files into a table: its loads show on that table and under Pipelines.",
  task: "A task runs statements: its runs, failures and cost are under Pipelines; what it reads and writes is on those tables.",
};

/** Any object's use from the access log: totals, a month at a time, reads, writes and DDL a day, and who. */
export function ObjectActivity({ name, kind, p }: { name: string; kind: string; p: ScreenProps }) {
  const m = { match: [`object_fqn:${name}`], also: ["write_queries", "ddl_queries"] };
  const byDay = useFindingAgg(p.findingsById[LOG] ? LOG : null, p.filters.window, p.filters.accountIds, ["bucket_start"], "sum", "read_queries", m);
  const byUser = useFindingAgg(p.findingsById[LOG] ? LOG : null, p.filters.window, p.filters.accountIds, ["user_name"], "sum", "read_queries", { ...m, top: 10 });
  if (!p.findingsById[LOG]) return <p className="k-sm k-mut">Its use is not in this export: the access log (sf_use_access_log) did not run.</p>;
  if (byDay.phase === "loading") return <LoadingRows rows={3} />;
  const groups: Row[] = (byDay.data && byDay.data.groups) || [];
  if (!groups.length) return <p className="k-sm k-mut">{`No use of it recorded in the access log in this period.`}</p>;
  const day = new Map<string, { r: number; w: number; d: number }>();
  groups.forEach((g) => { const k = String(g.key[0]).slice(0, 10), x = day.get(k) || { r: 0, w: 0, d: 0 }; x.r += numOrZero(g.value); x.w += numOrZero(g.also && g.also.write_queries); x.d += numOrZero(g.also && g.also.ddl_queries); day.set(k, x); });
  const days = windowDayList(p.meta, p.filters.window, day.keys()), partial = datesOf(p.meta, p.filters.window).partialDay;
  const tot = [...day.values()].reduce((a, x) => ({ r: a.r + x.r, w: a.w + x.w, d: a.d + x.d }), { r: 0, w: 0, d: 0 });
  const month = new Map<string, number>(); day.forEach((x, k) => month.set(k.slice(0, 7), (month.get(k.slice(0, 7)) || 0) + x.r + x.w + x.d));
  const read = READ_WORD[kind] || "Reads", writable = kind === "table";
  const users: Row[] = (byUser.data && byUser.data.groups) || [];
  const series = [{ key: "r", label: read.toLowerCase(), color: "var(--p4)", values: days.map((d) => day.get(d)?.r ?? null) },
    ...(writable || tot.w ? [{ key: "w", label: "writes (DML)", color: "var(--p6)", values: days.map((d) => day.get(d)?.w ?? null) }] : []),
    { key: "d", label: "DDL", color: "var(--p5)", values: days.map((d) => day.get(d)?.d ?? null) }];
  return (
    <div>
      <div className="k-facts">
        <Fact k={read} v={fmtInt(tot.r)} n="from the access log" />
        {(writable || tot.w > 0) && <Fact k="Written (DML)" v={fmtInt(tot.w)} />}
        <Fact k="Changed (DDL)" v={fmtInt(tot.d)} />
        <Fact k="A month" v={[...month].sort().map(([k, v]) => `${k}: ${fmtInt(v)}`).join(" · ")} n="all uses" />
      </div>
      <StackDays days={days} fmt={fmtInt} height={110} partial={partial} label={`${read}, writes and DDL a day`} series={series} />
      {users.length > 0 && <p className="k-sm">{`Most use by: ${users.slice(0, 5).map((g) => `${String(g.key[0])} (${fmtInt(numOrZero(g.value) + numOrZero(g.also && g.also.write_queries) + numOrZero(g.also && g.also.ddl_queries))})`).join(", ")}${users.length > 5 ? " …" : ""}.`}</p>}
      {NOT_FOR[kind] && <p className="k-sm k-mut">{NOT_FOR[kind]}</p>}
    </div>
  );
}
