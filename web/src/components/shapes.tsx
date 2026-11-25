// web/src/components/shapes.tsx -- names a query shape the way people know it, never as a bare hash:
// its query tag (a dbt model, a dashboard, a DAG), else the task that runs it, else the table it writes or
// reads, else a description ("MERGE by SYSTEM on WH_ETL, 80 runs a day"). The hash stays as grey sub-text.
// The names come from two deep checks, fetched only for the shapes on screen (by hash, in batches) and kept
// per window and filter set, shared by every page; a busy account has far more shapes than any page shows.
import React from "react";
import { Api } from "../api";
import { fmtInt } from "../format";
import type { Row } from "../types";

export interface ShapeInfo {
  hash: string; query_type?: string | null; warehouse_name?: string | null; user_name?: string | null;
  runs?: number | null; credits?: number | null; est_usd_list?: number | null; main_query_tag?: string | null;
  task_full_name?: string | null; main_written_object?: string | null; main_read_object?: string | null;
  first_seen?: string | null; last_seen?: string | null; window_days?: number | null;
}

/** How a name was found: the sub-line says it, so a weak name reads as weak. */
export type ShapeSource = "tag" | "task" | "table" | "description";
export interface ShapeName { name: string; sub: string; source: ShapeSource; kind: string; id: string }

const NAMES = "sf_query_shape_names";
const OBJECTS = "sf_query_shape_objects";
const BATCH = 100;

let cacheKey = "";
let args: [number, string[] | null] = [30, null];
const cache = new Map<string, ShapeInfo>();
const asked = new Set<string>();
let queued = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
const subs = new Set<() => void>();

/** How many patterns seen so far carry each query tag. */
const tagUse = new Map<string, number>();
function merge(n: Row[], o: Row[]) {
  for (const r of n) {
    if (!r.query_parameterized_hash) continue;
    const h = String(r.query_parameterized_hash);
    if (!cache.has(h) && r.main_query_tag) tagUse.set(String(r.main_query_tag), (tagUse.get(String(r.main_query_tag)) || 0) + 1);
    cache.set(h, { ...(cache.get(h) || {}), ...(r as ShapeInfo), hash: h });
  }
  for (const r of o) {
    if (!r.query_parameterized_hash) continue;
    const h = String(r.query_parameterized_hash);
    cache.set(h, { ...(cache.get(h) || { hash: h }), main_written_object: r.main_written_object, main_read_object: r.main_read_object });
  }
}

const rowsOf = (id: string, match: string[]) => Api.finding(id, args[0], args[1], 1000, 0, null, null, match)
  .then((d: Row) => (d.outcome === "ok_rows" ? (d.rows || []) as Row[] : [])).catch(() => [] as Row[]);

/** Start fetching a shape's name; every subscriber re-renders when it arrives. */
function ask(hash: string) {
  if (!hash || asked.has(hash) || cache.has(hash)) return;
  asked.add(hash); queued.add(hash);
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const hs = Array.from(queued); queued = new Set();
    const key = cacheKey;
    for (let i = 0; i < hs.length; i += BATCH) {
      const m = hs.slice(i, i + BATCH).map((h) => `query_parameterized_hash:${h}`);
      Promise.all([rowsOf(NAMES, m), rowsOf(OBJECTS, m)]).then(([n, o]) => {
        if (key !== cacheKey) return;
        merge(n, o);
        subs.forEach((f) => f());
      });
    }
  }, 30);
}

function setScope(windowDays: number, accountIds: string[] | null) {
  const key = `${windowDays}|${JSON.stringify(accountIds)}|${Api.dimFilterKey()}`;
  if (key === cacheKey) return;
  cacheKey = key; args = [windowDays, accountIds];
  cache.clear(); tagUse.clear(); asked.clear(); queued = new Set();
}

function useTick() {
  const [, tick] = React.useReducer((x: number) => x + 1, 0);
  React.useEffect(() => { subs.add(tick); return () => { subs.delete(tick); }; }, []);
}

/** The names fetched so far, re-rendering as more arrive: for a table inside a page that called useShapeNames. */
export function useShapeCache(): Map<string, ShapeInfo> {
  useTick();
  return cache;
}

/** A shape's name (fetched on first use; a description from the row until it arrives). */
export function shapeNameOf(hash: string | null | undefined, row?: Row | null, days?: number): ShapeName {
  const h = String(hash || "");
  if (h) ask(h);
  const x = shapeName(hash, h ? cache.get(h) : null, row, days), info = h ? cache.get(h) : null;
  if (x.source !== "tag" || !info || (tagUse.get(String(info.main_query_tag)) || 0) < 2) return x;
  const short = (v: unknown) => String(v || "").split(".").pop(), to = short(info.main_written_object), from = short(info.main_read_object);
  return { ...x, name: `${x.name} · ${info.query_type ? String(info.query_type).replace(/_/g, " ") : "query"}${to ? ` into ${to}` : from ? ` from ${from}` : ` #${h.slice(0, 4)}`}` };
}

/** Sets the window and filters names are fetched for, and re-renders as names arrive. */
export function useShapeNames(windowDays: number, accountIds: string[] | null): Map<string, ShapeInfo> {
  setScope(windowDays, accountIds);
  useTick();
  return cache;
}

/** Every shape whose main query tag is `tag` (null while loading), for a query tag's profile. */
export function useTagShapes(tag: string | null, windowDays: number, accountIds: string[] | null): ShapeInfo[] | null {
  setScope(windowDays, accountIds);
  const [st, setSt] = React.useState<{ key: string; list: ShapeInfo[] } | null>(null);
  const key = `${cacheKey}|${tag}`;
  React.useEffect(() => {
    if (!tag) return undefined;
    let gone = false;
    rowsOf(NAMES, [`main_query_tag:${tag}`]).then((n) => {
      if (gone) return;
      merge(n, []);
      const list = n.filter((r) => r.query_parameterized_hash).map((r) => cache.get(String(r.query_parameterized_hash))!);
      list.forEach((x) => ask(x.hash));  // their tables, for the names
      setSt({ key, list });
    });
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return st && st.key === key ? st.list : null;
}

const TOOLS: Record<string, string> = { tableau: "Tableau", looker: "Looker", powerbi: "Power BI", sigma: "Sigma", metabase: "Metabase", mode: "Mode", hex: "Hex", airflow: "Airflow", dagster: "Dagster", prefect: "Prefect", dbt: "dbt", fivetran: "Fivetran", streamlit: "Streamlit" };
const toolWord = (t: string) => TOOLS[t.toLowerCase()] || t;

/** A query tag as a job name: JSON from dbt or a BI tool, "tool:a:b", "key=value;..." or the tag itself. */
export function tagName(tag: string): string {
  const t = tag.trim();
  if (t.startsWith("{")) {
    try {
      const j = JSON.parse(t);
      const node = j.node_id || j.model || j.dbt_model;
      if (node) return `dbt · ${String(node).replace(/^(model|snapshot|seed|test)\./, "")}`;
      const tool = j.tool || j.app || j.source;
      const what = j.dashboard || j.report || j.workbook || j.dag || j.job || j.name;
      if (tool && what) return `${toolWord(String(tool))} · ${what}`;
      if (what) return String(what);
      // A tool's own envelope, e.g. Tableau's {"tableau-query-origins": {...}}: the tool, plus any workbook,
      // dashboard, view or data source name inside; ids and user names never name a shape.
      const keys = Object.keys(j);
      const toolKey = keys.find((k) => TOOLS[k.toLowerCase().split(/[-_ ]/)[0]]);
      if (toolKey) {
        const inner = j[toolKey] && typeof j[toolKey] === "object" ? j[toolKey] : {};
        const nm = Object.keys(inner).find((k) => /(workbook|dashboard|view|sheet|datasource|data-source|report)[-_ ]?name/i.test(k) && inner[k]);
        return `${toolWord(toolKey.toLowerCase().split(/[-_ ]/)[0])}${nm ? ` · ${inner[nm]}` : ""}`;
      }
      return keys.length ? `Tag · ${keys[0]}` : "Tag";
    } catch (e) { /* not JSON after all: read it as text */ }
  }
  if (/[=;]/.test(t)) {
    const kv: Record<string, string> = {};
    t.split(/[;,]/).forEach((x) => { const i = x.indexOf("="); if (i > 0) kv[x.slice(0, i).trim().toLowerCase()] = x.slice(i + 1).trim(); });
    const team = kv.team || kv.owner;
    if (kv.dag) return `DAG · ${kv.dag}${team ? ` (${team})` : ""}`;
    if (kv.job || kv.model || kv.dashboard) return `${team ? `${team} · ` : ""}${kv.job || kv.model || kv.dashboard}`;
    if (kv.project) return `${team ? `${team} · ` : ""}${kv.project}`;
  }
  const parts = t.split(":").filter(Boolean);
  if (parts.length >= 2) {
    if (parts[0].toLowerCase() === "bi" && parts.length >= 3) return `${toolWord(parts[1])} · ${parts.slice(2).join(":")}`;
    return `${toolWord(parts[0])} · ${parts.slice(1).join(":")}`;
  }
  return t.length > 48 ? `${t.slice(0, 47)}…` : t;
}

const typeWord = (t: unknown) => { const s = String(t || "statement").toUpperCase(); return s === "CREATE_TABLE_AS_SELECT" ? "CTAS" : s.replace(/_/g, " "); };
const short = (fqn: string) => fqn.split(".").pop() || fqn;

/** The rule: tag, then task, then table, then a description from what the row itself knows. */
export function shapeName(hash: string | null | undefined, info: ShapeInfo | null | undefined, row?: Row | null, days?: number): ShapeName {
  const h = String(hash || "");
  const h8 = h ? `#${h.slice(0, 8)}` : "";
  const r = row || {};
  const type = typeWord((info && info.query_type) || r.query_type || r.statement_type);
  // A tag names the shape only when most of its runs carry it, not one stray tagged run.
  const tagged = info && info.main_query_tag && Number((info as Row).tagged_runs || 0) * 2 >= Number(info.runs || 0);
  const tag = (tagged ? info!.main_query_tag : null) || (!info ? r.main_query_tag : null);
  if (tag) {
    // A tag that names only the tool (every Tableau query carries the same one) adds the table it reads.
    const nm = tagName(String(tag));
    const obj = info && (info.main_written_object || info.main_read_object);
    const named = nm.includes(" · ") || !obj ? nm : `${nm} · ${type} on ${short(String(obj))}`;
    return { name: named, sub: `${type} ${h8} · named from its query tag`, source: "tag", kind: "shape", id: h };
  }
  const task = (info && info.task_full_name) || r.task_full_name;
  if (task) return { name: `Task · ${task}`, sub: `${type} ${h8} · named from the task that runs it`, source: "task", kind: "shape", id: h };
  const wrote = info && info.main_written_object, read = info && info.main_read_object;
  if (wrote && type !== "SELECT") return { name: `${type} into ${short(String(wrote))}`, sub: `${h8} · ${wrote} · named from the table it writes`, source: "table", kind: "shape", id: h };
  if (read) return { name: `${type} that reads ${short(String(read))}`, sub: `${h8} · ${read} · named from the table it scans`, source: "table", kind: "shape", id: h };
  const user = (info && info.user_name) || r.user_name || r.top_user || r.main_user_name;
  const wh = (info && info.warehouse_name) || r.warehouse_name;
  const runs = Number((info && info.runs) ?? r.runs ?? 0);
  const d = Math.max(1, Number(days || (info && info.window_days) || 30));
  const often = runs >= d * 1.5 ? `${fmtInt(Math.round(runs / d))} runs a day` : runs > 0 ? `${fmtInt(runs)} run${runs === 1 ? "" : "s"} in ${fmtInt(d)} days` : "";
  const name = [type, user ? `by ${user}` : "", wh ? `on ${wh}` : "", user || wh ? "" : `#${String(h).slice(0, 8)}`].filter(Boolean).join(" ") + (often ? `, ${often}` : "");
  return { name, sub: `${h8} · no tag, task or table in this export`, source: "description", kind: "shape", id: h };
}

/** A shape's name with its hash underneath; a button to the profile page when `onOpen` is given. */
export function ShapeLabel({ hash, names, row, days, onOpen }: { hash: string | null | undefined; names?: Map<string, ShapeInfo> | null; row?: Row | null; days?: number; onOpen?: ((n: ShapeName) => void) | null }) {
  const info = (names && names.get(String(hash || ""))) || cache.get(String(hash || "")) || null;
  if (!info && hash) ask(String(hash));
  const n = shapeName(hash, info, row, days);
  const body = <><span className="shape-nm">{n.name}</span><span className="shape-sub">{n.sub}</span></>;
  return onOpen && hash
    ? <button type="button" className="shape-lbl shape-link" onClick={(e) => { e.stopPropagation(); onOpen(n); }} title="Open this query shape's profile">{body}</button>
    : <span className="shape-lbl">{body}</span>;
}
