// web/src/screens/obj-databases.screen.tsx -- Objects > Databases & schemas: one row per database with its cost, size, growth, use, open
// sensitive columns and failed loads, each from its own check, then the same by schema.
import { fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { DrawerBus } from "../components/drawer";
import { LoadingRows, ObjectLink } from "../components/kit";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { useSrc } from "./totals";
import { B, GoPart, MainTab, SubTab, cash, checksPart, gb, idsOf, n1, pct, say, tab, totalOf, usd } from "./topic_kit";
import { SIZE_PARTS, partGb, sizeKey, useGroupSizes } from "./table_size";
import type { Block } from "./topic_kit";
import { Split, tb } from "./obj_parts";
import { isOn, num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "obj-databases", COST = "sf_chg_by_database_schema", USE = "sf_use_database_activity", GROW = "sf_storage_growth_by_database", OPEN = "sf_gov_sensitive_columns_unprotected";
const SCH: Block[] = [
  { id: USE, noun: ["schema", "schemas"], sort: "read_queries", n: 40, keyCol: "schema_name", keep: (r) => r.row_level === "schema" && !isOn(r.is_total_row), cols: [{ k: "schema_name", label: "Schema", width: "minmax(200px, 2fr)", value: (r) => `${r.database_name}.${r.schema_name}`, render: (r) => `${r.database_name}.${r.schema_name}` }, { k: "schema_owner", label: "Owner", link: "role" }, { k: "live_tables", label: "Tables" }, { k: "tables_read", label: "Read" }, { k: "tables_written", label: "Written" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "readers", label: "Readers" }, { k: "storage_gb", label: "Size" }, { k: "est_storage_usd_month", label: "Storage a month" }, { k: "never_used", label: "Never used" }],
    title: (rows) => `${n1(rows.filter((r) => isOn(r.never_used)).length, "schema")} of ${fmtInt(rows.length)} were not used in this period` },
  { id: COST, noun: ["schema", "schemas"], sort: "est_total_usd_list", n: 40, keyCol: "schema_name", keep: (r) => r.row_kind === "schema", cols: [{ k: "schema_name", label: "Schema", width: "minmax(200px, 2fr)", value: (r) => `${r.database_name}.${r.schema_name}`, render: (r) => `${r.database_name}.${r.schema_name}` }, { k: "queries", label: "Queries" }, { k: "distinct_users", label: "Users" }, { k: "est_query_usd_list", label: "Queries" }, { k: "est_serverless_usd_list", label: "Serverless" }, { k: "est_storage_usd_window", label: "Storage" }, { k: "est_total_usd_list", label: "All" }], title: () => "Cost by schema, where the query ran" },
  { id: "sf_storage_schema_sprawl", noun: ["schema", "schemas"], sort: "total_bytes", cols: [{ k: "schema_fqn", label: "Schema", width: "minmax(200px, 2fr)" }, { k: "base_tables", label: "Tables" }, { k: "empty_tables", label: "Empty" }, { k: "unread_tables", label: "Not read" }, { k: "total_bytes", label: "Size" }, { k: "idle_days", label: "Idle days" }, { k: "waste_reason", label: "Why" }] },
];
const WHAT: Block[] = [
  { id: "sf_acct_object_counts", noun: ["kind", "kinds"], sort: "object_count", n: 40, keyCol: "object_type", cols: [{ k: "object_type", label: "Kind" }, { k: "object_subtype", label: "Of" }, { k: "object_count", label: "How many" }, { k: "database_count", label: "Databases" }, { k: "source", label: "Read from" }], title: (rows) => `${n1(rows.length, "kind of object", "kinds of object")} in this account` },
  { id: "table_inventory_type", noun: ["row", "rows"], sort: "table_bytes", keyCol: "table_type", cols: [{ k: "table_catalog", label: "Database", link: "database" }, { k: "table_schema", label: "Schema" }, { k: "table_type", label: "Kind" }, { k: "data_source_format", label: "Format" }, { k: "table_count", label: "Tables" }, { k: "table_bytes", label: "Size" }] },
];
const IDS = [...idsOf(SCH, WHAT), GROW];

interface Db { name: string; q: number | null; s: number | null; st: number | null; all: number | null; size: number | null; grow: number | null; reads: number | null; writes: number | null; readers: number | null; open: number | null; failed: number | null; never: boolean }
function useDbs(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, c = useSrc(COST, f, by), u = useSrc(USE, f, by), g = useSrc(GROW, f, by), o = useSrc(OPEN, f, by), l = useSrc("sf_load_copy_errors", f, by);
  const cm = new Map((c.rows || []).filter((r) => r.row_kind === "database").map((r) => [String(r.database_name), r])), um = new Map((u.rows || []).filter((r) => r.row_level === "database" && !isOn(r.is_total_row)).map((r) => [String(r.database_name), r])), gm = new Map((g.rows || []).map((r) => [String(r.database_name), r]));
  const count = (rows: Row[] | null, v: (r: Row) => number) => { const m = new Map<string, number>(); (rows || []).forEach((r) => m.set(String(r.database_name), (m.get(String(r.database_name)) || 0) + v(r))); return m; };
  const om = count(o.rows && o.rows.filter((r) => !isOn(r.is_masked)), () => 1), lm = count(l.rows, (r) => num(r.failed_files) ?? 0);
  const names = [...new Set([...cm.keys(), ...um.keys(), ...gm.keys()])].filter((n) => n && n !== "null");
  const list = names.map((name): Db => { const a = cm.get(name), b = um.get(name), d = gm.get(name); return { name, q: a ? usd(a, "est_query_usd_list") : null, s: a ? usd(a, "est_serverless_usd_list") : null, st: a ? usd(a, "est_storage_usd_window") : null, all: a ? usd(a, "est_total_usd_list") : null, size: d ? num(d.end_tb) : b ? (num(b.storage_gb) ?? 0) / 1024 : null, grow: d ? num(d.growth_pct) : null, reads: b ? num(b.read_queries) : null, writes: b ? num(b.write_queries) : null, readers: b ? num(b.readers) : null, open: o.rows && !o.cut ? om.get(name) || 0 : null, failed: l.rows && !l.cut ? lm.get(name) || 0 : null, never: !!b && isOn(b.never_used) }; })
    .sort((x, y) => (y.all ?? -1) - (x.all ?? -1) || x.name.localeCompare(y.name));
  const total = totalOf(c, (r) => usd(r, "est_total_usd_list"), (r) => r.row_kind === "database" && r.database_name != null);
  return { list, total, c, u, g, o, loading: [c, u, g, o, l].some((s) => s.loading) };
}
/** The four parts together, so they add up; the daily average of the bill when a database has no live table. */
function sizeOf(parts: Row | undefined, avgTb: number | null): string {
  const v = parts ? SIZE_PARTS.map((x) => partGb(parts, x)).filter((x): x is number => x != null) : [];
  const g = v.length ? v.reduce((a, x) => a + x, 0) : avgTb == null ? null : avgTb * 1024;
  return g == null ? "–" : g >= 1024 ? tb(g / 1024) : gb(g);
}
function Table({ p, list, n }: { p: ScreenProps; list: Db[]; n: number }) {
  const sizes = useGroupSizes(true, p.filters, p.findingsById), max = Math.max(1, ...list.map((d) => d.all ?? 0)), i = (v: number | null) => (v == null ? "–" : fmtInt(v));
  return (
    <><div className="k-key k-mb"><span><i style={{ background: "var(--d1)" }} />queries</span><span><i style={{ background: "var(--accent)" }} />serverless</span><span><i style={{ background: "var(--d2)" }} />storage</span></div>
      <CxTable ariaLabel="Databases" noun="databases" n={n} minWidth={1500} cols={[{ label: "Database", width: "minmax(180px, 1.2fr)" }, { label: "Cost in this period", width: "minmax(260px, 2.2fr)" }, { label: "Size", num: true }, ...SIZE_PARTS.map((x) => ({ label: <span title={x.help}>{x.label}</span>, num: true })), { label: "Growth", num: true }, { label: "Reads", num: true }, { label: "Writes", num: true }, { label: "Readers", num: true }, { label: "Sensitive, no mask", num: true }, { label: "Failed files", num: true }]}
        rows={list.map((d) => ({ key: d.name, onOpen: () => DrawerBus.open({ id: COST, col: "database_name", val: d.name } as any), cells: [<ObjectLink key="n" kind="database" id={d.name} name={d.name} goTo={p.goTo} />,
          <span key="b" className="k-tk-segbar"><Split title={d.name} max={max} parts={[{ v: d.q ?? 0, color: "var(--d1)", name: `queries ${cash(d.q ?? 0)}` }, { v: d.s ?? 0, color: "var(--accent)", name: `serverless ${cash(d.s ?? 0)}` }, { v: d.st ?? 0, color: "var(--d2)", name: `storage ${cash(d.st ?? 0)}` }]} /><b className="k-num">{d.all == null ? "–" : cash(d.all)}</b></span>,
          sizeOf(sizes.get(sizeKey(d.name)), d.size), ...SIZE_PARTS.map((x) => { const v = partGb(sizes.get(sizeKey(d.name)), x); return v == null ? "–" : v ? gb(v) : "0"; }), d.grow == null ? "–" : `${d.grow >= 0 ? "+" : "−"}${pct(Math.abs(d.grow))}`, i(d.reads), i(d.writes), i(d.readers), i(d.open), i(d.failed)] }))} foot="Cost: queries that ran in the database. Cost of tables is another measure, under Objects, Cost." /></>
  );
}
function Main(p: ScreenProps) {
  const w = useDbs(p), top = w.list[0], grow = [...w.list].filter((d) => (d.grow ?? 0) >= 25 && (d.size ?? 0) >= 0.5).sort((a, b) => (b.grow! * b.size!) - (a.grow! * a.size!))[0], open = [...w.list].sort((a, b) => (b.open ?? -1) - (a.open ?? -1))[0], openAll = w.list.reduce((a, d) => a + (d.open ?? 0), 0), never = w.list.filter((d) => d.never), four = w.list.slice(0, 4), fourUsd = four.reduce((a, d) => a + (d.all ?? 0), 0);
  const h = !top || top.all == null ? missing("The cost of databases", w.c.why) : say("Database ", B(top.name), " costs ", B(cash(top.all)), ...(grow ? ["; ", B(grow.name), " grew ", B(pct(grow.grow!))] : []), ".");
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS.concat(OPEN, "sf_storage_retention_policy")} loading={w.loading} h={h} rule="money first, then open data and what nobody uses. Not added up."
      facts={<>
        <Fact k="Largest cost" v={top && top.all != null ? cash(top.all) : money(null, w.c.why)} n={top && top.all != null && w.total ? `${pct((100 * top.all) / w.total)} of ${cash(w.total)} of all databases` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "all" })} />
        <Fact k="Sensitive columns without a mask" v={w.o.rows && !w.o.cut ? n1(openAll, "column") : money(null, w.o.why || "the list is cut")} n={open && (open.open ?? 0) > 0 ? `${fmtInt(open.open!)} in ${open.name}, the most` : undefined} onClick={() => p.goTo({ tab: "gov-sensitive" })} />
        <Fact k="Not used in this period" v={w.u.rows ? n1(never.length, "database") : money(null, w.u.why)} n={never.length ? never.slice(0, 3).map((d) => d.name).join(", ") : undefined} />
      </>}
      title={w.total && four.length ? `${n1(four.length, "database")} make ${pct((100 * fourUsd) / w.total)} of the cost` : "Databases by cost"} go={<GoPart p={p} topic={TOPIC} part="all">{`All ${fmtInt(w.list.length)}`}</GoPart>}
      picture={w.list.length ? <Table p={p} list={w.list.slice(0, 8)} n={8} /> : <Gone title="Databases are not shown" why={w.c.why || w.u.why} />} />
  );
}
function All(p: ScreenProps) {
  const w = useDbs(p);
  return <SubTab p={p} title={w.loading ? "…" : `${n1(w.list.length, "database")}, the dearest first`}><section className="k-sec">{w.loading ? <LoadingRows rows={6} /> : <Table p={p} list={w.list} n={100} />}</section></SubTab>;
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "all", label: "Databases", View: All }, tab("sch", "Schemas", SCH), tab("what", "What each level tells", WHAT), checksPart(TOPIC, IDS)],
  replaces: { "activity.databases": "main", "activity.schemas": "sch" },
};
