// web/src/screens/obj-find.screen.tsx -- Objects > Find: every kind of object the account has, how many are used, and the search of any name.
// "Look one up" stays the profile page: every saved profile link opens there.
import React from "react";
import { fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { LoadingRows } from "../components/kit";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { useAgg, useSrc } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, checksPart, gb, idsOf, n1, pct, say, sumOf, tab } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { ObjectLook } from "./obj_look";
import { DB_IDS, DB_PARTS, INVENTORY } from "./obj_databases";
import { isOn, num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "obj-find", LAST = "sf_use_last_active", OPEN = "sf_gov_sensitive_columns_unprotected";
const one = (r: Row) => r.row_level === "object" && !isOn(r.is_total_row);
const OBJ: Col = { k: "object_fqn", label: "Object", link: "object", width: "minmax(200px, 2fr)" };
const QUIET: Block[] = [
  { id: LAST, noun: ["object", "objects"], sort: "days_since_active", n: 40, keep: (r) => one(r) && ["d180_360", "over_360"].includes(String(r.active_band)), cols: [OBJ, { k: "object_kind", label: "Kind" }, { k: "object_owner", label: "Owner", link: "role" }, { k: "last_read_at", label: "Last read" }, { k: "last_write_at", label: "Last write" }, { k: "last_run_at", label: "Last run" }, { k: "days_since_active", label: "Days since" }, { k: "storage_gb", label: "Size" }, { k: "dependents", label: "Built on it" }],
    title: (rows) => { const g = sumOf(rows, (r) => num(r.storage_gb)); return `${n1(rows.length, "object")} not used for 180 days or more${g ? `, ${gb(g)}` : ""}`; } },
  { id: LAST, noun: ["object", "objects"], sort: "created", n: 20, keep: (r) => one(r) && r.use_pattern === "not_used", cols: [OBJ, { k: "object_kind", label: "Kind" }, { k: "object_owner", label: "Owner", link: "role" }, { k: "created", label: "Made", kind: "day" }, { k: "storage_gb", label: "Size" }], title: (rows) => `${n1(rows.length, "object")} with no use recorded at all, the newest first` },
];
const HOW: Block[] = [
  { id: "sf_use_object_activity", noun: ["kind", "kinds"], sort: "objects", n: 40, keyCol: "object_domain", keep: (r) => r.row_level === "domain" || isOn(r.is_total_row), cols: [{ k: "object_domain", label: "Kind" }, { k: "objects", label: "Objects" }, { k: "active_objects", label: "Used" }, { k: "read_queries", label: "Reads" }, { k: "write_queries", label: "Writes" }, { k: "executions", label: "Runs" }, { k: "users", label: "Users" }], title: () => "Use of every kind in this period, as the access history counts it" },
  { id: "sf_acct_object_counts", noun: ["kind", "kinds"], sort: "object_count", n: 40, keyCol: "object_type", cols: [{ k: "object_type", label: "Kind" }, { k: "object_subtype", label: "Of" }, { k: "object_count", label: "How many" }, { k: "database_count", label: "Databases" }, { k: "source", label: "Read from" }], title: () => "How many of each kind exist, and the view that says so" },
  INVENTORY,
];
const IDS = idsOf(QUIET, HOW).concat(DB_IDS, "sf_obj_broken_views", "sf_lin_unused_views", "sf_storage_unused_tables", "sf_stream_stale", "sf_pipe_inactive");

interface Kind { kind: string; n: number; used: number; quiet: number; none: number; gb: number; noUse?: boolean; /** The log is too short to say "not for 180 days". */ noQuiet?: boolean; of?: string }
const QUIET_BANDS = ["d180_360", "over_360"];
/** Objects by kind and band, counted on the server: an account can hold a hundred thousand. A row without a kind is a level above the objects. */
export function kindsOf(counts: Row[], sizes: Row[]): Kind[] {
  const m = new Map<string, Kind>(), key = (v: unknown) => String(v).toLowerCase().replace(/_/g, " ");
  counts.filter((g) => g.key[0] != null).forEach((g) => {
    const k = key(g.key[0]), x = m.get(k) || { kind: k, n: 0, used: 0, quiet: 0, none: 0, gb: 0 }, v = Number(g.value) || 0, band = g.key[1] == null ? null : String(g.key[1]);
    x.n += v;
    if (band === "under_30") x.used += v;
    if (band && QUIET_BANDS.includes(band)) x.quiet += v;
    if (band == null) x.none += v;
    m.set(k, x);
  });
  sizes.forEach((g) => { const x = g.key[0] != null && m.get(key(g.key[0])); if (x) x.gb = Number(g.value) || 0; });
  return [...m.values()].sort((a, b) => b.n - a.n || a.kind.localeCompare(b.kind));
}
/** Streamlit apps: the ones SHOW lists and the ones seen in use, each once; null when neither check has a row. */
export function appsOf(listed: Row[], opened: Row[], asOf: string | null): Kind | null {
  const names = new Set<string>(), key = (v: unknown) => String(v).replace(/"/g, "").toUpperCase(), last = new Map<string, string>();
  listed.filter((r) => /STREAMLIT/i.test(String(r.app_type)) && r.app_fqn).forEach((r) => names.add(key(r.app_fqn)));
  const shown = names.size;
  opened.filter((r) => r.app_name).forEach((r) => { const k = key(r.app_name), d = String(r.usage_date || "").slice(0, 10); names.add(k); if (d > (last.get(k) || "")) last.set(k, d); });
  if (!names.size) return null;
  const from = asOf ? new Date(Date.parse(`${asOf.slice(0, 10)}T00:00:00Z`) - 30 * 864e5).toISOString().slice(0, 10) : "", used = [...last.values()].filter((d) => d >= from).length;
  return { kind: "streamlit app", n: names.size, used, quiet: 0, none: names.size - last.size, gb: 0, noQuiet: true, of: `${n1(shown, "app")} listed by SHOW, as far as the role of the export sees; ${fmtInt(last.size)} seen in use` };
}
/** Adds the kinds only the inventory counts (streams, roles, file formats): how many exist, and nothing on their use. */
export function withOthers(list: Kind[], rows: Row[]): Kind[] {
  const m = new Map<string, Kind>();
  rows.forEach((r) => {
    const kind = String(r.object_type).toLowerCase().replace(/_/g, " "), n = num(r.object_count);
    if (!n || list.some((k) => k.kind === kind)) return;
    const x = m.get(kind) || { kind, n: 0, used: 0, quiet: 0, none: 0, gb: 0, noUse: true };
    x.n += n;
    m.set(kind, x);
  });
  return [...list, ...[...m.values()].sort((a, b) => b.n - a.n || a.kind.localeCompare(b.kind))];
}
function useKinds(p: ScreenProps) {
  const c = useAgg(LAST, p.filters, p.findingsById, ["object_kind", "active_band"], "object_kind", undefined, "count"), z = useAgg(LAST, p.filters, p.findingsById, ["object_kind"], "storage_gb");
  const o = useSrc("sf_acct_object_counts", p.filters, p.findingsById, 5000), a = useSrc("sf_obj_streamlit_notebooks", p.filters, p.findingsById, 5000), u = useSrc("sf_use_streamlit_access", p.filters, p.findingsById, 5000);
  const base = kindsOf(c.groups || [], z.groups || []), app = appsOf(a.rows || [], u.rows || [], (p.meta && p.meta.as_of_date) || null), list = app ? [...base, app] : base;
  const notebooks = (a.rows || []).filter((r) => /NOTEBOOK/i.test(String(r.app_type))).map(() => ({ object_type: "NOTEBOOK", object_count: 1 }));
  return { loading: c.loading || z.loading, ok: !!c.groups, why: c.why, list, all: withOthers(list, [...(o.rows || []), ...notebooks]) };
}
function Kinds({ list, n, word = "kind", open }: { list: Kind[]; n: number; word?: string; open?: (k: string) => void }) {
  const max = Math.max(1, ...list.map((k) => k.n));
  return (
    <><div className="k-key k-mb"><span><i style={{ background: "var(--d1)" }} />used in the last 30 days</span><span><i style={{ background: "var(--d2)" }} />used earlier</span><span><i style={{ background: "var(--d3)" }} />no use recorded</span>{list.some((k) => k.noUse) && <span><i style={{ background: "var(--line-2)" }} />no use in this check</span>}</div>
      <CxTable ariaLabel={`Objects by ${word}`} noun={`${word}s`} n={n} cols={[{ label: word === "kind" ? "Kind" : "Database" }, { label: "Objects", width: "minmax(320px, 3fr)" }, { label: "Used, 30 days", num: true }, { label: "Not for 180 days", num: true }, { label: "Size", num: true }]}
        rows={list.map((k) => ({ key: k.kind, cells: [open ? <button key="k" type="button" className="k-textlink" onClick={() => open(k.kind)}>{k.kind}</button> : <b key="k" title={k.of}>{k.kind}</b>, k.noUse ? <span key="b" className="k-tk-segbar" title="This check does not follow the use of this kind"><i style={{ width: `${(78 * k.n) / max}%`, background: "var(--line-2)" }} /><b className="k-num">{fmtInt(k.n)}</b></span> : <span key="b" className="k-tk-segbar" title={`${fmtInt(k.n)} ${k.kind}`}><i style={{ width: `${(78 * k.used) / max}%`, minWidth: 0 }} /><i style={{ width: `${(78 * Math.max(0, k.n - k.used - k.none)) / max}%`, minWidth: 0, background: "var(--d2)" }} /><i style={{ width: `${(78 * k.none) / max}%`, minWidth: 0, background: "var(--d3)" }} /><b className="k-num">{fmtInt(k.n)}</b></span>, k.noUse ? "–" : `${fmtInt(k.used)} of ${fmtInt(k.n)}`, k.noUse || k.noQuiet ? "–" : fmtInt(k.quiet), k.gb ? gb(k.gb) : "–"] }))} /></>
  );
}
function Main(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, k0 = useKinds(p), o = useSrc(OPEN, f, by), st = useSrc("sf_stream_stale", f, by), tk = useSrc("sf_task_failures", f, by), cp = useSrc("sf_load_copy_errors", f, by), bv = useSrc("sf_obj_broken_views", f, by);
  const list = k0.list, n = list.reduce((a, k) => a + k.n, 0), quiet = list.reduce((a, k) => a + k.quiet, 0);
  const openT = new Set((o.rows || []).filter((r) => !isOn(r.is_masked)).map((r) => r.table_fqn)).size, bad = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";
  const parts: [number, string][] = [[(tk.rows || []).filter(bad).length, "task"], [new Set((cp.rows || []).filter((r) => bad(r) && r.pipe_full_name).map((r) => r.pipe_full_name)).size, "pipe"], [(st.rows || []).filter((r) => isOn(r.is_stale)).length, "stream"], [(bv.rows || []).filter(bad).length, "view"]];
  const broken = parts.reduce((a, [x]) => a + x, 0), miss = [tk, cp, st, bv].find((x) => x.rows == null);  // one list not read: the count is not the whole
  const open = !o.rows ? ["Sensitive columns are not read"] : openT ? [B(fmtInt(openT)), ` ${openT === 1 ? "table leaves" : "tables leave"} sensitive data open`] : ["No table is known to leave sensitive data open"];
  const h = !k0.ok ? missing("The list of objects", k0.why) : say(...open, ...(miss ? ["; not every list of late or failing objects was read."] : [", ", B(fmtInt(broken)), " objects are late, failing or lost."]));
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={k0.loading || o.loading || tk.loading || cp.loading || st.loading || bv.loading} h={h}
      facts={<>
        <Fact k="Sensitive data open" v={o.rows ? n1(openT, "table") : money(null, o.why)} n="a sensitive column with no mask" onClick={() => p.goTo({ tab: "gov-sensitive" })} />
        <Fact k="Late, failing or lost" v={miss ? money(null, miss.why) : n1(broken, "object")} n={parts.filter(([x]) => x).map(([x, w]) => n1(x, w)).join(", ") || undefined} onClick={() => p.goTo({ tab: "pipe-broken" })} />
        <Fact k="Not used for 180 days or more" v={k0.ok ? n1(quiet, "object") : money(null, k0.why)} n={n ? `of ${fmtInt(n)}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "quiet" })} />
      </>}
      title={n ? `${fmtInt(k0.all.reduce((a, k) => a + k.n, 0))} objects of ${n1(k0.all.length, "kind")}; of the ${n1(list.length, "kind")} whose use is recorded ${pct((100 * list.reduce((a, k) => a + k.used, 0)) / n)} were used in the last 30 days` : "Objects by kind"} go={<><GoPart p={p} topic={TOPIC} part="profile">Search any name</GoPart> <GoPart p={p} topic={TOPIC} part="kinds">All kinds</GoPart></>}
      picture={k0.ok ? <Kinds list={k0.all} n={20} /> : <Gone title="Objects are not shown" why={k0.why} />} />
  );
}
function All(p: ScreenProps) {
  const k = useKinds(p);
  return <SubTab p={p} title={k.loading ? "…" : k.ok ? `${n1(k.all.length, "kind of object", "kinds of object")}, the most first` : "Kinds are not shown"}><section className="k-sec">{k.loading ? <LoadingRows rows={6} /> : k.ok ? <Kinds list={k.all} n={60} /> : <Gone title="Not shown" why={k.why} />}</section></SubTab>;
}
/** The same per database; a database opens its kinds. The names come from the rows, so objects above a database are not in it. */
function ByDb(p: ScreenProps) {
  const c = useAgg(LAST, p.filters, p.findingsById, ["database_name", "object_kind", "active_band"], "object_kind", undefined, "count"), z = useAgg(LAST, p.filters, p.findingsById, ["database_name", "object_kind"], "storage_gb");
  const [db, setDb] = React.useState("");
  if (c.loading || z.loading) return <SubTab p={p} title="…"><LoadingRows rows={6} /></SubTab>;
  if (!c.groups) return <SubTab p={p} title="Objects by database are not shown"><Gone title="Not shown" why={c.why} /></SubTab>;
  const of = (d: string) => kindsOf(c.groups!.filter((g) => String(g.key[0]) === d).map((g) => ({ ...g, key: g.key.slice(1) })), (z.groups || []).filter((g) => String(g.key[0]) === d).map((g) => ({ ...g, key: g.key.slice(1) })));
  const dbs = [...new Set(c.groups.filter((g) => g.key[0] != null && g.key[1] != null).map((g) => String(g.key[0])))];
  // One line per database: its kinds added up.
  const all = dbs.map((d) => of(d).reduce((a, k) => ({ ...a, n: a.n + k.n, used: a.used + k.used, quiet: a.quiet + k.quiet, none: a.none + k.none, gb: a.gb + k.gb }), { kind: d, n: 0, used: 0, quiet: 0, none: 0, gb: 0 } as Kind)).sort((a, b) => b.n - a.n || a.kind.localeCompare(b.kind));
  const top = all[0];
  return (
    <SubTab p={p} title={top ? `${top.kind} has ${fmtInt(top.n)} of the ${fmtInt(all.reduce((a, k) => a + k.n, 0))} objects in ${n1(all.length, "database")}; ${fmtInt(top.quiet)} not used for 180 days` : "No object in a database"}>
      <section className="k-sec"><Kinds list={all} n={25} word="database" open={setDb} /></section>
      <Section title={db ? `${db}: ${fmtInt(of(db).reduce((a, k) => a + k.n, 0))} objects by kind` : "Pick a database to see its kinds"}>{db && <Kinds list={of(db)} n={30} />}</Section>
    </SubTab>
  );
}
function Owner(p: ScreenProps) {
  const c = useAgg(LAST, p.filters, p.findingsById, ["object_owner", "active_band"], "object_owner", undefined, "count"), m = new Map<string, { n: number; quiet: number }>();
  // Rows without an owner are the levels above the objects as well as objects nobody owns, so they are not counted here.
  (c.groups || []).filter((g) => g.key[0] != null).forEach((g) => { const k = String(g.key[0]), x = m.get(k) || { n: 0, quiet: 0 }; x.n += Number(g.value) || 0; if (QUIET_BANDS.includes(String(g.key[1]))) x.quiet += Number(g.value) || 0; m.set(k, x); });
  const l = [...m].sort((a, b) => b[1].n - a[1].n);
  return (
    <SubTab p={p} title={c.loading ? "…" : l.length ? `Role ${l[0][0]} owns ${fmtInt(l[0][1].n)} of the objects, the most` : "Owners are not shown"}>
      <Section title="Objects by owner role"><CxTable ariaLabel="Objects by owner" chart="Objects" noun="owners" n={40} empty="Nothing to list." cols={[{ label: "Owner role" }, { label: "Objects", num: true }, { label: "Not used for 180 days", num: true }]} rows={l.map(([k, g]) => ({ key: k, cells: [k, fmtInt(g.n), fmtInt(g.quiet)] }))} /></Section>
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "one", label: "Look at one object", View: ObjectLook }, { key: "kinds", label: "By kind", View: All }, { key: "db", label: "By database", View: ByDb, ids: [LAST] }, ...DB_PARTS, { key: "owner", label: "By owner", View: Owner }, tab("quiet", "Not used or new", QUIET), tab("how", "Use by kind", HOW), checksPart(TOPIC, IDS)],
  replaces: { "activity.lastactive": "quiet", "activity.objects": "kinds", "activity.databases": "all", "activity.schemas": "sch" },
  keeps: ["profile"],
};
