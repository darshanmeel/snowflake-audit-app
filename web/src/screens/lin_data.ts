// web/src/screens/lin_data.ts -- the data behind the lineage diagram: each object's level from the picked tables, the
// columns of a picked table, each ticked column's hops up and down, and how fresh each table's last load is.
import React from "react";
import { Api } from "../api";
import type { Link } from "../components/area_lineage_explorer";
import { kindKey } from "./lin_look";
import type { ScreenProps } from "./registry";
import type { Row } from "../types";

const COLS = "sf_lin_column_links", USED = "sf_use_table_columns", LIST = "sf_obj_column_list", DECL = "sf_lin_declared_links", AT_ONCE = 100;

/** From one start: each object's signed distance (-n up, +n down) and how far it is, within max steps each way. */
/** The picked tables in chains: two share a chain when one is in the other's lineage. Tables that only meet through a
 * shared source or target, at different distances, are drawn apart: one picture each. */
export function chainsOf(starts: string[], links: Link[]): string[][] {
  const root = new Map(starts.map((s) => [s, s])), find = (s: string): string => (root.get(s) === s ? s : find(root.get(s)!));
  starts.forEach((s) => { const w = walkFrom(s, links, 20); starts.forEach((t) => { if (t !== s && w.has(t)) root.set(find(t), find(s)); }); });
  const by = new Map<string, string[]>();
  starts.forEach((s) => by.set(find(s), [...(by.get(find(s)) || []), s]));
  return [...by.values()];
}

function walkFrom(start: string, links: Link[], max: number): Map<string, number> {
  const out = new Map<string, number>([[start, 0]]);
  ([[-1, (l: Link) => [l.to, l.from]], [1, (l: Link) => [l.from, l.to]]] as [number, (l: Link) => string[]][]).forEach(([sign, next]) => {
    let edge = [start];
    for (let d = 1; d <= max && edge.length; d++) {
      const at = new Set(edge), then: string[] = [];
      links.forEach((l) => { const [a, b] = next(l); if (at.has(a) && (!out.has(b) || Math.abs(out.get(b)!) > d)) { out.set(b, sign * d); then.push(b); } });
      edge = then;
    }
  });
  return out;
}

/** Each object's level: the first picked table is 0; another picked table in its lineage keeps its true level (+5 when five
 * steps down), so the chain between them is drawn in order; one outside it starts at 0 too. Every other object is placed
 * from its nearest picked table. An object both up and down keeps the nearer side, so a loop is drawn once. */
export function levelsOf(starts: string[], links: Link[], max: number): Map<string, number> {
  if (!starts.length) return new Map();
  const first = walkFrom(starts[0], links, Math.max(max, 20)), offset = new Map(starts.map((s) => [s, first.get(s) ?? 0]));
  const out = new Map<string, number>(), dist = new Map<string, number>();
  starts.forEach((s) => walkFrom(s, links, max).forEach((l, n) => {
    if (!dist.has(n) || Math.abs(l) < dist.get(n)!) { dist.set(n, Math.abs(l)); out.set(n, offset.get(s)! + l); }
  }));
  starts.forEach((s) => out.set(s, offset.get(s)!));
  return out;
}

/** The last load of each object: the newest copy into it. An object nothing copies into has none. */
export function lastLoads(links: Link[]): Map<string, string> {
  const m = new Map<string, string>();
  links.forEach((l) => { if (l.copied && l.last && (!m.has(l.to) || l.last > m.get(l.to)!)) m.set(l.to, l.last); });
  return m;
}
export type Fresh = "current" | "recent" | "stale" | "old" | "";
/** current: loaded in the last day; recent: in 7 days; stale: in 30; old: before that. Days from the export's as-of. */
export function freshOf(last: string | undefined, asOf: string | null): Fresh {
  if (!last || !asOf) return "";
  const days = (Date.parse(asOf.slice(0, 10)) - Date.parse(last.slice(0, 10))) / 86400000;
  return days <= 1 ? "current" : days <= 7 ? "recent" : days <= 30 ? "stale" : "old";
}

async function ask(p: ScreenProps, id: string, col: string, names: string[], on: { cut: boolean; why: string | null }): Promise<Row[]> {
  if (!p.findingsById[id] || !names.length) return [];
  const parts = Array.from({ length: Math.ceil(names.length / AT_ONCE) }, (_, j) => names.slice(j * AT_ONCE, (j + 1) * AT_ONCE));
  const all = await Promise.all(parts.map((x) => Api.finding(id, p.filters.window, p.filters.accountIds, 5000, 0, undefined, null, x.map((n) => `${col}:${n}`)).catch((e: Error) => { on.why = e.message; return null; })));
  return all.flatMap((d: any) => { if (d && d.rows && d.rows_total > d.rows.length) on.cut = true; return (d && d.rows) || []; });
}

export interface TableCol { c: string; inn: number; out: number }
/** Every column of each picked table: those with lineage, with how many columns feed it and it feeds, then the columns
 * queries use that have none. */
export function useTableColumns(tables: string[], p: ScreenProps): Map<string, TableCol[]> | null {
  const k = `${tables.join(",")}|${p.filters.window}|${JSON.stringify(p.filters.accountIds)}`;
  const [st, setSt] = React.useState<{ k: string; m: Map<string, TableCol[]> } | null>(null);
  React.useEffect(() => {
    if (!tables.length) return undefined;
    let gone = false;
    (async () => {
      const on = { cut: false, why: null as string | null };
      // with lineage first; then every other column the account lists (sf_obj_column_list), else those queries use
      const [inn, out, used, all] = await Promise.all([ask(p, COLS, "target_fqn", tables, on), ask(p, COLS, "source_fqn", tables, on), ask(p, USED, "table_fqn", tables, on), ask(p, LIST, "table_fqn", tables, on)]);
      const m = new Map<string, TableCol[]>();
      tables.forEach((t) => {
        const by = new Map<string, TableCol>(), get = (c: string) => by.get(c) || by.set(c, { c, inn: 0, out: 0 }).get(c)!;
        inn.filter((r) => r.target_fqn === t).forEach((r) => { get(String(r.target_column)).inn += 1; });
        out.filter((r) => r.source_fqn === t).forEach((r) => { get(String(r.source_column)).out += 1; });
        used.filter((r) => String(r.table_fqn).toUpperCase() === t).forEach((r) => get(String(r.column_name).toUpperCase()));
        all.filter((r) => String(r.table_fqn).toUpperCase() === t).forEach((r) => String(r.column_list || "").split(", ").filter(Boolean).forEach((c) => get(c)));
        m.set(t, [...by.values()].sort((a, b) => Number(b.inn + b.out > 0) - Number(a.inn + a.out > 0) || a.c.localeCompare(b.c)));
      });
      if (!gone) setSt({ k, m });
    })();
    return () => { gone = true; };
  }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  return st && st.k === k ? st.m : null;
}

/** One column hop; `at` says, for each ticked column it carries, whether it is on the way in (source) or out (use), and
 * how many steps from that column. */
export interface ColHop { from: string; fromCol: string; to: string; toCol: string; cols: number[]; how: "copied" | "view"; queries: number; last: string | null;
  at: Record<number, { way: "source" | "use"; step: number }> }
export interface ColPaths { loading: boolean; hops: ColHop[]; kinds: Map<string, string>; dead: Set<string>; cut: boolean; why: string | null }
const ck = (t: string, c: string) => `${t}|${c}`;

/** Every hop of each ticked column, up to its first source and down to its last use, `max` hops each way. A query that
 * read through a view is drawn as table -> view -> target, the view named, as the user wrote it. */
export function useColumnPaths(ticked: { t: string; c: string }[], max: number, p: ScreenProps): ColPaths {
  const k = `${ticked.map((x) => ck(x.t, x.c)).join(",")}|${max}|${p.filters.window}|${JSON.stringify(p.filters.accountIds)}`;
  const [st, setSt] = React.useState<(ColPaths & { k: string }) | null>(null);
  React.useEffect(() => {
    if (!ticked.length) return undefined;
    let gone = false;
    (async () => {
      const on = { cut: false, why: null as string | null }, into = new Map<string, Row[]>(), outOf = new Map<string, Row[]>();
      const load = async (cache: Map<string, Row[]>, col: string, tables: string[]) => {
        const need = [...new Set(tables)].filter((t) => !cache.has(t));
        need.forEach((t) => cache.set(t, []));
        (await ask(p, COLS, col, need, on)).forEach((r) => { const t = String(r[col]); cache.set(t, [...(cache.get(t) || []), r]); });
      };
      const hops = new Map<string, ColHop>(), kinds = new Map<string, string>(), dead = new Set<string>();
      const add = (from: string, fromCol: string, to: string, toCol: string, i: number, how: ColHop["how"], r: Row, way: "source" | "use", step: number) => {
        const key = `${ck(from, fromCol)}>${ck(to, toCol)}`, h = hops.get(key) || { from, fromCol, to, toCol, cols: [], how, queries: 0, last: null, at: {} };
        if (!h.cols.includes(i)) h.cols.push(i);
        if (!h.at[i] || h.at[i].step > step) h.at[i] = { way, step };
        h.queries = Math.max(h.queries, Number(r.queries) || 0);
        if (r.last_written && (!h.last || String(r.last_written) > h.last)) h.last = String(r.last_written);
        hops.set(key, h);
        if (r.source_live === false && r.source_fqn === from) dead.add(from);
        if (r.target_live === false && r.target_fqn === to) dead.add(to);
        if (r.source_kind && r.source_fqn === from) kinds.set(from, kindKey(r.source_kind));
        if (r.target_kind && r.target_fqn === to) kinds.set(to, kindKey(r.target_kind));
      };
      const viewish = (r: Row) => kindKey(r.source_kind).includes("VIEW");
      // up: what each column was written from
      let up = ticked.map((x, i) => ({ t: x.t, c: x.c, i })), seenUp = new Set(up.map((x) => `${x.i}|${ck(x.t, x.c)}`));
      for (let d = 0; d < max && up.length && !gone; d++) {
        await load(into, "target_fqn", up.map((x) => x.t));
        const next: typeof up = [];
        up.forEach((x) => {
          const rows = (into.get(x.t) || []).filter((r) => r.target_column === x.c), direct = rows.filter((r) => r.is_direct), base = rows.filter((r) => r.is_base && !r.is_direct);
          (direct.length ? direct : rows).forEach((r) => {
            const via = (viewish(r) && direct.length) || r.is_view_read;
            add(String(r.source_fqn), String(r.source_column), x.t, x.c, x.i, via ? "view" : "copied", r, "source", d + 1);
            // through a view: the table column behind it feeds the view column; the walk goes on from the table
            const behind = via ? base : [r];
            behind.forEach((b) => {
              if (via) add(String(b.source_fqn), String(b.source_column), String(r.source_fqn), String(r.source_column), x.i, "view", b, "source", d + 2);
              const s = `${x.i}|${ck(String(b.source_fqn), String(b.source_column))}`;
              if (!seenUp.has(s)) { seenUp.add(s); next.push({ t: String(b.source_fqn), c: String(b.source_column), i: x.i }); }
            });
          });
        });
        up = next;
      }
      // A view's column has no recorded source (a view is never written): one level to what its definition reads.
      const bare = ticked.map((x, i) => ({ ...x, i })).filter((x) => ![...hops.values()].some((h) => h.to === x.t && h.toCol === x.c));
      if (bare.length) {
        const defs = await ask(p, DECL, "target_fqn", [...new Set(bare.map((x) => x.t))], on);
        bare.forEach((x) => defs.filter((r) => r.target_fqn === x.t).forEach((r) => add(String(r.source_fqn), "(its definition)", x.t, x.c, x.i, "view", { ...r, queries: 0 }, "source", 1)));
      }
      // down: what each column was written into
      let down = ticked.map((x, i) => ({ t: x.t, c: x.c, i })), seenDown = new Set(down.map((x) => `${x.i}|${ck(x.t, x.c)}`));
      for (let d = 0; d < max && down.length && !gone; d++) {
        await load(outOf, "source_fqn", down.map((x) => x.t));
        const next: typeof down = [];
        down.forEach((x) => {
          (outOf.get(x.t) || []).filter((r) => r.source_column === x.c).forEach((r) => {
            add(x.t, x.c, String(r.target_fqn), String(r.target_column), x.i, r.is_direct ? "copied" : "view", r, "use", d + 1);
            const s = `${x.i}|${ck(String(r.target_fqn), String(r.target_column))}`;
            if (!seenDown.has(s)) { seenDown.add(s); next.push({ t: String(r.target_fqn), c: String(r.target_column), i: x.i }); }
          });
        });
        down = next;
        if (into.size + outOf.size > 10000) { on.cut = true; break; }
      }
      if (!gone) setSt({ k, loading: false, hops: [...hops.values()], kinds, dead, cut: on.cut, why: on.why });
    })();
    return () => { gone = true; };
  }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  return st && st.k === k ? st : { loading: ticked.length > 0, hops: [], kinds: new Map(), dead: new Set(), cut: false, why: null };
}
