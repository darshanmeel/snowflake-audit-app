// web/src/screens/lin_columns.tsx -- one object's column lineage: where each column comes from, its first source hop
// by hop, where it goes, and whether it is sensitive. From sf_lin_column_links, walked in the browser a step at a time.
import React from "react";
import { Api } from "../api";
import { fmtDayShort, fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { LoadingRows } from "../components/kit";
import { CsvButton } from "../components/csv";
import { LineageSql } from "./lin_sql";
import { Fact, Gone } from "./cost_kit";
import { KINDS, kindKey } from "./lin_look";
import { n1, shortName } from "./topic_kit";
import type { ScreenProps } from "./registry";
import type { Row } from "../types";

const COLS = "sf_lin_column_links", TAGGED = "sf_gov_sensitive_columns_unprotected", MAYBE = "sf_secx_sensitive_lineage_untagged";
const HOPS = 20, AT_ONCE = 100, MOST = 10000;
interface Hop { fqn: string; col: string; kind: string; how: "direct" | "view" }
const key = (t: string, c: string) => `${t}|${c}`;
const colourOf = (k: string) => (KINDS.find(([x]) => x === k) || KINDS[KINDS.length - 1])[2];
const wordOf = (k: string) => (KINDS.find(([x]) => x === k) || KINDS[KINDS.length - 1])[1].toLowerCase();

/** The links into this object and out of it, and the links behind its sources up to HOPS steps back. */
function useColumnLinks(name: string, p: ScreenProps) {
  const has = (id: string) => !!p.findingsById[id], k = `${name}|${p.filters.window}|${JSON.stringify(p.filters.accountIds)}`;
  const [st, setSt] = React.useState<{ k: string; into: Row[]; out: Row[]; back: Map<string, Row[]>; tagged: Set<string>; maybe: Set<string>; cut: boolean; why: string | null } | null>(null);
  React.useEffect(() => {
    if (!name || !has(COLS)) return undefined;
    let gone = false;
    (async () => {
      let why: string | null = null, cut = false;
      const ask = async (id: string, col: string, names: string[]): Promise<Row[]> => {
        if (!has(id) || !names.length) return [];
        const parts = Array.from({ length: Math.ceil(names.length / AT_ONCE) }, (_, j) => names.slice(j * AT_ONCE, (j + 1) * AT_ONCE));
        const all = await Promise.all(parts.map((x) => Api.finding(id, p.filters.window, p.filters.accountIds, 5000, 0, undefined, null, x.map((n) => `${col}:${n}`)).catch((e: Error) => { why = e.message; return null; })));
        return all.flatMap((d: any) => { if (d && d.rows && d.rows_total > d.rows.length) cut = true; return (d && d.rows) || []; });
      };
      const [into, out, tg, mb] = await Promise.all([ask(COLS, "target_fqn", [name]), ask(COLS, "source_fqn", [name]), ask(TAGGED, "table_fqn", [name]), ask(MAYBE, "target_table", [name])]);
      // Behind each source table, a step at a time, for each column's first source.
      const back = new Map<string, Row[]>(), seen = new Set([name]);
      into.forEach((r) => back.set(key(name, String(r.target_column)), [...(back.get(key(name, String(r.target_column))) || []), r]));
      let edge = [...new Set(into.map((r) => String(r.source_fqn)))].filter((t) => !seen.has(t));
      for (let d = 1; d < HOPS && edge.length && !gone; d++) {
        edge.forEach((t) => seen.add(t));
        const got = await ask(COLS, "target_fqn", edge);
        got.forEach((r) => { const c = key(String(r.target_fqn), String(r.target_column)); back.set(c, [...(back.get(c) || []), r]); });
        edge = [...new Set(got.map((r) => String(r.source_fqn)))].filter((t) => !seen.has(t));
        if (seen.size + edge.length > MOST) { cut = true; edge = edge.slice(0, Math.max(0, MOST - seen.size)); }
      }
      if (!gone) setSt({ k, into, out, back, tagged: new Set(tg.map((r) => String(r.column_name).toUpperCase())), maybe: new Set(mb.filter((r) => !r.target_tagged).map((r) => String(r.target_column).toUpperCase())), cut, why });
    })();
    return () => { gone = true; };
  }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  return st && st.k === k ? st : null;
}

/** The chain back from one column: at each step the source the query named (a view when it read through one), to the
 * first column with no source of its own. Where a column has several sources, the busiest is followed. */
function chainBack(start: string, col: string, back: Map<string, Row[]>): { hops: Hop[]; more: number } {
  const hops: Hop[] = [], seen = new Set<string>();
  let at = key(start, col), more = 0;
  for (let i = 0; i < HOPS; i++) {
    const rows = (back.get(at) || []).filter((r) => r.is_direct || !(back.get(at) || []).some((x) => x.is_direct));
    if (!rows.length) break;
    if (!i) more = new Set(rows.map((r) => key(String(r.source_fqn), String(r.source_column)))).size - 1;
    const r = [...rows].sort((a, b) => Number(b.queries) - Number(a.queries))[0], next = key(String(r.source_fqn), String(r.source_column));
    if (seen.has(next)) break;
    seen.add(next);
    const kind = kindKey(r.source_kind);
    hops.unshift({ fqn: String(r.source_fqn), col: String(r.source_column), kind, how: kind === "VIEW" || kind === "MATERIALIZED VIEW" ? "view" : "direct" });
    at = next;
  }
  return { hops, more };
}

type Label = "sensitive" | "maybe" | "";
export function ColumnsOf({ p, name, onPick }: { p: ScreenProps; name: string; onPick: (n: string) => void }) {
  const q = useColumnLinks(name, p);
  const [find, setFind] = React.useState(""), [only, setOnly] = React.useState<Set<string>>(new Set()), [pick, setPick] = React.useState("");
  if (!p.findingsById[COLS]) return <Gone title="Column lineage is not shown" why="not in this export: run the export again (sf_lin_column_links)" />;
  if (!q) return <LoadingRows rows={6} />;
  if (q.why && !q.into.length && !q.out.length) return <Gone title="Column lineage could not be read" why={q.why} />;
  const label = (c: string): Label => (q.tagged.has(c) ? "sensitive" : q.maybe.has(c) ? "maybe" : "");
  const cols = [...new Set([...q.into.map((r) => String(r.target_column)), ...q.out.map((r) => String(r.source_column))])].sort();
  const lines = cols.map((c) => {
    const inn = q.into.filter((r) => r.target_column === c), direct = inn.filter((r) => r.is_direct), named = (direct.length ? direct : inn);
    const outs = q.out.filter((r) => r.source_column === c), chain = chainBack(name, c, q.back);
    const last = [...inn, ...outs].map((r) => String(r.last_written || "")).sort().pop() || "";
    return { c, lab: label(c), named, outs, chain, writes: inn.reduce((a, r) => Math.max(a, Number(r.queries) || 0), 0), last };
  });
  const flip = (k: string) => setOnly((was) => { const n = new Set(was); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const count = (k: string) => lines.filter((x) => (k === "none" ? !x.named.length : x.lab === k)).length;
  const shown = lines.filter((x) => (!find.trim() || x.c.toLowerCase().includes(find.trim().toLowerCase()))
    && (!only.size || (only.has("none") && !x.named.length) || (x.lab && only.has(x.lab))));
  const cur = lines.find((x) => x.c === pick) || shown[0];
  const furthest = Math.max(0, ...lines.map((x) => x.chain.hops.length));
  const hop = (h: Hop, i: number) => (
    <React.Fragment key={`${h.fqn}.${h.col}.${i}`}>
      <button type="button" className="k-lcol" style={{ borderLeftColor: colourOf(h.kind) }} onClick={() => onPick(h.fqn)} title={`${h.fqn}.${h.col}`}>
        <b>{`${shortName(h.fqn)}.${h.col}`}</b><small>{wordOf(h.kind)}{label(h.col) && h.fqn === name ? ` · ${label(h.col)}` : ""}</small></button>
      <span className="k-lcol-arrow">{h.how === "view" ? "through a view →" : "copied →"}</span>
    </React.Fragment>);
  return (
    <>
      <div className="k-facts">
        <Fact k="Columns with a source" v={`${fmtInt(lines.filter((x) => x.named.length).length)} of ${fmtInt(lines.length)}`} n="written from another column" />
        <Fact k="Go further" v={n1(lines.filter((x) => x.outs.length).length, "column")} n={`into ${n1(new Set(q.out.map((r) => r.target_fqn)).size, "object")}`} />
        <Fact k="Sensitive" v={`${fmtInt(count("sensitive"))} tagged`} n={`${fmtInt(count("maybe"))} maybe: copied from a tagged column`} />
        <Fact k="Longest chain" v={n1(furthest, "hop")} n="back to the first source" />
      </div>
      <div className="k-lookbar k-lgf">
        <label className="k-sm">Column <input type="search" className="k-in" value={find} onChange={(e) => setFind(e.target.value)} placeholder="part of a name" aria-label="Columns whose name holds" /></label>
        <span className="k-lgkinds" role="group" aria-label="Show only; none picked shows all">
          {([["sensitive", "Sensitive"], ["maybe", "Maybe sensitive"], ["none", "No source"]] as const).filter(([k]) => count(k)).map(([k, w]) => (
            <button key={k} type="button" className="k-lgkind" aria-pressed={only.has(k)} onClick={() => flip(k)}>{`${w} ${fmtInt(count(k))}`}</button>))}
        </span>
      </div>
      {!shown.length ? <p className="k-sm k-mut k-none">No column matches.</p> : (
        <CxTable ariaLabel="Its columns: where each comes from and goes" noun="columns" n={25} minWidth={980}
          cols={[{ label: "Column", width: "minmax(150px, 1.2fr)" }, { label: "Label" }, { label: "Comes from", width: "minmax(200px, 2fr)" }, { label: "First source", width: "minmax(200px, 2fr)" }, { label: "Goes to", num: true }, { label: "Writes", num: true }, { label: "Last", num: true }]}
          rows={shown.map((x) => ({ key: x.c, onOpen: () => setPick(x.c), cells: [
            <b key="c">{x.c}</b>,
            x.lab === "sensitive" ? <span key="l" className="k-tag k-crit">sensitive</span> : x.lab === "maybe" ? <span key="l" className="k-tag k-warn">maybe sensitive</span> : "",
            x.named.length ? `${shortName(x.named[0].source_fqn)}.${x.named[0].source_column}${x.named.length > 1 ? ` +${x.named.length - 1}` : ""}${kindKey(x.named[0].source_kind).includes("VIEW") ? ", a view" : ""}` : <span key="n" className="k-mut">no source recorded</span>,
            x.chain.hops.length ? `${shortName(x.chain.hops[0].fqn)}.${x.chain.hops[0].col} · ${n1(x.chain.hops.length, "hop")}` : "–",
            x.outs.length ? n1(x.outs.length, "column") : "0", x.writes ? fmtInt(x.writes) : "–", x.last ? fmtDayShort(x.last.slice(0, 10)) : "–"] }))} />
      )}
      {shown.length > 0 && <CsvButton fileName={`column-lineage-${shortName(name)}`} label={`CSV, ${n1(shown.length, "column")}`} rows={shown} columns={[
        { label: "column", value: (x) => x.c }, { label: "label", value: (x) => x.lab },
        { label: "comes_from", value: (x) => x.named.map((r) => `${r.source_fqn}.${r.source_column}`).join("; ") },
        { label: "first_source", value: (x) => (x.chain.hops[0] ? `${x.chain.hops[0].fqn}.${x.chain.hops[0].col}` : "") }, { label: "hops", value: (x) => x.chain.hops.length },
        { label: "goes_to", value: (x) => x.outs.map((r) => `${r.target_fqn}.${r.target_column}`).join("; ") }, { label: "writes", value: (x) => x.writes }, { label: "last_written", value: (x) => x.last }]} />}
      {cur && (
        <>
          <h3 className="k-tk-h3">{`${cur.c}, hop by hop`}</h3>
          <div className="k-lcol-flow">
            {cur.chain.hops.map(hop)}
            <span className="k-lcol k-me"><b>{`${shortName(name)}.${cur.c}`}</b><small>{`this column${cur.lab ? ` · ${cur.lab === "maybe" ? "maybe sensitive" : "sensitive"}` : ""}`}</small></span>
            {cur.outs.length > 0 && <span className="k-lcol-arrow">copied into →</span>}
            {cur.outs.length > 0 && <span className="k-lcol-list">{cur.outs.slice(0, 6).map((r) => (
              <button key={`${r.target_fqn}.${r.target_column}`} type="button" className="k-lcol" style={{ borderLeftColor: colourOf(kindKey(r.target_kind)) }} onClick={() => onPick(String(r.target_fqn))} title={`${r.target_fqn}.${r.target_column}`}>
                <b>{`${shortName(r.target_fqn)}.${r.target_column}`}</b><small>{`${wordOf(kindKey(r.target_kind))}${r.last_written ? `, last ${fmtDayShort(String(r.last_written).slice(0, 10))}` : ""}`}</small></button>))}
              {cur.outs.length > 6 && <small className="k-mut">{`and ${fmtInt(cur.outs.length - 6)} more`}</small>}</span>}
          </div>
          {cur.chain.more > 0 && <p className="k-xs k-mut">{`It has ${n1(cur.chain.more + 1, "source")}; the busiest is followed.`}</p>}
          <LineageSql name={name} column={cur.c} />
        </>
      )}
      {q.cut && <p className="k-xs k-mut">{`Very connected: only the first ${fmtInt(MOST)} objects back are read.`}</p>}
    </>
  );
}
