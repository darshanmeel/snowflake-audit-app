// web/src/screens/obj-find.screen.tsx -- Objects > Find: every kind of object the account has, how many are used, and the search of any name.
// "Look one up" stays the profile page: every saved profile link opens there.
import { fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { LoadingRows } from "../components/kit";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { useSrc, useSrcAll } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, checksPart, gb, idsOf, n1, pct, say, sumOf, tab } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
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
];
const IDS = idsOf(QUIET, HOW).concat("sf_obj_broken_views", "sf_lin_unused_views", "sf_storage_unused_tables", "sf_stream_stale", "sf_pipe_inactive");

interface Kind { kind: string; n: number; used: number; quiet: number; none: number; gb: number }
export function kindsOf(rows: Row[]): Kind[] {
  const m = new Map<string, Kind>();
  rows.filter(one).forEach((r) => {
    const k = String(r.object_subtype || r.object_kind || "not recorded").toLowerCase().replace(/_/g, " "), g = m.get(k) || { kind: k, n: 0, used: 0, quiet: 0, none: 0, gb: 0 };
    g.n += 1; g.gb += num(r.storage_gb) ?? 0;
    if (r.active_band === "under_30") g.used += 1;
    if (r.active_band === "d180_360" || r.active_band === "over_360") g.quiet += 1;
    if (r.use_pattern === "not_used" || r.active_band == null) g.none += 1;
    m.set(k, g);
  });
  return [...m.values()].sort((a, b) => b.n - a.n || a.kind.localeCompare(b.kind));
}
function Kinds({ list, n }: { list: Kind[]; n: number }) {
  const max = Math.max(1, ...list.map((k) => k.n));
  return (
    <><div className="k-key k-mb"><span><i style={{ background: "var(--d1)" }} />used in the last 30 days</span><span><i style={{ background: "var(--d2)" }} />used earlier</span><span><i style={{ background: "var(--d3)" }} />no use recorded</span></div>
      <CxTable ariaLabel="Objects by kind" noun="kinds" n={n} cols={[{ label: "Kind" }, { label: "Objects", width: "minmax(320px, 3fr)" }, { label: "Used, 30 days", num: true }, { label: "Not for 180 days", num: true }, { label: "Size", num: true }]}
        rows={list.map((k) => ({ key: k.kind, cells: [<b key="k">{k.kind}</b>, <span key="b" className="k-tk-segbar" title={`${fmtInt(k.n)} ${k.kind}`}><i style={{ width: `${(78 * k.used) / max}%`, minWidth: 0 }} /><i style={{ width: `${(78 * Math.max(0, k.n - k.used - k.none)) / max}%`, minWidth: 0, background: "var(--d2)" }} /><i style={{ width: `${(78 * k.none) / max}%`, minWidth: 0, background: "var(--d3)" }} /><b className="k-num">{fmtInt(k.n)}</b></span>, `${fmtInt(k.used)} of ${fmtInt(k.n)}`, fmtInt(k.quiet), k.gb ? gb(k.gb) : "–"] }))} /></>
  );
}
function Main(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, s = useSrcAll(LAST, f, by), o = useSrc(OPEN, f, by), st = useSrc("sf_stream_stale", f, by), tk = useSrc("sf_task_failures", f, by), cp = useSrc("sf_load_copy_errors", f, by), bv = useSrc("sf_obj_broken_views", f, by);
  const list = kindsOf(s.rows || []), n = list.reduce((a, k) => a + k.n, 0), quiet = (s.rows || []).filter((r) => one(r) && ["d180_360", "over_360"].includes(String(r.active_band))), q = sumOf(quiet, (r) => num(r.storage_gb));
  const openT = new Set((o.rows || []).filter((r) => !isOn(r.is_masked)).map((r) => r.table_fqn)).size, bad = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";
  const parts: [number, string][] = [[(tk.rows || []).filter(bad).length, "task"], [new Set((cp.rows || []).filter((r) => bad(r) && r.pipe_full_name).map((r) => r.pipe_full_name)).size, "pipe"], [(st.rows || []).filter((r) => isOn(r.is_stale)).length, "stream"], [(bv.rows || []).filter(bad).length, "view"]];
  const broken = parts.reduce((a, [x]) => a + x, 0);
  const h = !s.rows ? missing("The list of objects", s.why) : say(...(openT ? [B(fmtInt(openT)), ` ${openT === 1 ? "table leaves" : "tables leave"} sensitive data open`] : ["No table is known to leave sensitive data open"]), ", ", B(fmtInt(broken)), " objects are late, failing or lost.");
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={s.loading || o.loading || tk.loading || cp.loading || st.loading || bv.loading} h={h}
      facts={<>
        <Fact k="Sensitive data open" v={o.rows ? n1(openT, "table") : money(null, o.why)} n="a sensitive column with no mask" onClick={() => p.goTo({ tab: "gov-sensitive" })} />
        <Fact k="Late, failing or lost" v={n1(broken, "object")} n={parts.filter(([x]) => x).map(([x, w]) => n1(x, w)).join(", ") || undefined} onClick={() => p.goTo({ tab: "pipe-broken" })} />
        <Fact k="Not used for 180 days or more" v={s.rows ? n1(quiet.length, "object") : money(null, s.why)} n={q ? gb(q) : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "quiet" })} />
      </>}
      title={n ? `${fmtInt(n)} objects of ${n1(list.length, "kind")}; ${pct((100 * list.reduce((a, k) => a + k.used, 0)) / n)} were used in the last 30 days` : "Objects by kind"} go={<><GoPart p={p} topic={TOPIC} part="profile">Search any name</GoPart> <GoPart p={p} topic={TOPIC} part="kinds">All kinds</GoPart></>}
      picture={s.rows ? <Kinds list={list.slice(0, 8)} n={8} /> : <Gone title="Objects are not shown" why={s.why} />} />
  );
}
function All(p: ScreenProps) {
  const s = useSrcAll(LAST, p.filters, p.findingsById), list = kindsOf(s.rows || []);
  return <SubTab p={p} title={s.loading ? "…" : s.rows ? `${n1(list.length, "kind of object", "kinds of object")}, the most first` : "Kinds are not shown"}><section className="k-sec">{s.loading ? <LoadingRows rows={6} /> : s.rows ? <Kinds list={list} n={60} /> : <Gone title="Not shown" why={s.why} />}</section></SubTab>;
}
function Owner(p: ScreenProps) {
  const s = useSrcAll(LAST, p.filters, p.findingsById), m = new Map<string, { n: number; quiet: number; gb: number }>();
  (s.rows || []).filter(one).forEach((r) => { const k = String(r.object_owner || "no owner recorded"), g = m.get(k) || { n: 0, quiet: 0, gb: 0 }; g.n += 1; g.gb += num(r.storage_gb) ?? 0; if (["d180_360", "over_360"].includes(String(r.active_band))) g.quiet += 1; m.set(k, g); });
  const l = [...m].sort((a, b) => b[1].n - a[1].n);
  return (
    <SubTab p={p} title={s.loading ? "…" : l.length ? `Role ${l[0][0]} owns ${fmtInt(l[0][1].n)} of the objects, the most` : "Owners are not shown"}>
      <Section title="Objects by owner role"><CxTable ariaLabel="Objects by owner" noun="owners" n={40} empty="Nothing to list." cols={[{ label: "Owner role" }, { label: "Objects", num: true }, { label: "Not used for 180 days", num: true }, { label: "Size", num: true }]} rows={l.map(([k, g]) => ({ key: k, cells: [k, fmtInt(g.n), fmtInt(g.quiet), g.gb ? gb(g.gb) : "–"] }))} /></Section>
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "kinds", label: "By kind", View: All }, { key: "owner", label: "By owner", View: Owner }, tab("quiet", "Not used or new", QUIET), tab("how", "How it is counted", HOW), checksPart(TOPIC, IDS)],
  replaces: { "activity.lastactive": "quiet", "activity.objects": "kinds" },
  keeps: ["profile"],
};
