// web/src/screens/obj-cleanup.screen.tsx -- Objects > Clean up: what nobody reads and what it costs a month; a table that is still loaded is
// "stop the load, then delete", never just "delete". The monthly total is the waste page's own (totals.ts).
import React from "react";
import { fmtDayShort, fmtInt } from "../format";
import { useFindingData } from "../components/hooks";
import { gbText, mixOf } from "../components/storage_mix";
import { Seg } from "./look_parts";
import { CxBars, CxTable } from "../components/cx";
import { DrawerBus } from "../components/drawer";
import { ObjectLink, Status } from "../components/kit";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { datesOf, srcOf, useSrc, useWaste } from "./totals";
import { B, GoPart, MainTab, SubTab, cash, checksPart, idsOf, n1, say, shortName, sumOf, tab, totalOf, usd } from "./topic_kit";
import { GONE_BY } from "./obj_parts";
import type { Block, Col } from "./topic_kit";
import { isOn } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "obj-cleanup";
const T: Col = { k: "table_fqn", label: "Table", link: "table", width: "minmax(180px, 2fr)" };
const FULL: Col = { k: "table_name", label: "Table", width: "minmax(180px, 2fr)", render: (r) => <span className="k-ob">{`${r.database_name}.${r.schema_name}.${r.table_name}`}</span>, value: (r) => `${r.database_name}.${r.schema_name}.${r.table_name}` };
const bad = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";

const UNREAD: Block[] = [
  { id: "sf_storage_unused_tables", noun: ["table", "tables"], sort: "est_storage_usd_month", n: 50, cols: [T, { k: "table_owner", label: "Owner", link: "role" }, { k: "still_written", label: "Still loaded" }, { k: "idle_days", label: "Idle days" }, { k: "last_read_at", label: "Last read" }, { k: "last_write_at", label: "Last write" }, { k: "total_gb", label: "Size" }, { k: "est_storage_usd_month", label: "A month" }, { k: "waste_reason", label: "Why" }],
    title: (rows) => { const f = rows.filter(bad), m = sumOf(f, (r) => usd(r, "est_storage_usd_month")), all = sumOf(rows, (r) => usd(r, "est_storage_usd_month")); return m != null ? `${n1(f.length, "table")} nobody reads, large enough to flag: ${cash(m)} a month${all != null && rows.length > f.length ? `; all ${fmtInt(rows.length)}: ${cash(all)}` : ""}` : all != null ? `${n1(rows.length, "table")} nobody reads: ${cash(all)} a month, none large enough to flag` : null; } },
  { id: "sf_use_unused_clones", noun: ["clone", "clones"], sort: "est_storage_usd_month", cols: [T, { k: "source_table", label: "Clone of" }, { k: "table_owner", label: "Owner", link: "role" }, { k: "clone_age_days", label: "Age, days" }, { k: "still_written", label: "Still written" }, { k: "own_gb", label: "Its own" }, { k: "est_storage_usd_month", label: "A month" }] },
];
const FILL: Block[] = [
  { id: "sf_storage_unread_table_writes", noun: ["table", "tables"], sort: "est_write_usd_list", keyCol: "table_name", cols: [FULL, { k: "main_writer", label: "Filled by", link: "user" }, { k: "written_by_task", label: "By a task" }, { k: "writes", label: "Writes" }, { k: "write_days", label: "Days" }, { k: "last_write_at", label: "Last write" }, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "est_write_usd_list", label: "Spend on writes" }, { k: "est_storage_usd_month", label: "Storage a month" }],
    title: (rows) => { const m = sumOf(rows, (r) => usd(r, "est_write_usd_list")); return m ? `${cash(m)} of compute fills ${n1(rows.length, "table")} nobody reads` : null; } },
  { id: "sf_storage_churn_unread", noun: ["table", "tables"], sort: "est_saving_usd_month", keyCol: "table_name", cols: [FULL, { k: "rows_changed", label: "Rows changed" }, { k: "read_queries", label: "Reads" }, { k: "churn_gb", label: "Old versions made" }, { k: "est_saving_usd_month", label: "Saving a month" }, { k: "waste_reason", label: "Why" }] },
];
const MORE: Block[] = [
  { id: "sf_storage_oldest_untouched_tables", noun: ["table", "tables"], title: (rows) => { const f = rows.filter(bad), m = sumOf(f, (r) => usd(r, "est_storage_usd_month")); return f.length ? `${n1(f.length, "table")} unchanged for long and flagged${m != null ? `: ${cash(m)} a month` : ""}; the dearest first` : null; }, sort: "est_storage_usd_month", cols: [T, { k: "table_type", label: "Kind" }, { k: "table_owner", label: "Owner", link: "role" }, { k: "days_since_altered", label: "Days unchanged" }, { k: "total_gb", label: "Size" }, { k: "est_storage_usd_month", label: "A month" }] },
  { id: "sf_storage_dropped_not_purged", noun: ["dropped table", "dropped tables"], sort: "est_saving_usd_month", about: "Dropped copies bill until their Time Travel and Fail-safe end; only clone-held bytes, or a name dropped again and again, can be saved.", cols: [T, { k: "last_dropped_at", label: "Dropped" }, GONE_BY, { k: "dropped_instances", label: "Times dropped" }, { k: "billed_gb", label: "Still paid" }, { k: "est_storage_usd_month", label: "Bills a month", help: "What the dropped copies bill a month, until they age out." }, { k: "est_saving_usd_month", label: "Can be saved", help: "On flagged rows: the part a fix removes. Counted in Waste & saving." }, { k: "waste_reason", label: "Why" }],
    title: (rows) => { const all = sumOf(rows, (r) => usd(r, "est_storage_usd_month")), save = sumOf(rows.filter(bad), (r) => usd(r, "est_saving_usd_month")); return all != null ? `${n1(rows.length, "dropped table")} bill ${cash(all)} a month; ${save ? `${cash(save)} of it can be saved` : "none of it can be saved, it ages out"}` : null; } },
  { id: "sf_storage_stale_stage_files", noun: ["stage", "stages"], sort: "est_saving_usd_month", cols: [{ k: "stage_full_name", label: "Stage (file area)", link: "object", width: "minmax(180px, 2fr)" }, { k: "stage_gb", label: "Size" }, { k: "newest_file_age_days", label: "Newest file, days old" }, { k: "owner_state", label: "Owner" }, { k: "est_saving_usd_month", label: "Saving a month" }, { k: "reasons", label: "Why" }] },
];
const VS: Block[] = [
  { id: "sf_lin_unused_views", noun: ["view", "views"], sort: "age_days", cols: [{ k: "view_fqn", label: "View", link: "table", width: "minmax(180px, 2fr)" }, { k: "view_owner", label: "Owner", link: "role" }, { k: "is_secure", label: "Secure" }, { k: "age_days", label: "Age, days" }, { k: "days_since_altered", label: "Days unchanged" }, { k: "reasons", label: "Why" }], title: (rows) => { const f = rows.filter(bad); return `${n1(f.length || rows.length, "view")} nobody reads`; } },
  { id: "sf_obj_broken_views", noun: ["view", "views"], sort: "dependents", cols: [{ k: "object_fqn", label: "View", link: "table", width: "minmax(180px, 2fr)" }, { k: "object_type", label: "Kind" }, { k: "missing_refs", label: "Points at" }, { k: "missing_count", label: "Missing" }, { k: "unseen_count", label: "Not visible" }, { k: "dependents", label: "Built on it" }, { k: "reasons", label: "To know" }] },
  { id: "sf_storage_schema_sprawl", noun: ["schema", "schemas"], sort: "unread_bytes", cols: [{ k: "schema_fqn", label: "Schema", width: "minmax(180px, 2fr)" }, { k: "schema_owner", label: "Owner", link: "role" }, { k: "base_tables", label: "Tables" }, { k: "empty_tables", label: "Empty" }, { k: "unread_tables", label: "Not read" }, { k: "unread_pct", label: "Share" }, { k: "unread_bytes", label: "Not read" }, { k: "idle_days", label: "Idle days" }, { k: "est_storage_usd_month", label: "A month" }] },
];
const IDS = idsOf(UNREAD, FILL, MORE, VS).concat("sf_storage_retention_policy", "sf_storage_failsafe_on_staging", "sf_storage_backup_snapshot");

interface Obj { fqn: string; kind: string; usd: number; owner: string | null; write: string | null; loaded: boolean; check: string }
/** What each unread object needs: a load to stop, an owner to find, or a word with the owner. */
export const canGo = (o: Pick<Obj, "loaded" | "owner">): { word: string; band: string } => (o.loaded ? { word: "Stop the load, then delete", band: "WARN" } : !o.owner ? { word: "Find the owner", band: "WARN" } : { word: "Ask, then delete", band: "OK" });

function Main(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, w = useWaste(by, f.window);
  const u = useSrc("sf_storage_unused_tables", f, by), c = useSrc("sf_use_unused_clones", f, by), wr = useSrc("sf_storage_unread_table_writes", f, by);
  const list: Obj[] = [...(u.rows || []).map((r): Obj => ({ fqn: String(r.table_fqn), kind: "table", usd: usd(r, "est_storage_usd_month") ?? 0, owner: r.table_owner || null, write: r.last_write_at ? String(r.last_write_at).slice(0, 10) : null, loaded: isOn(r.still_written), check: "sf_storage_unused_tables" })),
    ...(c.rows || []).map((r): Obj => ({ fqn: String(r.table_fqn), kind: "clone", usd: usd(r, "est_storage_usd_month") ?? 0, owner: r.table_owner || null, write: r.last_altered ? String(r.last_altered).slice(0, 10) : null, loaded: isOn(r.still_written), check: "sf_use_unused_clones" }))]
    // A clone listed as an unread table too is one object.
    .filter((o, i, all) => all.findIndex((x) => x.fqn === o.fqn) === i).sort((a, b) => b.usd - a.usd || a.fqn.localeCompare(b.fqn));
  const top = list.slice(0, 7), topUsd = top.reduce((a, o) => a + o.usd, 0), loaded = top.filter((o) => o.loaded).length, all$ = list.reduce((a, o) => a + o.usd, 0), max = Math.max(1, ...top.map((o) => o.usd));
  const fill = totalOf(wr, (r) => usd(r, "est_write_usd_list")), cut = u.cut || c.cut;
  const st = w.storage.value, h = st == null ? missing("Storage that can be cleared", w.storage.why) : st > 0 ? say("You pay ", B(cash(st)), " a month for storage that can be ", B("cleared"), ".") : say("The checks found no storage to clear.");
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={u.loading || c.loading || wr.loading} h={h} rule="the largest first, per month; work that fills unread tables is compute in this period. Not added up: the same bytes can be in two rows."
      facts={<>
        <Fact k="Tables and clones nobody reads" v={u.rows && !cut ? cash(all$) : money(null, u.why || "the list is cut")} n="a month; a part of what can be cleared" onClick={() => p.goTo({ tab: TOPIC, subtab: "unread" })} />
        <Fact k="Can be cleared, all checks" v={money(st, w.storage.why)} n={`${w.storage.basis}`} onClick={() => p.goTo({ tab: TOPIC, subtab: "what" })} />
        <Fact k="Work that fills unread tables" v={wr.rows ? (wr.cut ? money(null, "the list is cut") : money(fill ?? 0)) : money(null, wr.why)} n="compute, in this period" onClick={() => p.goTo({ tab: TOPIC, subtab: "fill" })} />
      </>}
      title={top.length ? `${n1(top.length, "unread object")} cost ${cash(topUsd)} a month${loaded ? `; ${fmtInt(loaded)} of them ${loaded === 1 ? "is" : "are"} still being loaded` : ""}` : "No unread table or clone"} go={<GoPart p={p} topic={TOPIC} part="unread">{`All ${fmtInt(list.length)}`}</GoPart>}
      picture={!u.rows ? <Gone title="Unread tables are not shown" why={u.why} /> : (
        <CxTable ariaLabel="Unread objects" noun="objects" minWidth={940} empty="The check ran and found none." cols={[{ label: "Object", width: "minmax(200px, 1.6fr)" }, { label: "Kind" }, { label: "A month", num: true }, { label: "", width: "minmax(160px, 1.4fr)" }, { label: "Owner role" }, { label: "Last write" }, { label: "Can it go?", width: "minmax(190px, 1fr)" }]}
          rows={top.map((o) => ({ key: o.fqn, onOpen: () => DrawerBus.open({ id: o.check, col: "table_fqn", val: o.fqn } as any), cells: [<ObjectLink key="o" kind="table" id={o.fqn} name={shortName(o.fqn)} goTo={p.goTo} />, o.kind, cash(o.usd), <span key="b" className="k-tk-segbar"><i style={{ width: `${(95 * o.usd) / max}%` }} /></span>, o.owner || "no owner", o.write ? fmtDayShort(o.write) : "not seen", <Status key="s" band={canGo(o).band} word={canGo(o).word} />] }))} />)} />
  );
}
/** What the clearable storage is, per check: one kind of money, never added to another page's. */
function What(p: ScreenProps) {
  const w = useWaste(p.findingsById, p.filters.window), l = w.entries.filter((e) => e.unit === "month" && (e.usd ?? 0) > 0).sort((a, b) => b.usd! - a.usd!);
  return (
    <SubTab p={p} title={l.length ? `${l[0].title}: ${cash(l[0].usd!)} of the ${cash(w.storage.value ?? 0)} a month` : "The checks found no storage to clear"}>
      <section className="k-sec"><CxBars ariaLabel="Storage that can be cleared, by check" layout="grid" labelWidth={420} emptyText="Nothing to list." items={l.map((e) => ({ key: e.id, label: e.title, value: e.usd!, valueText: `${cash(e.usd!)} a month`, onClick: () => DrawerBus.open({ id: e.id } as any) }))} foot="Each bar counts only its own flagged rows." /></section>
    </SubTab>
  );
}

type Use = "idle" | "written" | "read" | "unknown";
const USE_WORD: Record<Use, string> = { idle: "not read, not written", written: "written, never read", read: "read", unknown: "use not recorded" };
/** Reads and writes decide; a count that was not recorded is unknown, never unused. */
export const useOf = (reads: number | null, writes: number | null, rows: number | null): Use => (reads == null ? "unknown" : reads > 0 ? "read" : (writes || 0) > 0 || (rows || 0) > 0 ? "written" : "idle");
/** Databases and schemas by what they hold against how they are used: the large and unused first. */
function Unused(p: ScreenProps) {
  const [lvl, setLvl] = React.useState<"database" | "schema">("schema"), [only, setOnly] = React.useState<"no" | "all">("no");
  const act = useSrc("sf_use_database_activity", p.filters, p.findingsById, 5000), id = "sf_storage_monthly_by_type", present = !!p.findingsById[id];
  const st = useFindingData(present ? id : null, p.filters.window, p.filters.accountIds, 5000, null, true, ["row_kind:schema"]), mix = srcOf(id, st, present), days = datesOf(p.meta, p.filters.window).days;
  if (act.loading || mix.loading) return <SubTab p={p} title="…"><span /></SubTab>;
  if (!act.rows || !mix.rows) return <SubTab p={p} title="Unused databases and schemas are not shown"><Gone title="Not shown" why={act.why || mix.why} /></SubTab>;
  const m = mixOf(mix.rows, mix.disc), use = new Map(act.rows.map((r) => [`${r.row_level}|${r.row_level === "schema" ? `${r.database_name}.${r.schema_name}` : r.database_name}`, r]));
  const n = (v: unknown) => (v == null ? null : Number(v));
  const all = (lvl === "schema" ? m.schemas : m.dbs).map((x) => { const u = use.get(`${lvl}|${x.name}`); return { x, u, gb: x.a + x.t + x.f + x.c, use: useOf(n(u && u.read_queries), n(u && u.write_queries), n(u && u.dml_rows)) }; }).filter((y) => y.gb > 0);
  const not = all.filter((y) => y.use === "idle" || y.use === "written"), list = only === "no" ? not : all, $ = (l: typeof all) => { const v = l.map((y) => y.x.usd).filter((v): v is number => v != null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  const no$ = $(not), gbs = not.reduce((a, y) => a + y.gb, 0), word = lvl === "schema" ? ["schema", "schemas"] : ["database", "databases"], cells = (x: (typeof all)[0]["x"]) => [x.a, x.t, x.f, x.c].map((v) => (v > 0 ? gbText(v) : "0"));
  return (
    <SubTab p={p} title={not.length ? `${fmtInt(not.length)} of ${n1(all.length, word[0], word[1])} nobody read in ${fmtInt(days)} days: ${gbText(gbs)}${no$ != null ? `, ${cash(no$)} a month` : ""}` : `Every ${word[0]} that holds data was read in ${fmtInt(days)} days`}>
      <section className="k-sec">
        <div className="k-mb" style={{ display: "flex", flexWrap: "wrap", gap: 12 }}><Seg label="Level" value={lvl} options={[["schema", "Schemas"], ["database", "Databases"]]} onPick={setLvl} /><Seg label="Which" value={only} options={[["no", "Nobody reads"], ["all", "All"]]} onPick={setOnly} /></div>
        <p className="k-sm k-mut k-mb">{`Reads include reads through views. "Written, never read" is work for nobody. A period of ${fmtInt(days)} days can miss monthly or yearly use: ask the owner before deleting.`}</p>
        <CxBars ariaLabel="Storage nobody reads" layout="grid" labelWidth={320} n={8} noun={word[1]} emptyText="None." items={[...list].sort((a, b) => b.gb - a.gb).slice(0, 8).map((y) => ({ key: y.x.name, label: y.x.name, value: y.gb, valueText: gbText(y.gb), share: `${y.x.usd != null ? `${cash(y.x.usd)} a month, ` : ""}${USE_WORD[y.use]}`, tone: y.use === "idle" ? "hatch" as const : "c1" as const }))} foot="Striped: neither read nor written." />
        <CxTable ariaLabel={`Storage and use of ${word[1]}`} noun={word[1]} n={20} minWidth={1120} empty="None."
          cols={[{ label: lvl === "schema" ? "Schema" : "Database", width: "minmax(200px, 2fr)" }, { label: "Use", width: "150px" }, { label: "A month", num: true }, { label: "In all", num: true }, { label: "Reads", num: true }, { label: "Writes", num: true }, { label: "Rows changed", num: true }, { label: "Tables", num: true }, { label: "Live", num: true }, { label: "Time Travel", num: true }, { label: "Fail-safe", num: true }, { label: "For clones", num: true }]}
          rows={[...list].sort((a, b) => b.gb - a.gb).map((y) => ({ key: y.x.name, cells: [<ObjectLink key="o" kind={lvl} id={y.x.name} name={y.x.name} goTo={p.goTo} />, USE_WORD[y.use], y.x.usd == null ? "–" : cash(y.x.usd), gbText(y.gb), ...["read_queries", "write_queries", "dml_rows", "live_tables"].map((k) => (y.u && y.u[k] != null ? fmtInt(Number(y.u[k])) : "–")), ...cells(y.x)] }))} />
      </section>
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "what", label: "What it is", View: What }, { key: "dbs", label: "Unused databases & schemas", View: Unused, ids: ["sf_use_database_activity", "sf_storage_monthly_by_type"] }, tab("unread", "Unread tables", UNREAD), tab("fill", "Still filled", FILL), tab("more", "Other tables", MORE), tab("vs", "Schemas and views", VS), checksPart(TOPIC, IDS)],
  replaces: { "storage.unused": "main" },
};
