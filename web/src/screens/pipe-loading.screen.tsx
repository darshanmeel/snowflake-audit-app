// web/src/screens/pipe-loading.screen.tsx -- Pipelines > Loading: rows that did not load, the pipe behind them and the table they miss in;
// then every pipe, time to land, cost, streaming, small files, external and Iceberg tables.
import { fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { Linked } from "../components/pics";
import { DrawerBus } from "../components/drawer";
import { ObjectLink } from "../components/kit";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { useSrc } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, cash, checksPart, desc, idsOf, n1, pct, say, shortName, tab, totalOf, usd } from "./topic_kit";
import type { Action } from "../components/kit";
import type { Block, Col } from "./topic_kit";
import { brokenActions } from "./today_actions";
import { useToday } from "./today_hooks";
import { num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "pipe-loading";
const PIPE: Col = { k: "pipe_full_name", label: "Pipe", link: "object", width: "minmax(170px, 1.6fr)" };
const TABLE: Col = { k: "table_full_name", label: "Table", link: "table", width: "minmax(160px, 1.6fr)" };
const bad = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";
/** Rows as people say them. */
export const rowsText = (v: number) => (v >= 1e9 ? `${(v / 1e9).toFixed(1)} billion` : v >= 1e6 ? `${(v / 1e6).toFixed(1)} million` : fmtInt(v));
const short = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : fmtInt(v));

const TABLES: Block[] = [{ id: "sf_load_copy_errors", noun: ["load", "loads"], sort: "error_rows", n: 30, keyCol: "table_full_name", cols: [TABLE, PIPE, { k: "load_kind", label: "Kind" }, { k: "files", label: "Files" }, { k: "failed_files", label: "Failed" }, { k: "partial_files", label: "In part" }, { k: "failed_or_partial_pct", label: "Share" }, { k: "rows_loaded", label: "Rows loaded" }, { k: "error_rows", label: "Rows missing" }, { k: "last_error_message", label: "Last error", width: "minmax(180px, 1.8fr)" }, { k: "last_error_time", label: "Seen" }] }];
const PIPES: Block[] = [
  { id: "sf_pipe_invalid_or_unnotified", noun: ["pipe", "pipes"], sort: "failed_files", n: 30, cols: [PIPE, { k: "finding", label: "Finding" }, { k: "files", label: "Files" }, { k: "failed_files", label: "Failed" }, { k: "partial_files", label: "In part" }, { k: "error_integration", label: "Sends alerts to" }, { k: "auto_ingest", label: "Loads by itself" }, { k: "pipe_owner", label: "Owner", link: "role" }, { k: "invalid_reason", label: "Why it is invalid" }],
    title: (rows) => { const f = rows.filter((r) => r.finding === "failing_unnotified"); return f.length ? `${n1(f.length, "pipe")} fail and tell nobody` : "No pipe fails without telling somebody"; } },
  { id: "sf_pipe_inactive", noun: ["pipe", "pipes"], sort: "days_since_load", cols: [PIPE, { k: "target_table", label: "Into", link: "table" }, { k: "last_load_time", label: "Last load" }, { k: "days_since_load", label: "Days since" }, { k: "credits_in_lookback", label: "Credits" }, { k: "last_copy_status", label: "Last copy" }, { k: "inactive_reason", label: "To know", width: "minmax(180px, 1.8fr)" }] },
];
const TIME: Block[] = [{ id: "sf_load_snowpipe_latency", noun: ["pipe", "pipes"], sort: "p95_latency_seconds", keyCol: "pipe_display_name", cols: [{ k: "pipe_display_name", label: "Pipe", width: "minmax(170px, 1.6fr)" }, TABLE, { k: "files", label: "Files" }, { k: "p50_latency_seconds", label: "Typical" }, { k: "p95_latency_seconds", label: "Slow (p95)" }, { k: "max_latency_seconds", label: "Slowest" }, { k: "last_load_time", label: "Last load" }, { k: "performance_reason", label: "To know" }] }];
const COST: Block[] = [
  { id: "sf_pipe_cost_and_files", noun: ["pipe", "pipes"], sort: "est_pipe_usd_list", cols: [PIPE, { k: "files_inserted", label: "Files" }, { k: "gb_inserted", label: "Loaded" }, { k: "avg_file_mb", label: "MB a file" }, { k: "est_pipe_usd_list", label: "Spend" }, { k: "est_prev_usd_list", label: "Before" }, { k: "est_usd_per_gb", label: "Per GB" }, { k: "pipe_reason", label: "To know" }],
    title: (rows, s) => { const t = totalOf(s, (r) => usd(r, "est_pipe_usd_list")), w = [...rows].sort(desc("est_pipe_usd_list"))[0]; return t ? `Pipes cost ${cash(t)}; ${shortName(w.pipe_full_name)} is ${pct((100 * (usd(w, "est_pipe_usd_list") ?? 0)) / t)} of it` : null; } },
  { id: "sf_load_bulk_copy_vs_snowpipe", noun: ["warehouse and user", "warehouses and users"], sort: "est_saving_usd_list", cols: [{ k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "user_name", label: "Who", link: "user" }, { k: "copies_per_day", label: "COPY a day" }, { k: "median_exec_s", label: "Typical COPY" }, { k: "median_mb", label: "MB each" }, { k: "verdict", label: "Verdict" }, { k: "est_saving_usd_list", label: "Saving" }] },
  { id: "sf_load_copy_listing_overhead", noun: ["warehouse and user", "warehouses and users"], sort: "list_minutes", cols: [{ k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "user_name", label: "Who", link: "user" }, { k: "copies", label: "COPY runs" }, { k: "list_minutes", label: "Listing files" }, { k: "list_pct", label: "Of their time" }, { k: "median_list_s", label: "Typical listing" }] },
];
const STREAM: Block[] = [
  { id: "sf_load_streaming_cost", noun: ["object", "objects"], sort: "est_streaming_usd_list", keyCol: "object_name", cols: [{ k: "object_name", label: "Streaming into" }, { k: "cost_kind", label: "Kind" }, { k: "rows_ingested", label: "Rows" }, { k: "gb_ingested", label: "Loaded" }, { k: "active_hours", label: "Active", kind: "hours" }, { k: "est_streaming_usd_list", label: "Spend" }, { k: "est_prev_usd_list", label: "Before" }, { k: "est_usd_per_gb", label: "Per GB" }, { k: "cost_reason", label: "To know" }] },
  { id: "sf_load_streaming_channel_errors", noun: ["channel", "channels"], sort: "error_rows_window", cols: [{ k: "channel_full_name", label: "Channel" }, TABLE, { k: "inserted_rows_window", label: "Rows in" }, { k: "error_rows_window", label: "Rows missing" }, { k: "error_pct", label: "Share" }, { k: "hours_since_last_snapshot", label: "Since last seen", kind: "hours" }, { k: "max_latency_seconds", label: "Slowest" }, { k: "risk_reason", label: "To know" }] },
];
const SMALL: Block[] = [{ id: "sf_load_small_files", noun: ["load", "loads"], sort: "files", keyCol: "table_full_name", cols: [TABLE, PIPE, { k: "files", label: "Files" }, { k: "files_per_day", label: "A day" }, { k: "p50_file_mb", label: "Typical MB" }, { k: "small_file_pct", label: "Small files" }, { k: "files_at_100mb", label: "Files at 100 MB" }, { k: "total_gb", label: "Loaded" }, { k: "small_file_reason", label: "To know" }],
  title: (rows) => { const f = rows.filter(bad); return f.length ? `${n1(f.length, "load")} come in files too small` : "No load comes in files too small"; } }];
const EXT: Block[] = [
  { id: "sf_obj_external_tables", noun: ["external table", "external tables"], sort: "read_queries", cols: [{ k: "table_fqn", label: "External table", link: "table", width: "minmax(170px, 1.6fr)" }, { k: "stage", label: "Stage" }, { k: "file_format", label: "Format" }, { k: "auto_refresh", label: "Refreshes itself" }, { k: "is_invalid", label: "Broken" }, { k: "invalid_reason", label: "Why" }, { k: "last_refreshed_on", label: "Last refresh" }, { k: "read_queries", label: "Reads" }, { k: "reasons", label: "To know" }],
    title: (rows) => { const f = rows.filter((r) => r.is_invalid === true); return f.length ? `${n1(f.length, "external table")} ${f.length === 1 ? "is" : "are"} broken` : null; } },
  { id: "sf_obj_iceberg_tables", noun: ["Iceberg table", "Iceberg tables"], sort: "gb", cols: [{ k: "table_fqn", label: "Iceberg table", link: "table", width: "minmax(170px, 1.6fr)" }, { k: "catalog_name", label: "Catalog" }, { k: "externally_managed", label: "Kept outside" }, { k: "auto_refresh", label: "Refreshes itself" }, { k: "refresh_state", label: "State" }, { k: "days_since_change", label: "Days since change" }, { k: "gb", label: "Size" }, { k: "read_queries", label: "Reads" }, { k: "reasons", label: "To know" }] },
  { id: "sf_obj_iceberg_compaction_cost", noun: ["Iceberg table", "Iceberg tables"], sort: "est_compaction_usd_list", cols: [{ k: "table_fqn", label: "Iceberg table", link: "table" }, { k: "table_gb", label: "Size" }, { k: "read_queries", label: "Reads" }, { k: "est_compaction_usd_list", label: "Compaction" }, { k: "est_prev_usd_list", label: "Before" }, { k: "est_wasted_usd_list", label: "Nobody reads" }, { k: "waste_reason", label: "Why" }] },
];
const IDS = idsOf(TABLES, PIPES, TIME, COST, STREAM, SMALL, EXT);

const label = (r: Row) => (r.pipe_full_name ? shortName(r.pipe_full_name) : `load into ${shortName(r.table_full_name)}`);
/** The load that misses the most rows comes first, then the failing ones. */
function leadLoad(r: Row | undefined, rest: Action[]): Action[] {
  if (!r) return rest.slice(0, 3);
  const name = r.pipe_full_name ? `pipe ${shortName(r.pipe_full_name)}` : `the load of ${shortName(r.table_full_name)}`;
  return [{ key: "most-missing", do: `Fix what stops ${name}`, why: String(r.last_error_message || "the error is not recorded"), amount: `${rowsText(num(r.error_rows)!)} rows`, basis: "missing", kind: "risk" as const, effort: null,
    steps: ["Open the file the error names and compare it with the table and the file format.", "Fix the format, the column or the file.", "Load the failed files again and count the rows."] }, ...rest].slice(0, 3);
}
function Main(p: ScreenProps) {
  const f = p.filters, by = p.findingsById;
  const s = useSrc("sf_load_copy_errors", f, by), un = useSrc("sf_pipe_invalid_or_unnotified", f, by), act = useSrc("sf_use_table_activity", f, by), t = useToday(p);
  const rows = [...(s.rows || [])].sort((a, b) => (num(b.error_rows) ?? 0) - (num(a.error_rows) ?? 0)), miss = totalOf(s, (r) => num(r.error_rows)), files = totalOf(s, (r) => num(r.files)), fail = totalOf(s, (r) => (num(r.failed_files) ?? 0) + (num(r.partial_files) ?? 0));
  const two = rows.slice(0, 2).filter((r) => (num(r.error_rows) ?? 0) > 0), twoN = two.reduce((a, r) => a + (num(r.error_rows) ?? 0), 0), share = miss ? (100 * twoN) / miss : 0;
  const unn = (un.rows || []).filter((r) => r.finding === "failing_unnotified"), readers = new Map((act.rows || []).filter((r) => r.table_fqn).map((r) => [String(r.table_fqn), num(r.readers)]));
  const h = !s.rows ? missing("What did not load", s.why) : miss == null && s.cut ? say(B(fmtInt(rows.length)), " loads have errors; the export cut the list, so no total is taken.") : !miss ? say(fail ? "Files failed, but every row of a readable file loaded." : "Every file loaded.")
    : say(B(`${rowsText(miss)} rows`), " did not load", ...(share >= 50 && rows.length > 2 ? ["; ", B(two.length === 1 ? "one load" : two.every((r) => r.pipe_full_name) ? "two pipes" : "two loads"), " hold ", B(pct(share))] : []), ".");
  const top = rows.filter((r) => (num(r.error_rows) ?? 0) > 0).slice(0, 5), max = Math.max(1, ...top.map((r) => num(r.error_rows)!)), rest = rows.filter((r) => !top.includes(r)), restN = rest.reduce((a, r) => a + (num(r.error_rows) ?? 0), 0);
  const c = t.counts;
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS.filter((x) => !["sf_load_copy_errors"].includes(x))} h={h} loading={s.loading || un.loading || t.loading} rule="failing pipes and loads first, the worst first; then the flagged checks, waste before risk."
      first={leadLoad(top[0], brokenActions({ ...t, taskList: [], silentFig: null }, p.goTo))}
      facts={<>
        <Fact k="Files that failed or loaded in part" v={files && fail != null ? pct((100 * fail) / files) : money(null, s.why || "the list is cut")} n={files && fail != null ? `${fmtInt(fail)} of ${fmtInt(files)}, of the loads with an error` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "tables" })} />
        <Fact k="Failing pipes" v={s.rows ? fmtInt(c.pipes) : money(null, s.why)} n={s.rows && c.pipesPart ? `${fmtInt(c.pipesPart)} more in part` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "pipes" })} />
        <Fact k="Pipes that fail and tell nobody" v={un.rows ? fmtInt(unn.length) : money(null, un.why)} n={unn.length ? "no alert is set" : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "pipes" })} />
      </>}
      title={top.length ? `${label(top[0])} misses the most rows: ${short(num(top[0].error_rows)!)}` : "No row is missing"} go={<GoPart p={p} topic={TOPIC} part="chain">From file to reader</GoPart>}
      picture={!s.rows ? <Gone title="Loads are not shown" why={s.why} /> : top.length ? (
        <CxTable ariaLabel="Rows missing by pipe" noun="loads" minWidth={960} cols={[{ label: "Pipe" }, { label: "Rows missing", width: "minmax(300px, 2.4fr)" }, { label: "Error", width: "minmax(200px, 1.6fr)" }, { label: "Table" }, { label: "Users who read it", num: true }]}
          rows={top.map((r, i) => ({ key: `${r.pipe_full_name}|${r.table_full_name}`, onOpen: () => DrawerBus.open({ id: "sf_load_copy_errors", col: "table_full_name", val: String(r.table_full_name) } as any), cells: [
            r.pipe_full_name ? <ObjectLink key="p" kind="pipe" id={String(r.pipe_full_name)} name={shortName(r.pipe_full_name)} goTo={p.goTo} /> : "bulk load",
            <span key="b" className="k-tk-segbar"><i style={{ width: `${(78 * num(r.error_rows)!) / max}%`, background: i === 0 ? "var(--accent)" : undefined }} /><b className="k-num">{short(num(r.error_rows)!)}</b></span>,
            r.last_error_message ? String(r.last_error_message).slice(0, 60) : "not recorded", <ObjectLink key="t" kind="table" id={String(r.table_full_name)} name={shortName(r.table_full_name)} goTo={p.goTo} />, readers.get(String(r.table_full_name)) == null ? "–" : fmtInt(readers.get(String(r.table_full_name))!)] }))}
          foot={rest.length && !s.cut ? `${n1(rest.length, "other load")}: ${fmtInt(restN)} rows.` : undefined} />) : <p className="k-sm k-mut k-none">The check ran and found no missing row.</p>} />
  );
}
function Chain(p: ScreenProps) {
  const s = useSrc("sf_load_copy_errors", p.filters, p.findingsById), flow = useSrc("sf_lin_table_flows", p.filters, p.findingsById), fl = new Map((flow.rows || []).map((r) => [String(r.table_fqn), r]));
  const rows = (s.rows || []).filter((r) => (num(r.error_rows) ?? 0) > 0 || (num(r.failed_files) ?? 0) > 0);
  const a = rows.map((r) => ({ from: label(r), to: shortName(r.table_full_name), value: Math.max(1, num(r.error_rows) ?? 1), bad: r.status === "CRITICAL" }));
  const b = [...new Set(rows.map((r) => String(r.table_full_name)))].flatMap((t) => String((fl.get(t) || {}).sample_targets || "").split(/,\s*/).filter(Boolean).map((x) => ({ from: shortName(t), to: shortName(x), value: 1 })));
  return (
    <SubTab p={p} title={s.loading ? "…" : !s.rows ? "Loads are not shown" : `${n1(new Set(rows.map((r) => r.table_full_name)).size, "table")} miss rows; ${n1(new Set(b.map((x) => x.to)).size, "table")} are copied from them`}>
      {s.rows && rows.length > 0 && <Section title="From pipe to table, rows missing"><Linked links={a} left="pipe or load" right="table" fmt={fmtInt} unit="rows missing" /></Section>}
      {b.length > 0 && <Section title="Tables filled from these" of="what the access history names; a sample when there are many"><Linked links={b} left="table" right="filled from it" fmt={fmtInt} unit="table" /></Section>}
      {!s.loading && !s.rows && <Gone title="Not shown" why={s.why} />}
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "chain", label: "From file to reader", View: Chain }, tab("tables", "By table", TABLES), tab("pipes", "All pipes", PIPES), tab("time", "Time to land", TIME), tab("cost", "Cost", COST), tab("stream", "Streaming", STREAM), tab("small", "Small files", SMALL), tab("ext", "External, Iceberg", EXT), checksPart(TOPIC, IDS)],
  replaces: { "loading.summary": "main", "loading.pipes": "pipes", "loading.copy": "tables" },
};
