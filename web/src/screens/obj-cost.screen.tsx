// web/src/screens/obj-cost.screen.tsx -- Objects > Cost: the tables that cause the query cost (each query's cost is split over the tables it
// touches), by database and schema, their storage apart (per month).
import { fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { Linked } from "../components/pics";
import { DrawerBus } from "../components/drawer";
import { ObjectLink } from "../components/kit";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { useSrc } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, byValue, cash, checksPart, idsOf, n1, pct, say, sumOf, shortName, tab, totalOf, usd } from "./topic_kit";
import { TIME_COLS } from "./time_went";
import type { Block, Col } from "./topic_kit";
import { Split } from "./obj_parts";
import { isOn } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "obj-cost", ID = "sf_storage_table_compute_cost";
const fqn = (r: Row) => [r.database_name, r.schema_name, r.table_name].filter(Boolean).join(".");
const isTable = (r: Row) => r.row_level === "table" && !isOn(r.is_total_row);
const NAME: Col = { k: "table_name", label: "Table", width: "minmax(180px, 2fr)", value: (r) => fqn(r), render: (r) => <ObjectLink kind="table" id={fqn(r)} name={fqn(r)} gone={isOn(r.table_dropped)} /> };
const MONEY: (string | Col)[] = [{ k: "est_compute_usd_list", label: "Query cost" }, { k: "est_read_usd_list", label: "Reading" }, { k: "est_write_usd_list", label: "Writing" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "storage_gb", label: "Size" }, { k: "est_storage_usd_month", label: "Storage a month" }];
const TABLES: Block[] = [{ id: ID, noun: ["table", "tables"], sort: "est_compute_usd_list", n: 40, keyCol: "table_name", keep: isTable, cols: [NAME, ...MONEY], title: (rows) => `${n1(rows.length, "table")} with a query cost` }];
const FULL: Block[] = [
  { id: ID, noun: ["database", "databases"], sort: "est_compute_usd_list", n: 40, keyCol: "database_name", keep: (r) => r.row_level === "database", cols: [{ k: "database_name", label: "Database", link: "database" }, { k: "tables", label: "Tables" }, ...MONEY], title: (rows) => { const t = sumOf(rows, (r) => usd(r, "est_compute_usd_list")), w = [...rows].sort(byValue((r) => usd(r, "est_compute_usd_list")))[0]; return t && w ? `${w.database_name} is ${pct((100 * (usd(w, "est_compute_usd_list") ?? 0)) / t)} of the query cost of tables` : null; } },
  { id: "sf_chg_by_database_schema", noun: ["database", "databases"], sort: "est_total_usd_list", n: 40, keyCol: "database_name", keep: (r) => r.row_kind === "database", cols: [{ k: "database_name", label: "Database", link: "database" }, { k: "queries", label: "Queries" }, { k: "distinct_users", label: "Users" }, { k: "est_query_usd_list", label: "Queries" }, { k: "est_serverless_usd_list", label: "Serverless" }, { k: "est_storage_usd_window", label: "Storage" }, { k: "est_total_usd_list", label: "All" }, { k: "share_of_total_pct", label: "Share" }], title: () => "Query, serverless and storage cost, where the query ran" },
];
const SHARE: Block[] = [{ id: ID, noun: ["schema", "schemas"], sort: "est_compute_usd_list", n: 40, keyCol: "schema_name", keep: (r) => r.row_level === "schema", cols: [{ k: "schema_name", label: "Schema", width: "minmax(180px, 2fr)", value: (r) => `${r.database_name}.${r.schema_name}`, render: (r) => `${r.database_name}.${r.schema_name}` }, { k: "tables", label: "Tables" }, ...MONEY], title: (rows) => `${n1(rows.length, "schema")} with a query cost` }];
const STO: Block[] = [{ id: ID, noun: ["table", "tables"], sort: "est_storage_usd_month", n: 40, keyCol: "table_name", keep: isTable, cols: [NAME, { k: "storage_gb", label: "Size" }, { k: "est_storage_usd_month", label: "Storage a month" }, { k: "est_compute_usd_list", label: "Query cost" }, { k: "read_queries", label: "Reads" }], title: (rows) => { const z = rows.filter((r) => !Number(r.read_queries)), m = sumOf(z, (r) => usd(r, "est_storage_usd_month")); return m ? `${cash(m)} a month stores tables no query read in this period` : null; } }];
const HOW: Block[] = [{ id: "sf_use_table_heaviest", noun: ["table", "tables"], sort: "exec_s",
  about: "The tables behind the longest run time, the most partitions read, the most full reads or the most spill; a ranking, nothing is flagged. Run time and spill are of the whole query, so a query that reads three tables counts in full on all three: never add the rows. Read all of it counts runs of query patterns that read most of the table, and only for tables of 1,000 partitions or more per run.", cols: [{ k: "table_fqn", label: "Table", link: "table", width: "minmax(180px, 2fr)" }, { k: "queries", label: "Queries" }, { k: "exec_s", label: "Run time" }, { k: "avg_exec_s", label: "Each" }, { k: "partitions_scanned", label: "Partitions read" }, { k: "full_scan_queries", label: "Read all of it" }, { k: "spilled_gb", label: "Spilled" }, ...TIME_COLS], title: () => "The same tables by run time, as a second look at the split" }];
const IDS = [...idsOf(TABLES, FULL, HOW), "sf_storage_clustering_value", "sf_storage_clustering_key_mismatch", "sf_storage_unread_table_writes", "sf_dt_unread_refresh_cost"];

function Main(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, s = useSrc(ID, f, by), dt = useSrc("sf_dt_unread_refresh_cost", f, by);
  const rows = [...(s.rows || [])].filter(isTable).sort(byValue((r) => usd(r, "est_compute_usd_list"))), total = totalOf(s, (r) => usd(r, "est_compute_usd_list"), isTable), read = totalOf(s, (r) => usd(r, "est_read_usd_list"), isTable), write = totalOf(s, (r) => usd(r, "est_write_usd_list"), isTable);
  const top = rows.slice(0, 5), topUsd = sumOf(top, (r) => usd(r, "est_compute_usd_list")), max = Math.max(1, ...top.map((r) => usd(r, "est_compute_usd_list") ?? 0)), rest = rows.slice(5), dead = totalOf(dt, (r) => usd(r, "est_wasted_usd_list"), (r) => r.status === "CRITICAL" || r.status === "WARN");
  const h = total == null ? missing("The query cost of tables", s.why || "the list is cut") : !rows.length ? say("No table has a query cost in this period.") : say(B(fmtInt(top.length)), ` of ${n1(rows.length, "table")} cause `, B(pct((100 * (topUsd ?? 0)) / (total || 1))), " of the query cost of tables: ", B(cash(topUsd ?? 0)), ".");
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={s.loading || dt.loading} h={h}
      facts={<>
        <Fact k={`All ${fmtInt(rows.length)} tables, a part of warehouse spend`} v={money(total, s.why || "the list is cut")} n={read != null && write != null ? `reading ${cash(read)}, writing ${cash(write)}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "tables" })} />
        <Fact k="The dearest table" v={top[0] ? cash(usd(top[0], "est_compute_usd_list") ?? 0) : money(null, s.why)} n={top[0] ? String(top[0].table_name) : undefined} />
        <Fact k="Dynamic tables nobody reads" v={dt.rows ? (dt.cut ? money(null, "the list is cut") : money(dead ?? 0)) : money(null, dt.why)} n="their refreshes, in this period" onClick={() => p.goTo({ tab: "pipe-dynamic", subtab: "spend" })} />
      </>}
      title={top[0] && total ? `${top[0].table_name} is the dearest: ${cash(usd(top[0], "est_compute_usd_list") ?? 0)}, ${(usd(top[0], "est_write_usd_list") ?? 0) > (usd(top[0], "est_read_usd_list") ?? 0) ? "most of it writing" : "most of it reading"}` : "Tables by query cost"} of="Each query's cost is split over the tables it touches" go={<GoPart p={p} topic={TOPIC} part="chain">See the chains</GoPart>}
      picture={!s.rows ? <Gone title="Cost by table is not shown" why={s.why} /> : (
        <><div className="k-key k-mb"><span><i style={{ background: "var(--d1)" }} />reading</span><span><i style={{ background: "var(--d2)" }} />writing</span></div>
          <CxTable ariaLabel="Query cost by table" noun="tables" cols={[{ label: "Table", width: "minmax(200px, 1.2fr)" }, { label: "Query cost", width: "minmax(320px, 3fr)" }, { label: "Reads", num: true }, { label: "Writes", num: true }]} empty="The check ran and found none."
            rows={[...top.map((r) => ({ key: fqn(r), onOpen: () => DrawerBus.open({ id: ID, col: "table_name", val: String(r.table_name) } as any), cells: [<ObjectLink key="t" kind="table" id={fqn(r)} name={String(r.table_name)} goTo={p.goTo} />, <span key="b" className="k-tk-segbar"><Split title={String(r.table_name)} max={max} parts={[{ v: usd(r, "est_read_usd_list") ?? 0, color: "var(--d1)", name: `reading ${cash(usd(r, "est_read_usd_list") ?? 0)}` }, { v: usd(r, "est_write_usd_list") ?? 0, color: "var(--d2)", name: `writing ${cash(usd(r, "est_write_usd_list") ?? 0)}` }]} /><b className="k-num">{cash(usd(r, "est_compute_usd_list") ?? 0)}</b></span>, fmtInt(Number(r.read_queries) || 0), fmtInt(Number(r.write_queries) || 0)] })),
              ...(rest.length && total != null ? [{ key: "rest", cells: [<span key="r" className="k-mut">{`other ${fmtInt(rest.length)}`}</span>, <b key="b" className="k-num">{cash(total - (topUsd ?? 0))}</b>, "", ""] }] : [])]} /></>)} />
  );
}
/** The dear tables and the ones copied from and into them. */
function Chain(p: ScreenProps) {
  const s = useSrc(ID, p.filters, p.findingsById), l = useSrc("sf_lin_copied_links", p.filters, p.findingsById), top = new Set([...(s.rows || [])].filter(isTable).sort(byValue((r) => usd(r, "est_compute_usd_list"))).slice(0, 12).map(fqn));
  const links = (l.rows || []).filter((r) => top.has(String(r.source_fqn)) || top.has(String(r.target_fqn))).map((r) => ({ from: shortName(r.source_fqn), to: shortName(r.target_fqn), value: Number(r.queries) || 1, bad: top.has(String(r.source_fqn)) && top.has(String(r.target_fqn)) })).slice(0, 40);
  const both = links.filter((x) => x.bad).length;
  return (
    <SubTab p={p} title={s.loading || l.loading ? "…" : !l.rows ? "Links between tables are not shown" : both ? `${n1(both, "link")} join two of the dearest tables: their cost is one chain` : "No two of the dearest tables are copied from each other"}>
      {l.rows ? <Section title="What the dearest tables are copied from and into" of="red: both ends are among the 12 dearest"><Linked links={links} left="from" right="into" fmt={fmtInt} unit="queries" cut={links.length === 40} /></Section> : !l.loading && <Gone title="Not shown" why={l.why} />}
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "chain", label: "Chains", View: Chain }, tab("tables", "By table", TABLES), tab("full", "By database, tables only", FULL), tab("share", "Share per schema", SHARE), tab("sto", "Storage of tables", STO), tab("how", "Run time", HOW), checksPart(TOPIC, IDS)],
  replaces: { "cost.objects": "main" },
};
