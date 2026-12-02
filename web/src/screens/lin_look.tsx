// web/src/screens/lin_look.tsx -- Lineage > Look at one object: what feeds it and what it feeds, one graph at a time, from the
// declared and copied links of the export. Links can loop, so every object is drawn once, at its shortest distance.
import React from "react";
import { Api } from "../api";
import { fmtDayShort, fmtInt } from "../format";
import { useFindingAgg } from "../components/hooks";
import { CxTable } from "../components/cx";
import { LoadingRows } from "../components/kit";
import { openProfile } from "../components/profile";
import { buildLinks } from "../components/area_lineage_explorer";
import type { Link } from "../components/area_lineage_explorer";
import { Fact, Gone } from "./cost_kit";
import { SubTab, n1, shortName } from "./topic_kit";
import { useSrc } from "./totals";
import { LookList, LookSearch, LookStory, Seg } from "./look_parts";
import { num } from "./today_data";
import { ColumnsOf } from "./lin_columns";
import { CsvButton } from "../components/csv";
import { LineageSql } from "./lin_sql";
import type { ScreenProps } from "./registry";
import type { Row } from "../types";

type Kind = "all" | "declared" | "copied";
export interface Near { name: string; d: number; link: Link }
/** Every object within `max` steps one way, at its shortest distance, nearest first. */
export function reach(start: string, next: Map<string, Link[]>, other: (l: Link) => string, max: number): Near[] {
  const seen = new Map<string, Near>();
  let edge = [start];
  for (let d = 1; d <= max && edge.length; d++) {
    const then: string[] = [];
    edge.forEach((at) => (next.get(at) || []).forEach((l) => { const to = other(l); if (to !== start && !seen.has(to)) { seen.set(to, { name: to, d, link: l }); then.push(to); } }));
    edge = then;
  }
  return [...seen.values()].sort((a, b) => a.d - b.d || a.name.localeCompare(b.name));
}
const schemaOf = (f: string) => f.split(".").slice(0, -1).join(".");
const dbOf = (f: string) => f.split(".")[0];
/** The kinds an object can be, as Snowflake names them, each with its word and colour; the rest are "other". */
export const KINDS: [string, string, string][] = [["TABLE", "Table", "var(--p1)"], ["VIEW", "View", "var(--p2)"], ["MATERIALIZED VIEW", "Materialized view", "var(--p5)"],
  ["DYNAMIC TABLE", "Dynamic table", "var(--p4)"], ["EXTERNAL TABLE", "External table", "var(--p6)"], ["STREAM", "Stream", "var(--p3)"], ["STAGE", "Stage", "var(--p8)"], ["OTHER", "Other", "var(--p7)"]];
const KIND_OF: Record<string, string> = { "ICEBERG TABLE": "TABLE", "HYBRID TABLE": "TABLE", "EVENT TABLE": "TABLE", "SECURE VIEW": "VIEW" };
export const kindKey = (raw: unknown) => { const k = String(raw ?? "").toUpperCase().replace(/_/g, " ").trim(); const m = KIND_OF[k] || k; return KINDS.some(([x]) => x === m) ? m : "OTHER"; };
const kindOf = (k: string) => KINDS.find(([x]) => x === k) || KINDS[KINDS.length - 1];
/** The objects that match, and every object on the way from `name` to one, so a path is never cut in two. */
export function keepPaths(name: string, near: Near[], hit: (n: string) => boolean): Set<string> {
  const by = new Map(near.map((x) => [x.name, x])), keep = new Set<string>();
  near.filter((x) => hit(x.name)).forEach((x) => {
    let at: Near | undefined = x;
    while (at && !keep.has(at.name)) { keep.add(at.name); const back: string = at.link.from === at.name ? at.link.to : at.link.from; at = back === name ? undefined : by.get(back); }
  });
  return keep;
}
const linkWord = (l: Link) => (l.declared && l.copied ? "both" : l.copied ? "copied" : "declared");
const PER = 7, BW = 190, BH = 46, GAP = 12, STEP = 270, TOP = 26;
interface Box { name: string; sub: string; more?: boolean }

function Graph({ name, up, down, links, broken, kinds, onPick, labels, subs }: { name: string; up: Near[]; down: Near[]; links: Link[]; broken: Set<string>; kinds: Map<string, string>; onPick: (n: string) => void;
  labels?: Map<string, string>; subs?: Map<string, string> }) {
  const cols = new Map<number, Box[]>([[0, [{ name, sub: "this object" }]]]);
  // every step asked for gets its own column; the page scrolls sideways when there are many
  const put = (list: Near[], sign: number) => { let prev = [name]; Array.from({ length: Math.max(0, ...list.map((x) => x.d)) }, (_, i) => i + 1).forEach((d) => {
    const all = list.filter((x) => x.d === d).sort((a, b) => Number(broken.has(b.name)) - Number(broken.has(a.name)));
    if (!all.length) return;
    // Each box sits level with the boxes it links to in the column nearer this object, so links run straight.
    const pos = new Map(prev.map((n, i) => [n, i]));
    const mid = (x: Near) => { const ks = links.map((l) => (sign < 0 ? (l.from === x.name ? l.to : null) : (l.to === x.name ? l.from : null))).filter((n): n is string => n != null && pos.has(n)).map((n) => pos.get(n)!); return ks.length ? ks.reduce((t, k) => t + k, 0) / ks.length : 1e9; };
    const kept = all.slice(0, PER).sort((a, b) => mid(a) - mid(b) || a.name.localeCompare(b.name));
    prev = kept.map((x) => x.name);
    const top: Box[] = kept.map((x) => ({ name: x.name, sub: subs?.get(x.name) ?? `${kindOf(kinds.get(x.name) || "OTHER")[1].toLowerCase()}, ${linkWord(x.link)}${x.link.last ? `, last ${fmtDayShort(x.link.last.slice(0, 10))}` : ""}` }));
    if (all.length > PER) top.push({ name: `other ${fmtInt(all.length - PER)}`, sub: "in the list below", more: true });
    cols.set(sign * d, top);
  }); };
  put(up, -1); put(down, 1);
  const lanes = [...cols.keys()].sort((a, b) => a - b), rows = Math.max(...[...cols.values()].map((c) => c.length));
  const yOf = (n: number, j: number) => TOP + ((rows - n) * (BH + GAP)) / 2 + j * (BH + GAP);
  // An object both up and down keeps the place nearest the middle, so a loop is drawn once.
  const at = new Map<string, { x: number; y: number; l: number }>();
  lanes.forEach((l, i) => cols.get(l)!.forEach((b, j) => { const was = at.get(b.name); if (!b.more && (!was || Math.abs(l) < Math.abs(was.l))) at.set(b.name, { x: i * STEP, y: yOf(cols.get(l)!.length, j), l }); }));
  const W = (lanes.length - 1) * STEP + BW + 2, H = TOP + rows * (BH + GAP);
  return (
    <div className="k-lg"><svg width={W} height={H} role="group" aria-label={`${name}: ${n1(up.length, "object")} up, ${n1(down.length, "object")} down`}>
      {lanes.map((l, i) => <text key={l} x={i * STEP} y={14}>{l === 0 ? "This object" : `${n1(Math.abs(l), "step")} ${l < 0 ? "up" : "down"}`}</text>)}
      {links.map((l) => { const a = at.get(l.from), b = at.get(l.to); return a && b && b.x > a.x ? <path key={`${l.from}>${l.to}`} d={`M${a.x + BW} ${a.y + BH / 2}C${a.x + BW + 40} ${a.y + BH / 2} ${b.x - 40} ${b.y + BH / 2} ${b.x} ${b.y + BH / 2}`} /> : null; })}
      {lanes.flatMap((l, i) => cols.get(l)!.map((b, j) => {
        const t = b.more ? b.name : labels?.get(b.name) ?? shortName(b.name), go = !b.more && l !== 0, bad = broken.has(b.name);
        return (
          <g key={`${l}|${b.name}`} className={`k-lgb${l === 0 ? " k-me" : ""}${bad ? " k-bad" : ""}${go ? " k-go" : ""}`} transform={`translate(${i * STEP + 1} ${yOf(cols.get(l)!.length, j)})`}
            {...(go ? { role: "button", tabIndex: 0, onClick: () => onPick(b.name), onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(b.name); } } } : {})}>
            <title>{b.name}</title><rect width={BW} height={BH - 1} />{!b.more && <rect className="k-lgk" width={5} height={BH - 1} style={{ fill: kindOf(kinds.get(b.name) || "OTHER")[2] }} />}<text className="k-lgn" x={10} y={19}>{t.length > 23 ? `${t.slice(0, 22)}…` : t}</text><text className="k-lgs" x={10} y={36}>{bad ? "points at nothing" : b.sub}</text>
          </g>
        );
      }))}
    </svg></div>
  );
}

const DEC = "sf_lin_declared_links", COP = "sf_lin_copied_links", STREAMS = "sf_stream_stale", AT_ONCE = 100, MOST = 10000, FAR = 20;
/** The links of one object, asked from the server a step at a time: an account can hold far more links than one answer. */
export function useLinksOf(name: string, steps: number, p: ScreenProps): { loading: boolean; links: Link[]; kinds: Map<string, string>; cut: boolean; why: string | null } {
  const has = (id: string) => !!p.findingsById[id], key = `${name}|${steps}|${p.filters.window}|${JSON.stringify(p.filters.accountIds)}`;
  const [st, setSt] = React.useState<{ key: string; links: Link[]; kinds: Map<string, string>; cut: boolean; why: string | null }>({ key: "", links: [], kinds: new Map(), cut: false, why: null });
  React.useEffect(() => {
    if (!name) return undefined;
    let gone = false;
    (async () => {
      const rows: Record<string, Row[]> = { [DEC]: [], [COP]: [] };
      let cut = false, why: string | null = null;
      const ask = async (id: string, col: string, names: string[]): Promise<Row[]> => {
        if (!has(id)) return [];
        const parts = Array.from({ length: Math.ceil(names.length / AT_ONCE) }, (_, j) => names.slice(j * AT_ONCE, (j + 1) * AT_ONCE));
        const all = await Promise.all(parts.map((x) => Api.finding(id, p.filters.window, p.filters.accountIds, 5000, 0, undefined, null, x.map((n) => `${col}:${n}`)).catch((e: Error) => { why = e.message; return null; })));
        return all.flatMap((d: any) => { if (d && d.rows && d.rows_total > d.rows.length) cut = true; return (d && d.rows) || []; });
      };
      // A stream is built on its table: those links come from the stream check, read once.
      const streams: Row[] = has(STREAMS) ? (((await Api.finding(STREAMS, p.filters.window, p.filters.accountIds, 10000, 0).catch(() => null)) as any)?.rows || [])
        .filter((r: Row) => r.source_fqn && r.stream_fqn).map((r: Row) => ({ source_fqn: String(r.source_fqn).replace(/"/g, "").toUpperCase(), source_kind: "TABLE", target_fqn: String(r.stream_fqn).toUpperCase(), target_kind: "STREAM" })) : [];
      const side = async (from: string, to: string) => {
        const seen = new Set([name]);
        let edge = [name];
        for (let d = 0; d < steps && edge.length && !gone; d++) {
          const got = await Promise.all([DEC, COP].map((id) => ask(id, from, edge)));
          const at = new Set(edge);
          got[0].push(...streams.filter((r) => at.has(r[from])));
          rows[DEC].push(...got[0]); rows[COP].push(...got[1]);
          let next = [...new Set(got.flat().map((r) => r[to]).filter((x) => x != null).map(String))].filter((x) => !seen.has(x));
          if (seen.size + next.length > MOST) { cut = true; next = next.slice(0, Math.max(0, MOST - seen.size)); }
          next.forEach((x) => seen.add(x));
          edge = next;
        }
      };
      await Promise.all([side("source_fqn", "target_fqn"), side("target_fqn", "source_fqn")]);
      const kinds = new Map<string, string>();
      [...rows[DEC], ...rows[COP]].forEach((r) => { (["source", "target"] as const).forEach((e) => { const n = r[`${e}_fqn`], k = r[`${e}_kind`]; if (n != null && k != null && !kinds.has(String(n))) kinds.set(String(n), kindKey(k)); }); });
      if (!gone) setSt({ key, links: buildLinks(rows[DEC], rows[COP]), kinds, cut, why });
    })();
    return () => { gone = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return st.key === key ? { loading: false, links: st.links, kinds: st.kinds, cut: st.cut, why: st.why } : { loading: !!name, links: [], kinds: new Map(), cut: false, why: null };
}

const ROLL = 200;
/** Over ROLL objects one box each stops being read: one box per schema at each step, or per database when the
 * schemas are over ROLL too. A box's name carries its step, so a schema up and down is two boxes. */
function rollup(level: "schema" | "database", name: string, u: Near[], d: Near[], links: Link[]) {
  const keyOf = (n: string) => (level === "schema" ? schemaOf(n) : dbOf(n)), node = new Map<string, string>([[name, name]]);
  const labels = new Map<string, string>(), subs = new Map<string, string>(), count = new Map<string, number>();
  const group = (list: Near[], side: string) => {
    const by = new Map<string, Near>();
    list.forEach((x) => { const g = `${keyOf(x.name)}@${side}${x.d}`; node.set(x.name, g); count.set(g, (count.get(g) || 0) + 1); if (!by.has(g)) by.set(g, { ...x, name: g }); labels.set(g, keyOf(x.name)); });
    return [...by.values()];
  };
  const up = group(u, "u"), down = group(d, "d"), seen = new Set<string>(), out: Link[] = [];
  links.forEach((l) => { const f = node.get(l.from), t = node.get(l.to); if (f && t && f !== t && !seen.has(`${f}>${t}`)) { seen.add(`${f}>${t}`); out.push({ ...l, from: f, to: t }); } });
  count.forEach((n, g) => subs.set(g, n1(n, "object")));
  return { up, down, links: out, labels, subs, groups: up.length + down.length };
}

/** One object's lineage by object or by column. Used by the lineage page and by every story. */
export function LineageOf(props: { p: ScreenProps; name: string; kind?: Kind; steps?: "1" | "2" | "all"; broken?: Set<string>; onPick: (n: string) => void }) {
  const [by, setBy] = React.useState<"objects" | "columns">("objects");
  return (
    <>
      <div className="k-mb"><Seg label="Lineage by" value={by} onPick={setBy} options={[["objects", "Objects"], ["columns", "Columns"]]} /></div>
      {by === "objects" ? <ObjectLineage {...props} /> : <ColumnsOf p={props.p} name={props.name} onPick={props.onPick} />}
    </>
  );
}

/** One object's lineage: the figures, the graph and every object up and down. */
function ObjectLineage({ p, name, kind = "all", steps = "2", broken = new Set<string>(), onPick }: { p: ScreenProps; name: string; kind?: Kind; steps?: "1" | "2" | "all"; broken?: Set<string>; onPick: (n: string) => void }) {
  // The filter row's own steps, for a profile without the page's switch; the page's switch resets it.
  const [st, setSt] = React.useState(steps);
  React.useEffect(() => setSt(steps), [steps]);
  const max = st === "all" ? FAR : Number(st), q = useLinksOf(name, max, p);
  const [db, setDb] = React.useState(""), [sch, setSch] = React.useState(""), [part, setPart] = React.useState(""), [lk, setLk] = React.useState(""), [kd, setKd] = React.useState<Set<string>>(new Set());
  // `kind` is the page's own switch; `lk` the filter row's, also on a profile, where "both" means declared and copied.
  const links = q.links.filter((l) => (kind === "all" || (kind === "declared" ? l.declared : l.copied)) && (!lk || (lk === "both" ? l.declared && l.copied : lk === "declared" ? l.declared : l.copied)));
  if (q.loading) return <LoadingRows rows={6} />;
  if (q.why && !links.length) return <Gone title="Lineage could not be read" why={q.why} />;
  const down = new Map<string, Link[]>(), upm = new Map<string, Link[]>();
  links.forEach((l) => { down.set(l.from, [...(down.get(l.from) || []), l]); upm.set(l.to, [...(upm.get(l.to) || []), l]); });
  const u0 = reach(name, upm, (l) => l.from, max), d0 = reach(name, down, (l) => l.to, max), every = [...u0, ...d0];
  // Database, schema and part of a name narrow the picture; the objects on the way to a match stay, marked as the way.
  const word = part.trim().toLowerCase(), on = !!(db || sch || word || kd.size), kindAt = (n: string) => q.kinds.get(n) || "OTHER";
  const hit = (n: string) => (!db || dbOf(n) === db) && (!sch || schemaOf(n) === sch) && (!word || n.toLowerCase().includes(word)) && (!kd.size || kd.has(kindAt(n)));
  const kindCount = new Map<string, number>(); every.forEach((x) => kindCount.set(kindAt(x.name), (kindCount.get(kindAt(x.name)) || 0) + 1));
  const flip = (k: string) => setKd((was) => { const n = new Set(was); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const keepU = on ? keepPaths(name, u0, hit) : null, keepD = on ? keepPaths(name, d0, hit) : null;
  const u = keepU ? u0.filter((x) => keepU.has(x.name)) : u0, d = keepD ? d0.filter((x) => keepD.has(x.name)) : d0;
  const kept = new Set([name, ...u.map((x) => x.name), ...d.map((x) => x.name)]), shown = on ? links.filter((l) => kept.has(l.from) && kept.has(l.to)) : links;
  const matches = on ? [...u, ...d].filter((x) => hit(x.name)).length : 0;
  const rows = [...u.map((x) => ({ ...x, side: "up" })), ...d.map((x) => ({ ...x, side: "down" }))].filter((x) => !on || hit(x.name));
  const dbs = [...new Set(every.map((x) => dbOf(x.name)))].sort(), schs = [...new Set(every.filter((x) => !db || dbOf(x.name) === db).map((x) => schemaOf(x.name)))].sort();
  const ran = (id: string) => !!p.findingsById[id];
  const bySchema = u.length + d.length > ROLL ? rollup("schema", name, u, d, shown) : null;
  const roll = bySchema && bySchema.groups > ROLL ? { ...rollup("database", name, u, d, shown), level: "database" } : bySchema ? { ...bySchema, level: "schema" } : null;
  // A rolled-up box opens its schema or database through the filters, down to one box per object.
  const pickBox = (n: string) => { if (!roll || !n.includes("@")) { onPick(n); return; } const k = n.slice(0, n.lastIndexOf("@")); if (roll.level === "schema") { setDb(dbOf(k)); setSch(k); } else { setDb(k); setSch(""); } };
  return (
    <>
      <div className="k-facts">
        <Fact k="Built from" v={n1(u0.length, "object")} n={`${fmtInt(u0.filter((x) => x.d === 1).length)} directly`} />
        <Fact k="Feeds" v={n1(d0.length, "object")} n={`${fmtInt(d0.filter((x) => x.d === 1).length)} directly`} />
        <Fact k="Furthest" v={n1(Math.max(0, ...every.map((x) => x.d)), "step")} n={st === "all" ? `looked up to ${FAR} steps` : `looked ${n1(max, "step")} each way`} />
      </div>
      {(!ran(DEC) || !ran(COP)) && <p className="k-xs k-mut">{!ran(DEC) && !ran(COP) ? "No lineage check is in this export." : `${ran(DEC) ? "Declared" : "Copied"} links only: the other check is not in this export.`}</p>}
      {(q.links.length > 1 || lk || st !== steps) && (
        <div className="k-lookbar k-lgf">
          <label className="k-sm">Steps <select className="k-in" value={st} onChange={(e) => setSt(e.target.value as "1" | "2" | "all")}><option value="1">1 each way</option><option value="2">2 each way</option><option value="all">{`all, up to ${FAR}`}</option></select></label>
          <label className="k-sm">Database <select className="k-in" value={db} onChange={(e) => { setDb(e.target.value); setSch(""); }}><option value="">all</option>{dbs.map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
          <label className="k-sm">Schema <select className="k-in" value={sch} onChange={(e) => setSch(e.target.value)}><option value="">all</option>{schs.map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
          <label className="k-sm">Link <select className="k-in" value={lk} onChange={(e) => setLk(e.target.value)}><option value="">any</option><option value="declared">declared</option><option value="copied">copied</option><option value="both">declared and copied</option></select></label>
          <label className="k-sm">Name <input type="search" className="k-in" value={part} onChange={(e) => setPart(e.target.value)} placeholder="part of a name" aria-label="Linked objects whose name holds" /></label>
          <span className="k-lgkinds" role="group" aria-label="Kinds to show; none picked shows all">{KINDS.filter(([k]) => kindCount.has(k)).map(([k, w, c]) => (
            <button key={k} type="button" className="k-lgkind" aria-pressed={kd.has(k)} onClick={() => flip(k)}><i style={{ background: c }} />{`${w} ${fmtInt(kindCount.get(k)!)}`}</button>))}</span>
          {on && <span className="k-sm k-mut">{`${n1(matches, "object")} of ${fmtInt(every.length)} match; the objects on the way to them stay`}</span>}
        </div>
      )}
      {(on && !matches) || (lk && !every.length) ? <p className="k-sm k-mut k-none">No linked object matches.</p> : every.length ? <>
        {roll && <p className="k-sm k-mut">{`${fmtInt(u.length + d.length)} objects, shown as ${n1(roll.groups, roll.level === "schema" ? "schema box" : "database box", roll.level === "schema" ? "schema boxes" : "database boxes")}. Pick a box, or a filter, to see its objects one by one.`}</p>}
        <Graph name={name} up={roll ? roll.up : u} down={roll ? roll.down : d} links={roll ? roll.links : shown} broken={broken} kinds={q.kinds} onPick={pickBox} labels={roll?.labels} subs={roll?.subs} /></> : <p className="k-sm k-mut k-none">No recorded link: nothing declared on it, and no query copied it in the last year. A table filled by a pipe, a stage or a tool outside Snowflake has none.</p>}
      {q.cut && <p className="k-xs k-mut">{`Very connected: only the first ${fmtInt(MOST)} objects or links are read.`}</p>}
      {rows.length > 0 && (
        <details className="k-fold" open><summary>{on ? "The objects that match" : "Every object up and down"} <small>{`${fmtInt(rows.filter((x) => x.side === "up").length)} up, ${fmtInt(rows.filter((x) => x.side === "down").length)} down`}</small></summary><div>
          <CxTable ariaLabel="Every object up and down" noun="objects" n={25} cols={[{ label: "Object", width: "minmax(180px, 2fr)" }, { label: "Schema", width: "minmax(140px, 1.5fr)" }, { label: "Kind" }, { label: "Where" }, { label: "Link" }, { label: "Writers", num: true }, { label: "Last written", num: true }]}
            rows={rows.map((x) => ({ key: `${x.side}|${x.name}`, cells: [<button key="n" type="button" className="k-ob" title={x.name} onClick={() => onPick(x.name)}>{shortName(x.name)}</button>, schemaOf(x.name), kindOf(kindAt(x.name))[1], `${n1(x.d, "step")} ${x.side}`, linkWord(x.link), x.link.copied ? fmtInt(x.link.writers) : "–", x.link.last ? fmtDayShort(x.link.last.slice(0, 10)) : "–"] }))} />
          <CsvButton fileName={`lineage-${shortName(name)}`} label={`CSV, ${n1(rows.length, "object")}`} rows={rows} columns={[
            { label: "object", value: (x) => x.name }, { label: "kind", value: (x) => kindOf(kindAt(x.name))[1] }, { label: "direction", value: (x) => x.side },
            { label: "steps", value: (x) => x.d }, { label: "link", value: (x) => linkWord(x.link) }, { label: "writers", value: (x) => (x.link.copied ? x.link.writers : "") },
            { label: "last_written", value: (x) => x.link.last || "" }]} />
        </div></details>
      )}
      <LineageSql name={name} kind={q.kinds.get(name)} />
    </>
  );
}

export function LineageLook(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, bv = useSrc("sf_obj_broken_views", f, by, 5000);
  const top = (id: string, col: string) => useFindingAgg(by[id] ? id : null, f.window, f.accountIds, [col], "count", null, { top: 40 }); // eslint-disable-line react-hooks/rules-of-hooks
  const a = top(DEC, "source_fqn"), b = top(COP, "source_fqn"), c = top(DEC, "target_fqn"), d = top(COP, "target_fqn");
  const [kind, setKind] = React.useState<Kind>("all"), [steps, setSteps] = React.useState<"1" | "2" | "all">("2"), [picked, setPicked] = React.useState("");
  const list = (id: string, st: { phase: string; data: any }, word: string) => ((by[id] && st.phase === "ready" && st.data && st.data.groups) || []).filter((g: Row) => g.key[0] != null).map((g: Row) => ({ key: String(g.key[0]), name: shortName(g.key[0]), value: fmtInt(Number(g.value) || 0), note: `${word}, ${schemaOf(String(g.key[0]))}` }));
  const badRows = (bv.rows || []).filter((r) => r.status === "CRITICAL" || r.status === "WARN"), broken = new Set(badRows.map((r) => String(r.object_fqn)));
  const groups = [
    { title: "Points at nothing", unit: "missing", n: 3, rows: badRows.map((r) => ({ key: String(r.object_fqn), name: shortName(r.object_fqn), value: fmtInt(num(r.missing_count) ?? 0), note: schemaOf(String(r.object_fqn)) })) },
    { title: "Copied into the most", unit: "objects", n: 4, rows: list(COP, b, "copied") }, { title: "Most built on it", unit: "objects", n: 4, rows: list(DEC, a, "declared") },
    { title: "Copied from the most", unit: "objects", n: 3, rows: list(COP, d, "copied") }, { title: "Built from the most", unit: "objects", n: 3, rows: list(DEC, c, "declared") },
  ];
  const name = picked || (groups.slice(1).find((g) => g.rows.length) || groups[0]).rows[0]?.key || "", loading = [[DEC, a], [COP, b]].some(([id, st]: any) => by[id] && st.phase === "loading");
  return (
    <SubTab p={p} title={loading ? "…" : name ? `What feeds ${shortName(name)}, and what it feeds` : "No link between two objects in this export"}>
      {loading ? <LoadingRows rows={8} /> : !name ? <Gone title="Lineage is not shown" why={!by[DEC] && !by[COP] ? "the lineage checks are not in this export" : "no link between two objects in this export"} /> : (
        <>
          <div className="k-lookbar">
            <LookSearch windowDays={f.window} onPick={setPicked} label="Any table, view or other object" />
            <Seg label="Links" value={kind} onPick={setKind} options={[["all", "All links"], ["declared", "Declared"], ["copied", "Copied"]]} />
            <Seg label="Steps" value={steps} onPick={setSteps} options={[["1", "1 step"], ["2", "2 steps"], ["all", "All"]]} />
          </div>
          <div className="k-look">
            <LookList label="Objects" groups={groups} value={name} onPick={setPicked} />
            <LookStory title={shortName(name)} sub={schemaOf(name)} acts={<button type="button" className="k-btn k-p" onClick={() => openProfile(p.goTo, "table", name)}>Full story</button>}>
              <LineageOf p={p} name={name} kind={kind} steps={steps} broken={broken} onPick={setPicked} />
            </LookStory>
          </div>
        </>
      )}
    </SubTab>
  );
}
