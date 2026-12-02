// web/src/components/profile.tsx -- Object profile: everything the export knows about one table, view,
// procedure, stage, pipe, task, app, query shape or query tag, on one page. Search by name, or open it
// from any name in the app. One request (/api/profile/checks) brings every check's rows for the object;
// the page reads the inventory checks into a header, cards and blocks, and lists the rest as checks it trips.
import React from "react";
import { THINGS } from "../screens/things";
import { Api, getJson } from "../api";
import { DrawerBus } from "./drawer";
import { fmtDayShort, fmtInt, fmtMoney, fmtMoneyOf } from "../format";
import { HashState } from "./hash_state";
import { PageIntro, StatusPill } from "./primitives";
import { SummaryTile, SummaryTileRow } from "./overview_tile";
import { getCheckLabel } from "./labels";
import { QUERY_HOME } from "./tab_registry";
import { TaskFocus } from "./names";
import { OnlyContext, RunInSnowflakeButton } from "./run_in_snowflake";
import { ShapeLabel, shapeName, shapeNameOf, tagName, useShapeNames, useTagShapes } from "./shapes";
import type { OnlyObject } from "./run_in_snowflake";
import type { ShapeInfo } from "./shapes";
import { coveredDays } from "../range_store";
import { StorageSplit, gbText, splitOf } from "./storage_mix";
import type { Part } from "./storage_mix";
import type { Filters, Finding, GoToFn, Meta, Row } from "../types";

export type ProfileKind = "table" | "object" | "shape" | "tag" | "warehouse" | "user" | "role" | "database" | "task";
interface Target { kind: ProfileKind; id: string }
// Each check's summary for the object, as GET /api/findings computes it; rows only for the checks the page draws.
interface CheckRows { query_id: string; title: string; actions?: string[] | null; rows_total: number; window_days: number; rows: Row[]; match_col?: string | null;
  status_counts?: Record<string, number> | null; money?: Row | null; affected?: Row | null }

// The open profile lives in the hash (pk, pid), so a profile link can be shared.
function readTarget(): Target | null {
  try {
    const p = HashState.get();
    const kind = p.get("pk") as ProfileKind | null, id = p.get("pid");
    return kind && id ? { kind, id } : null;
  } catch (e) { return null; }
}
const subs = new Set<() => void>();
let cur: Target | null = readTarget();
function setTarget(t: Target | null) {
  cur = t;
  try { HashState.set({ pk: t ? t.kind : null, pid: t ? t.id : null }); } catch (e) { /* no hash here */ }
  subs.forEach((f) => f());
}

// Back: the thing follows the hash.
if (typeof window !== "undefined") window.addEventListener("hashchange", () => {
  const t = readTarget();
  if ((t && t.kind) === (cur && cur.kind) && (t && t.id) === (cur && cur.id)) return;
  cur = t; subs.forEach((f) => f());
});

export const clearProfile = () => setTarget(null);

/** Opens the profile of one object, shape or tag from anywhere in the app. Without a goTo (a rows sheet,
 * a drawer) it writes the hash, which the shell follows, and drops the open drawer from it. */
export function openProfile(goTo: GoToFn | null | undefined, kind: ProfileKind, id: string | null | undefined) {
  if (!id) return;
  HashState.step();
  // "WH_ETL (1001)": the checks know the name.
  setTarget({ kind, id: String(id).replace(/ \(\d+\)$/, "") });
  if (goTo) { goTo({ tab: "profile" }); return; }
  const p = HashState.get();
  ["open", "ocol", "oval", "olabel", "subtab", "focus"].forEach((k) => p.delete(k));
  p.set("tab", "profile");
  window.location.hash = p.toString();
}

// Columns whose value names something with a profile, and which kind.
export const PROFILE_COLS: Record<string, ProfileKind> = {
  table_fqn: "table", lineage_fqn: "table", source_fqn: "table", target_fqn: "table", main_written_object: "table", main_read_object: "table",
  object_fqn: "object", app_fqn: "object", procedure_name: "object", root_procedure_name: "object",
  query_parameterized_hash: "shape", shape_hash: "shape", main_query_tag: "tag",
};

/** A cell value that opens its profile. */
export function ProfileLink({ col, value, children }: { col: string; value: unknown; children?: React.ReactNode }) {
  const kind = PROFILE_COLS[col];
  const v = value == null ? "" : String(value);
  if (!kind || !v || v.startsWith("(")) return <>{children ?? v}</>;
  return <button type="button" className="pf-link" title="Open its profile" onClick={(e) => { e.stopPropagation(); openProfile(null, kind, v); }}>{children ?? v}</button>;
}

export function useTarget(): Target | null {
  const [, tick] = React.useReducer((x: number) => x + 1, 0);
  React.useEffect(() => { subs.add(tick); return () => { subs.delete(tick); }; }, []);
  return cur;
}

const plural = (n: number, one: string, many?: string) => `${fmtInt(n)} ${n === 1 ? one : (many || `${one}s`)}`;
const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? 0 : Number(v));
const day = (v: unknown) => (v ? fmtDayShort(String(v).slice(0, 10)) : "–");
const money = (v: number) => (v > 0 && v < 0.5 ? "under $1" : fmtMoney(v, 0));
const short = (fqn: string) => String(fqn).split(".").pop() || String(fqn);
const FIX_TIER: Record<string, string> = { free: "Free", config: "Config", spend: "Spend" };

/** "(free)" / "(config)" / "(spend)" at the end of an action becomes its tag, cheapest first. */
export function fixesOf(actions: (string | null | undefined)[]): { tag: string; text: string }[] {
  const order = ["Free", "Config", "Spend", ""];
  const out = actions.filter(Boolean).map((a) => {
    const m = /\((free|config|spend)(?:\s*\/\s*spend)?\)\s*\.?\s*$/i.exec(String(a));
    const text = String(a).replace(/^\d+\)\s*/, "").replace(/\s*\((free|config|spend)(?:\s*\/\s*spend)?\)\s*\.?\s*$/i, "");
    return { tag: m ? FIX_TIER[m[1].toLowerCase()] : "", text: text.charAt(0).toUpperCase() + text.slice(1) };
  });
  const seen = new Set<string>();
  return out.filter((x) => (seen.has(x.text) ? false : (seen.add(x.text), true))).sort((a, b) => order.indexOf(a.tag) - order.indexOf(b.tag));
}

const KIND_WORD: Record<string, string> = { waste: "Possible waste", saving: "Possible saving", saving_month: "Saving / month", spend: "Spend", spend_month: "Storage / month", change: "Change", context: "Context" };

// ── blocks ──────────────────────────────────────────────────────────────────────────────────────
function Block({ id, title, sub, ids, days, span, children, more, only }: { only?: OnlyObject; id?: string; title: string; sub?: React.ReactNode; ids?: string[]; days?: number; span?: boolean; children: React.ReactNode; more?: React.ReactNode }) {
  return (
    <section id={id} className={`card pf-block${span ? " span2" : ""}`} aria-label={title}>
      <div className="pf-block-head">
        <div><div className="card-title">{title}</div>{sub && <div className="pf-sub">{sub}</div>}</div>
        {ids && ids.length > 0 && <RunInSnowflakeButton ids={ids} title={title} pageDays={days} only={only} />}
      </div>
      {children}
      {more && <div className="pf-more">{more}</div>}
    </section>
  );
}

/** One bar per day: neutral colour, first, middle and last day on the axis, every value in the label. */
function Cols({ points, unit, fmt = (v: number) => fmtInt(v) }: { points: { day: string; v: number }[]; unit: string; fmt?: (v: number) => string }) {
  if (!points.length) return <div className="muted">No day in this window had any.</div>;
  const max = Math.max(...points.map((p) => p.v), 0) || 1;
  const aria = points.map((p) => `${day(p.day)}: ${fmt(p.v)} ${unit}`).join("; ");
  const ax = [points[0], points[Math.floor(points.length / 2)], points[points.length - 1]];
  return (
    <div className="pf-cols-wrap">
      <div className="pf-cols" role="img" aria-label={aria}>
        {points.map((p) => <span key={p.day} className="pf-col" style={{ height: `${Math.max(p.v > 0 ? 3 : 0, (100 * p.v) / max)}%` }} title={`${day(p.day)}: ${fmt(p.v)} ${unit}`} />)}
      </div>
      <div className="pf-axis">{ax.map((p, i) => <span key={i}>{day(p.day)}</span>)}</div>
    </div>
  );
}

/** Reads and writes stacked per day, each in its own colour; DDL counts as a write, as in the Writes tile. */
function RwCols({ rows }: { rows: Row[] }) {
  const pts = rows.map((r) => ({ day: String(r.usage_date).slice(0, 10), r: num(r.read_queries), w: num(r.write_queries) + num(r.ddl_queries) }));
  const max = Math.max(...pts.map((p) => p.r + p.w), 0) || 1;
  const sumR = pts.reduce((s, p) => s + p.r, 0), sumW = pts.reduce((s, p) => s + p.w, 0);
  const text = (p: { day: string; r: number; w: number }) => `${day(p.day)}: ${plural(p.r, "read")}, ${plural(p.w, "write")}`;
  const ax = [pts[0], pts[Math.floor(pts.length / 2)], pts[pts.length - 1]];
  return (
    <div className="pf-cols-wrap">
      <div className="pf-rw-key"><span><i className="rw-r" />Reads <b>{fmtInt(sumR)}</b></span><span><i className="rw-w" />Writes <b>{fmtInt(sumW)}</b></span></div>
      <div className="pf-cols" role="img" aria-label={pts.map(text).join("; ")}>
        {pts.map((p) => (
          <span key={p.day} className="pf-rw" style={{ height: `${(100 * (p.r + p.w)) / max}%` }} title={text(p)}>
            {p.w > 0 && <span className="rw-w" style={{ flexGrow: p.w }} />}
            {p.r > 0 && <span className="rw-r" style={{ flexGrow: p.r }} />}
          </span>
        ))}
      </div>
      <div className="pf-axis">{ax.map((p, i) => <span key={i}>{day(p.day)}</span>)}</div>
    </div>
  );
}

interface BarRow { key: string; label: React.ReactNode; value: number; text: string; sub?: React.ReactNode; onClick?: (() => void) | null }
function Bars({ rows, n = 8, aria }: { rows: BarRow[]; n?: number; aria: string }) {
  const [all, setAll] = React.useState(false);
  if (!rows.length) return <div className="muted">None in this window.</div>;
  const max = Math.max(...rows.map((r) => r.value), 0) || 1;
  const shown = all ? rows : rows.slice(0, n);
  return (
    <div className="pf-bars" role="list" aria-label={aria}>
      {shown.map((r) => (
        <div key={r.key} className="pf-bar" role="listitem">
          <div className="pf-bar-top">
            {r.onClick ? <button type="button" className="pf-link" onClick={r.onClick}>{r.label} →</button> : <span className="pf-bar-label">{r.label}</span>}
            <span className="pf-bar-val">{r.text}</span>
          </div>
          <span className="pf-track" aria-hidden="true"><span className="pf-fill" style={{ width: `${Math.max(1.5, (100 * r.value) / max)}%` }} /></span>
          {r.sub && <div className="pf-bar-sub">{r.sub}</div>}
        </div>
      ))}
      {rows.length > n && <button type="button" className="ck-link" onClick={() => setAll((x) => !x)}>{all ? "Show fewer" : `Show all ${fmtInt(rows.length)}`}</button>}
    </div>
  );
}

/** A grid table that stacks into labelled cards on a phone; it never scrolls sideways. */
function Grid({ head, rows, cols }: { head: string[]; rows: { key: string; cells: React.ReactNode[] }[]; cols: string }) {
  if (!rows.length) return <div className="muted">None in this window.</div>;
  return (
    <div className="pf-grid" role="table" style={{ ["--pf-cols" as any]: cols } as React.CSSProperties}>
      <div className="pf-tr pf-th" role="row">{head.map((h, i) => <span key={i} role="columnheader">{h}</span>)}</div>
      {rows.map((r) => (
        <div key={r.key} className="pf-tr" role="row">
          {r.cells.map((c, i) => <span key={i} role="cell" data-label={head[i]}>{c}</span>)}
        </div>
      ))}
    </div>
  );
}

// ── data ────────────────────────────────────────────────────────────────────────────────────────
function useProfileRows(match: string[] | null, windowDays: number): { by: Record<string, CheckRows> | null; error: string | null } {
  const [st, setSt] = React.useState<{ key: string; by: Record<string, CheckRows> | null; error: string | null }>({ key: "", by: null, error: null });
  const key = match ? `${windowDays}|${match.join("|")}` : "";
  React.useEffect(() => {
    if (!match) return undefined;
    let gone = false;
    setSt({ key, by: null, error: null });
    getJson("/api/profile/checks", { match, window: windowDays, limit: 200 })
      .then((d: Row) => { if (!gone) setSt({ key, by: Object.fromEntries((d.checks || []).map((c: CheckRows) => [c.query_id, c])), error: null }); })
      .catch((e: Error) => { if (!gone) setSt({ key, by: null, error: e.message || String(e) }); });
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return st.key === key ? st : { by: null, error: null };
}

function matchFor(t: Target, tagShapes: ShapeInfo[] | null): string[] | null {
  if (t.kind === "shape") return ["query_parameterized_hash", "group_id", "query_hash", "shape_hash"].map((c) => `${c}:${t.id}`);
  if (t.kind === "tag") {
    if (!tagShapes) return null;
    const hs = tagShapes.map((s) => `query_parameterized_hash:${s.hash}`);
    return hs.length ? hs.slice(0, 100) : [`main_query_tag:${t.id}`];
  }
  const id = t.id;
  return ["table_fqn", "object_fqn", "lineage_fqn", "source_fqn", "target_fqn", "procedure_name", "root_procedure_name", "app_fqn", "app_name", "task_full_name", "pipe_name"].map((c) => `${c}:${c === "app_name" ? id.toUpperCase() : id}`);
}

// ── search ──────────────────────────────────────────────────────────────────────────────────────
function Search({ windowDays, onPick }: { windowDays: number; onPick: (t: Target) => void }) {
  const [q, setQ] = React.useState("");
  const [res, setRes] = React.useState<{ q: string; matches: Row[]; more: number } | null>(null);
  React.useEffect(() => {
    const s = q.trim();
    if (s.length < 2) { setRes(null); return undefined; }
    let gone = false;
    const t = setTimeout(() => {
      getJson("/api/profile/search", { q: s, window: windowDays }).then((d: Row) => { if (!gone) setRes(d as any); }).catch(() => { if (!gone) setRes({ q: s, matches: [], more: 0 }); });
    }, 200);
    return () => { gone = true; clearTimeout(t); };
  }, [q, windowDays]);
  return (
    <div className="pf-search">
      <input type="search" className="pf-input" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a table, view, warehouse, user, role, database, procedure, stage, pipe, task, app, query shape or query tag"
        placeholder="Find a table, view, warehouse, user, role, task, app, query shape or query tag…" />
      {res && (
        <div className="pf-results" role="list">
          {!res.matches.length && <div className="muted">{`Nothing in this export is named like "${res.q}".`}</div>}
          {res.matches.map((m) => (
            <button key={`${m.kind}|${m.id}`} type="button" role="listitem" className="pf-result" onClick={() => { setQ(""); setRes(null); onPick({ kind: m.kind, id: m.id }); }}>
              <span className="pf-result-name">{m.kind === "tag" ? tagName(String(m.name)) : m.name}</span><span className="pf-result-sub">{m.sub}</span>
            </button>
          ))}
          {res.more > 0 && <div className="muted">{`${fmtInt(res.more)} more: type more of the name.`}</div>}
        </div>
      )}
    </div>
  );
}

// ── the page ────────────────────────────────────────────────────────────────────────────────────
export interface ProfilePageProps { filters: Filters; meta: Meta | null; findingsById: Record<string, Finding>; goTo: GoToFn; role?: string }

/** A thing with a story page (screens/things.tsx) opens there; a table, an object or a query tag opens its profile. */
export function ProfilePage(props: ProfilePageProps) {
  const t = useTarget();
  useShapeNames(props.filters.window, props.filters.accountIds);
  React.useEffect(() => () => { HashState.set({ pk: null, pid: null, pt: null }); }, []);
  const thing = t ? THINGS[t.kind] : undefined;
  // The shell draws a thing over the page, with its own tabs (App.tsx).
  if (t && thing) return null;
  return <ObjectProfile {...props} />;
}

function ObjectProfile({ filters, meta, findingsById, goTo }: ProfilePageProps) {
  const t = useTarget();
  const shapes = useShapeNames(filters.window, filters.accountIds);
  const tagShapes = useTagShapes(t && t.kind === "tag" ? t.id : null, filters.window, filters.accountIds);
  const match = t ? matchFor(t, tagShapes) : null;
  const { by, error } = useProfileRows(match, filters.window);
  const days = coveredDays(filters.window);
  const pick = (x: Target) => setTarget(x);
  const open = (kind: ProfileKind, id: string | null | undefined) => { if (id) setTarget({ kind, id: String(id) }); };
  const head = (title: React.ReactNode, overline: string, lede?: React.ReactNode) => (
    <PageIntro overline={overline} title={title} verdict={lede} scope="Everything this export knows about one object, query shape or query tag, from every check that names it." />
  );
  if (!t) {
    return (
      <div className="pf">
        {head("Object profile", `Object profile · last ${days} days`, "Pick a table, view, procedure, stage, pipe, task, app, query shape or query tag to see who uses it, how, what it costs and what is wrong with it.")}
        <Search windowDays={filters.window} onPick={pick} />
        <TopTables window={filters.window} days={days} onPick={pick} />
      </div>
    );
  }
  const loading = !by && !error;
  const B = by || {};
  const rowsOf = (id: string) => (B[id] ? B[id].rows.filter((r) => !r.is_total_row) : []);
  const has = (id: string) => !!B[id] && B[id].rows.length > 0;
  const name = t.kind === "shape" ? shapeNameOf(t.id, null, days).name : t.kind === "tag" ? tagName(t.id) : t.id;
  const overline = `Object profile · ${t.kind === "shape" ? "query shape" : t.kind === "tag" ? "query tag" : t.kind} · last ${days} days`;

  let body: React.ReactNode = null, lede: React.ReactNode = null;
  if (!loading && !error) {
    const r = t.kind === "table" || t.kind === "object" ? objectParts(t, B, rowsOf, has, days, findingsById, meta, goTo, open, shapes)
      : t.kind === "shape" ? shapeParts(t, B, rowsOf, days, shapes, open)
        : tagParts(t, rowsOf, days, tagShapes, shapes, open);
    body = r.body; lede = r.lede;
  }
  // Every check with rows for it, flagged first, then by $: the ones the blocks above read are listed too.
  const checks = Object.values(B).map((c) => {
    const sc = c.status_counts || {};
    const sev = sc.CRITICAL ? "critical" : sc.WARN ? "warn" : sc.NOT_ASSESSED ? "not_assessed" : "ok";
    const m = c.money;
    const usd = m && m.usd != null && !m.reason && !m.mixed_currency ? Number(m.usd) : null;
    return { c, m, sev, usd, kind: m ? String(m.kind || "") : "" };
  }).filter((x) => x.c.rows_total > 0);
  // A check opened from here shows this object's rows only: a table sets the Table filter, anything else
  // opens the check narrowed to the column that named it.
  const openCheckFor = (c: CheckRows, home: { tab: string; subtab: string | null } | undefined) => {
    const to = home || { tab: "findings", subtab: null };
    if (t.kind === "table" && (c.match_col === "table_fqn" || c.match_col === "lineage_fqn" || c.match_col === "object_fqn")) {
      Api.setDimFilter({ ...Api.dimFilter(), table: [t.id] });
      goTo({ ...to, focusQueryId: c.query_id });
      return;
    }
    goTo({ ...to, focusQueryId: null });
    if (c.match_col) setTimeout(() => DrawerBus.open({ id: c.query_id, col: c.match_col, val: t.id, label: name }), 0);
  };
  const rank: Record<string, number> = { critical: 0, warn: 1, not_assessed: 2, ok: 3 };
  checks.sort((a, b) => rank[a.sev] - rank[b.sev] || (b.usd || 0) - (a.usd || 0));
  const flagged = checks.filter((x) => x.sev === "critical" || x.sev === "warn");
  const fixes = fixesOf(flagged.flatMap((x) => (x.c.actions || []).slice(0, 2))).slice(0, 5);

  return (
    <div className="pf">
      {head(<span className="pf-name">{name}</span>, overline, loading ? "…" : error ? `Could not load this profile: ${error}` : lede)}
      <Search windowDays={filters.window} onPick={pick} />
      {t.kind === "shape" && <div className="pf-basis">{`Money is query-attributed compute at list price: idle time and queries under ~100 ms are not in it · #${t.id}`}</div>}
      {loading && <div className="card"><span className="muted">…</span></div>}
      {!loading && !error && !checks.length && (
        <div className="card"><span className="muted">{`No check in this export names ${name} for the last ${days} days. A deep export (the default) adds readers, columns, lineage and procedures.`}</span></div>
      )}
      <OnlyContext.Provider value={match ? { match, label: name } : null}>{body}</OnlyContext.Provider>
      {!loading && !error && checks.length > 0 && (
        <div className="pf-blocks">
          {fixes.length > 0 && (
            <Block title="Fix, cheapest first" sub={`From the ${plural(flagged.length, "check")} that flag it`} span>
              <ol className="pf-fixes">{fixes.map((x, i) => <li key={i}>{x.tag && <span className={`pf-tag t-${x.tag.toLowerCase()}`}>{x.tag}</span>}{x.text}</li>)}</ol>
            </Block>
          )}
          <Block id="pf-checks" title="Checks that name it" sub={`${plural(checks.length, "check")} · ${fmtInt(flagged.length)} flag it · they describe the same object, so never add their $`} span>
            <Grid head={["Status", "Check", "Rows", "$ in these rows"]} cols="minmax(96px, .6fr) minmax(200px, 2fr) minmax(60px, .5fr) minmax(120px, 1fr)"
              rows={checks.map((x) => {
                const home = QUERY_HOME[x.c.query_id];
                return {
                  key: x.c.query_id,
                  cells: [
                    <StatusPill kind={x.sev} />,
                    <button type="button" className="pf-link" onClick={() => openCheckFor(x.c, home)}>
                      {getCheckLabel(x.c.query_id, x.c.title).title} →</button>,
                    fmtInt(x.c.rows_total),
                    x.usd != null ? <span>{x.m && x.m.unit === "currency" ? fmtMoneyOf(x.m as any, x.usd, 0) : money(x.usd)} <span className="pf-kind">{KIND_WORD[x.kind] || x.kind}</span></span> : <span className="muted">{x.m ? "Not priced" : "–"}</span>,
                  ],
                };
              })} />
          </Block>
        </div>
      )}
    </div>
  );
}

interface Fact { k: string; v: string; sub?: string; share?: number; mono?: boolean }

/** The object's facts as label and value, one cell each; active days also as a small bar. */
function FactGrid({ facts }: { facts: Fact[] }) {
  return (
    <dl className="pf-factgrid">
      {facts.map((f) => (
        <div key={f.k}>
          <dt>{f.k}</dt>
          <dd className={f.mono ? "mono" : undefined}>{f.v}</dd>
          {f.share != null && <span className="pf-meter" aria-hidden="true"><span style={{ width: `${Math.min(100, f.share * 100)}%` }} /></span>}
          {f.sub && <span className="pf-factsub">{f.sub}</span>}
        </div>
      ))}
    </dl>
  );
}

function TileList({ items }: { items: (string | null)[] }) {
  return <ul className="pf-tilelist">{items.filter(Boolean).map((x) => <li key={x as string}>{x}</li>)}</ul>;
}

/** Before anything is picked: the costliest tables to query and to store, then every table by how it is used;
 * each name opens its profile, and each group opens all its rows (CSV) in the check window. */
function TopTables({ window, days, onPick }: { window: number; days: number; onPick: (x: Target) => void }) {
  const [d, setD] = React.useState<Row | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  React.useEffect(() => {
    let gone = false;
    setD(null);
    getJson("/api/profile/top", { window, n: 15 }).then((x: Row) => { if (!gone) setD(x); }).catch((e: Error) => { if (!gone) setErr(e.message); });
    return () => { gone = true; };
  }, [window]);
  const list = (rows: Row[] | null | undefined, sub: (r: Row) => string): React.ReactNode => {
    if (!d) return <div className="muted">{err ? `– ${err}` : "…"}</div>;
    if (rows == null) return <div className="muted">– Not in this export (sf_storage_table_compute_cost).</div>;
    if (!rows.length) return <div className="muted">{`No priced table in the last ${days} days.`}</div>;
    return <Bars aria="Costliest tables" n={15} rows={rows.map((r) => ({ key: String(r.fqn), label: short(String(r.fqn)), value: num(r.usd), text: money(num(r.usd)),
      sub: `${String(r.fqn).split(".").slice(0, -1).join(".")} · ${sub(r)}`, onClick: () => onPick({ kind: "table", id: String(r.fqn) }) }))} />;
  };
  const pats: Row[] = (d && d.patterns) || [];
  const order = ["read_and_written", "read_not_written", "written_not_read", "no_read_no_write"];
  return (
    <div className="pf-blocks">
      {d && d.patterns === null && <div className="muted span2">– Tables by use: not in this export (sf_use_last_active).</div>}
      {pats.length > 0 && (
        <Block title="Tables by use" sub="Reads and writes over all the history the export holds (up to a year) · storage at your price a month" ids={["sf_use_last_active"]} span>
          <div className="pf-pats">
            {order.map((k) => pats.find((x) => x.pattern === k)).filter(Boolean).map((x) => (
              <button key={x!.pattern} type="button" className={`pf-pat p-${x!.pattern}`} onClick={() => DrawerBus.open({ id: "sf_use_last_active", col: "use_pattern", val: x!.pattern, label: PATTERN[x!.pattern] })}
                title="Every table in this group, as rows you can download">
                <span className="pf-pat-k">{PATTERN[x!.pattern]}</span>
                <b>{fmtInt(num(x!.tables))}</b>
                <span className="pf-pat-s">{`${gbText(num(x!.storage_gb))}${x!.usd_month != null ? ` · ${money(num(x!.usd_month))} a month` : ""}`}</span>
                <span className="pf-pat-go">All as rows →</span>
              </button>
            ))}
          </div>
        </Block>
      )}
      <Block title="Costliest to query" sub={`Compute that read or wrote each table, last ${days} days · query attribution, so idle time is not in it`} ids={["sf_storage_table_compute_cost"]} days={days}>
        {list(d && d.compute, (r) => `${fmtInt(num(r.read_queries))} reads · ${fmtInt(num(r.write_queries))} writes`)}
      </Block>
      <Block title="Costliest to store" sub="A month, at your storage price: live, Time Travel and Fail-safe bytes" ids={["sf_storage_table_compute_cost"]}>
        {list(d && d.storage, (r) => `${num(r.storage_gb) >= 1024 ? `${(num(r.storage_gb) / 1024).toFixed(1)} TB` : `${num(r.storage_gb).toFixed(1)} GB`}`)}
      </Block>
      {order.map((k) => pats.find((x) => x.pattern === k)).filter(Boolean).map((x) => (
        <Block key={x!.pattern} title={`${PATTERN[x!.pattern]}: the biggest`} sub={`${fmtInt(num(x!.tables))} tables · the ${Math.min(15, num(x!.tables))} largest by storage`} ids={["sf_use_last_active"]}
          more={<button type="button" className="pf-link" onClick={() => DrawerBus.open({ id: "sf_use_last_active", col: "use_pattern", val: x!.pattern, label: PATTERN[x!.pattern] })}>{`All ${fmtInt(num(x!.tables))} as rows (CSV) →`}</button>}>
          <Bars aria={PATTERN[x!.pattern]} n={15} rows={(x!.top as Row[]).map((r) => ({ key: String(r.fqn), label: short(String(r.fqn)), value: num(r.storage_gb), text: gbText(num(r.storage_gb)),
            sub: `${String(r.fqn).split(".").slice(0, -1).join(".")} · read ${day(r.last_read_at)} · written ${day(r.last_write_at)}`, onClick: () => onPick({ kind: "table", id: String(r.fqn) }) }))} />
        </Block>
      ))}
    </div>
  );
}

type Open = (kind: ProfileKind, id: string | null | undefined) => void;
type RowsOf = (id: string) => Row[];

function lineageBlock(t: Target, rowsOf: RowsOf, open: Open, days: number, empty?: string | null) {
  const id = t.id.toUpperCase();
  // Declared dependencies and the table-to-table copies queries made; sf_lin_table_flows holds only counts
  // per table (its fan-in and fan-out), shown under the map.
  const links: Row[] = [...rowsOf("sf_lin_declared_links").map((r) => ({ ...r, how: "declared" })), ...rowsOf("sf_lin_copied_links").map((r) => ({ ...r, how: "written" }))];
  const flow = rowsOf("sf_lin_table_flows").find((r) => String(r.table_fqn || "").toUpperCase() === id);
  const up = new Map<string, string>(), down = new Map<string, string>();
  links.forEach((l) => {
    const s = String(l.source_fqn || "").toUpperCase(), g = String(l.target_fqn || "").toUpperCase();
    if (g === id && s) up.set(s, l.how); else if (s === id && g) down.set(g, l.how);
  });
  if (!up.size && !down.size && !flow) {
    return empty ? <Block title="Upstream and downstream" ids={["sf_lin_declared_links", "sf_lin_copied_links"]} days={days}><div className="muted">{empty}</div></Block> : null;
  }
  return (
    <Block title="Upstream and downstream" sub="One step each way; every step is in Lineage › Explorer · left: what it is built from · right: what is built on it or filled from it · solid: in its definition, not a query someone ran · dashed: rows a query wrote from one table into another, in this window only" ids={["sf_lin_declared_links", "sf_lin_copied_links"]} days={days} span
      more={<>{[["sf_lin_declared_links", "Declared"], ["sf_lin_copied_links", "Written"]].flatMap(([q, w]) => [["target_fqn", "upstream"], ["source_fqn", "downstream"]].map(([c, side]) => (
        <button key={q + c} type="button" className="pf-link pf-more-link" onClick={() => DrawerBus.open({ id: q, col: c, val: t.id, label: `${w} ${side} of ${short(t.id)}` })}>{`${w} ${side} as rows →`}</button>)))}</>}>
      <LineageMap id={t.id} up={up} down={down} open={open} />
      {flow && <div className="pf-basis">{`Queries in the last ${days} days wrote into it from ${plural(num(flow.fed_by_tables), "table")} and from it into ${plural(num(flow.feeds_tables), "table")}, moving ${fmtInt(num(flow.columns_in) + num(flow.columns_out))} columns`}</div>}
    </Block>
  );
}

const PATTERN: Record<string, string> = { read_and_written: "Read and written", read_not_written: "Read, not written", written_not_read: "Written, never read", no_read_no_write: "No read, no write" };

// "TRUNCATE_TABLE 30, INSERT 30" as people say it: "30 TRUNCATE, 30 INSERT".
const stmtWords = (v: unknown) => String(v).split(", ").map((x) => { const i = x.lastIndexOf(" "); return `${x.slice(i + 1)} ${x.slice(0, i).replace(/_TABLE$/, "").replace(/_/g, " ")}`; }).join(", ");

const LIN_SHOWN = 8;
const LIN_ROW = 46;

/** This object in the middle, what it reads from on the left, what it feeds on the right; each name opens its profile. */
function LineageMap({ id, up, down, open }: { id: string; up: Map<string, string>; down: Map<string, string>; open: Open }) {
  const side = (m: Map<string, string>) => {
    const all = Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    return { shown: all.slice(0, LIN_SHOWN), more: Math.max(0, all.length - LIN_SHOWN) };
  };
  const L = side(up), R = side(down);
  const rows = Math.max(1, L.shown.length + (L.more ? 1 : 0), R.shown.length + (R.more ? 1 : 0));
  const h = rows * LIN_ROW;
  const y = (i: number, n: number) => (h - n * LIN_ROW) / 2 + i * LIN_ROW + LIN_ROW / 2;
  const mid = h / 2;
  // Curves in a 0..100 wide box, stretched to the card; the strokes keep their width.
  const curve = (x1: number, y1: number, x2: number, y2: number) => `M${x1},${y1} C${(x1 + x2) / 2},${y1} ${(x1 + x2) / 2},${y2} ${x2},${y2}`;
  const node = (fqn: string, how: string, top: number, cls: string) => (
    <button key={fqn} type="button" className={`lm-node ${cls}`} style={{ top: top - 19 }} title={`${fqn} · ${how === "declared" ? "view or dependency" : "data written across"}`} onClick={() => open("table", fqn)}>
      <span className="lm-name">{short(fqn)}</span><span className="lm-db">{fqn.split(".").slice(0, -1).join(".")}</span>
    </button>
  );
  const nL = L.shown.length + (L.more ? 1 : 0), nR = R.shown.length + (R.more ? 1 : 0);
  return (
    <div className="lm-map" style={{ height: h }} role="img" aria-label={`${id} reads from ${up.size} and feeds ${down.size} objects`}>
      <svg className="lm-wires" viewBox={`0 0 100 ${h}`} preserveAspectRatio="none" aria-hidden="true">
        {L.shown.map(([f, how], i) => <path key={f} d={curve(31, y(i, nL), 38, mid)} className={how === "declared" ? "" : "lm-dash"} vectorEffect="non-scaling-stroke" />)}
        {R.shown.map(([f, how], i) => <path key={f} d={curve(62, mid, 69, y(i, nR))} className={how === "declared" ? "" : "lm-dash"} vectorEffect="non-scaling-stroke" />)}
      </svg>
      {L.shown.map(([f, how], i) => node(f, how, y(i, nL), "lm-left"))}
      {L.more > 0 && <button type="button" className="lm-node lm-left lm-more" style={{ top: y(L.shown.length, nL) - 19 }} onClick={() => DrawerBus.open({ id: "sf_lin_declared_links", col: "target_fqn", val: id, label: `Upstream of ${short(id)}` })}>{`+${fmtInt(L.more)} more, as rows →`}</button>}
      {!up.size && <span className="lm-node lm-left lm-none" style={{ top: mid - 19 }}>Nothing upstream in this window</span>}
      <span className="lm-node lm-self" style={{ top: mid - 19 }} title={id}><span className="lm-name">{short(id)}</span><span className="lm-db">{id.split(".").slice(0, -1).join(".")}</span></span>
      {R.shown.map(([f, how], i) => node(f, how, y(i, nR), "lm-right"))}
      {R.more > 0 && <button type="button" className="lm-node lm-right lm-more" style={{ top: y(R.shown.length, nR) - 19 }} onClick={() => DrawerBus.open({ id: "sf_lin_declared_links", col: "source_fqn", val: id, label: `Downstream of ${short(id)}` })}>{`+${fmtInt(R.more)} more, as rows →`}</button>}
      {!down.size && <span className="lm-node lm-right lm-none" style={{ top: mid - 19 }}>Nothing downstream in this window</span>}
    </div>
  );
}

function AccessBlock({ fqn }: { fqn: string }) {
  const [st, setSt] = React.useState<{ rows: Row[] | null; why: string | null }>({ rows: null, why: null });
  React.useEffect(() => {
    let gone = false;
    getJson("/api/access/explore", { kind: "object", name: fqn })
      .then((d: Row) => { if (!gone) setSt({ rows: d.holders || [], why: null }); })
      .catch((e: Error) => { if (!gone) setSt({ rows: null, why: String(e.message || e).replace(/^\d+ /, "") }); });
    return () => { gone = true; };
  }, [fqn]);
  const users = (st.rows || []).filter((r) => r.kind === "user");
  const roles = (st.rows || []).filter((r) => r.kind !== "user");
  const uniq = (a: string[]) => Array.from(new Set(a));
  const all = uniq(users.map((u) => String(u.name)));
  const ofCls = (c: string) => uniq(users.filter((u) => u.cls === c).map((u) => String(u.name)));
  const admins = uniq(users.filter((u) => u.admin).map((u) => String(u.name)));
  // The role holding the grant is the last step before the object on each path: count the users each one brings.
  const via = new Map<string, Set<string>>();
  users.forEach((u) => (u.paths || []).forEach((p: string[]) => {
    const r = p.length >= 3 ? p[p.length - 2] : null;
    if (r) { if (!via.has(r)) via.set(r, new Set()); via.get(r)!.add(String(u.name)); }
  }));
  const byRole: BarRow[] = [...via.entries()].map(([r, set]) => ({ key: r, label: r, value: set.size, text: plural(set.size, "user") })).sort((a, b) => b.value - a.value);
  const names = (n: string[]) => n.join(", ");
  return (
    <Block title="Who can access it" sub="Grants on the object, followed through every role to each user (deep)" ids={["sf_acc_grant_links"]} only={{ match: [`name:${fqn}`], label: fqn }}
      more={<a className="pf-link" href={`#tab=access&subtab=explorer&explore=object:${encodeURIComponent(fqn)}`}>Every user and path in Who can access what →</a>}>
      {st.why ? <div className="muted">{`– ${st.why}`}</div> : !st.rows ? <div className="muted">…</div> : (
        <>
          <div className="pf-nums">
            {[["Users", all], ["Can read", ofCls("read")], ["Can write", ofCls("write")], ["Own or manage", ofCls("own")]].map(([k, v]) => (
              <div key={k as string}><b>{fmtInt((v as string[]).length)}</b><span>{k as string}</span></div>))}
            <div><b>{fmtInt(uniq(roles.map((r) => String(r.name))).length)}</b><span>Roles</span></div>
          </div>
          {all.length <= 10 ? <div className="pf-facts">{all.length ? <div>{names(all)}</div> : <div className="muted">No user holds a grant on it.</div>}</div> : (
            <>
              <div className="pf-eyebrow">Roles that grant it, by users they bring</div>
              <Bars aria="Roles that grant access, by users" n={5} rows={byRole.slice(0, 5)} />
            </>
          )}
          {admins.length > 0 && <div className="muted">{`${plural(admins.length, "user")} reach it through an admin role.`}</div>}
        </>
      )}
    </Block>
  );
}

/** One fetch, shown as "…" while it loads and "– why" when it fails. */
function useGet(url: string, params: Record<string, any>): { d: Row | null; why: string | null } {
  const key = JSON.stringify([url, params]);
  const [st, setSt] = React.useState<{ key: string; d: Row | null; why: string | null }>({ key: "", d: null, why: null });
  React.useEffect(() => {
    let gone = false;
    getJson(url, params).then((d: Row) => { if (!gone) setSt({ key, d, why: null }); })
      .catch((e: Error) => { if (!gone) setSt({ key, d: null, why: String(e.message || e).replace(/^\d+ /, "") }); });
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return st.key === key ? st : { d: null, why: null };
}

const usdCall = (v: unknown) => (v == null ? "–" : num(v) > 0 && num(v) < 0.01 ? "under 1¢" : fmtMoney(num(v), num(v) < 100 ? 2 : 0));
const at = (v: unknown) => (v ? `${day(v)} ${String(v).slice(11, 16)}` : "–");
const secs = (v: unknown) => (v == null ? "–" : num(v) >= 120 ? `${fmtInt(Math.round(num(v) / 60))} min` : `${num(v).toFixed(1)} s`);
const newest = (rows: Row[]) => at(rows.map((r) => String(r.last_at || "")).sort().pop());

/** A stored procedure: how often it ran, who ran it, per day, and each call's time and cost. */
function ProcBlocks({ name, days, tables }: { name: string; days: number; tables: number | null }) {
  const { d, why } = useGet("/api/profile/calls", { name, window: days });
  if (why) return <Block title="Calls"><div className="muted">{`– ${why}`}</div></Block>;
  if (!d) return <Block title="Calls"><div className="muted">…</div></Block>;
  const who: Row[] | null = d.who;
  const runs: Row[] | null = d.calls;
  const n = (who || []).reduce((s, w) => s + num(w.calls), 0);
  const users = new Set((who || []).map((w) => String(w.user_name))).size;
  const tot: Row[] = d.totals || [];
  const whole = tot.find((x) => x.cost_basis === "whole_call"), nested = tot.find((x) => x.cost_basis === "own_statements");
  const main = whole || nested;
  const priced = !!main && num(main.priced) > 0;
  const noLog = "– The access log is not in this export.";
  return (
    <>
      <SummaryTileRow compact>
        <SummaryTile label="Calls" value={who ? fmtInt(n) : main ? fmtInt(tot.reduce((s, x) => s + num(x.calls), 0)) : "–"}
          base={who || main ? `successful calls, last ${days} days` : "the access log is not in this export"} />
        <SummaryTile label="Called by" value={who ? fmtInt(users) : "–"} unit={!who ? undefined : users === 1 ? " user" : " users"} base={who && who.length ? `last ${newest(who)} UTC` : "–"} />
        <SummaryTile label="Tables it touched" value={tables == null ? "–" : fmtInt(tables)} base={tables == null ? "not in this export" : "read, written or changed by its statements"} />
        <SummaryTile label="Cost a call" value={priced ? usdCall(num(main!.usd) / num(main!.priced)) : "–"} kind="Spend"
          base={priced ? <TileList items={[`${fmtInt(num(main!.priced))} of ${plural(num(main!.calls), whole ? "call" : "nested call")} priced`, `dearest ${usdCall(main!.max_usd)} · ${usdCall(main!.usd)} in all`,
            !whole ? "already in the outer procedure's cost" : nested ? `${plural(num(nested.calls), "nested call")} not in it` : null]} />
            : d.totals ? "no call has attributed compute" : "not in this export: export again"} />
      </SummaryTileRow>
      <div className="pf-blocks">
        <Block title="Calls per day" sub="Successful calls · UTC" ids={["sf_use_access_log"]}>
          {!d.days ? <div className="muted">{noLog}</div> : <Cols points={d.days} unit="calls" />}
        </Block>
        <Block title="Who called it" sub="User, role and client, and the procedure or app it was called from" ids={["sf_use_access_log"]}>
          {who ? <Bars aria="Callers" n={6} rows={who.map((w, i) => ({ key: String(i), label: String(w.user_name), value: num(w.calls), text: plural(num(w.calls), "call"),
            sub: `${w.role_name || "–"} · ${w.client || "–"}${w.via ? ` · ${/^(procedure|streamlit) /.test(String(w.via)) ? "inside " : ""}${w.via}` : ""} · last ${at(w.last_at)}` }))} /> : <div className="muted">{noLog}</div>}
        </Block>
        <Block title="Each call" sub="Newest first, up to 100 · compute attributed to the call and the statements it ran; idle time is not in it" ids={["sf_use_procedure_calls"]} days={days} span>
          {!runs ? <div className="muted">– Time and cost per call are not in this export. Export again to add them.</div>
            : <>
              <Grid head={["Started (UTC)", "User", "Role", "Warehouse", "Time", "Cost"]} cols="minmax(110px, .8fr) minmax(130px, 1.3fr) minmax(130px, 1.3fr) minmax(130px, 1.2fr) minmax(70px, .5fr) minmax(90px, .6fr)"
                rows={runs.map((r) => ({ key: String(r.query_id), cells: [at(r.started_at), String(r.user_name || "–"), String(r.role_name || "–"), String(r.warehouse_name || "–"), secs(r.elapsed_s),
                  <span title={r.usd == null ? "Nothing attributed: under about 100 ms, an adaptive warehouse or serverless task, or the newest 8 hours" : r.cost_basis === "own_statements" ? "Its own statements only; also inside the outer call's cost" : "The whole call"}>{`${usdCall(r.usd)}${r.cost_basis === "own_statements" ? " (nested)" : ""}`}</span>] }))} />
              {d.truncated && <div className="muted">The export kept only its newest calls.</div>}
            </>}
        </Block>
      </div>
    </>
  );
}

/** A Streamlit app: who opened it, who can, what it runs as and what it reads. */
function AppBlocks({ name, days, open }: { name: string; days: number; open: Open }) {
  const { d, why } = useGet("/api/access/apps", { app: name.toUpperCase(), window: days });
  if (why) return <Block title="Streamlit app"><div className="muted">{`– ${why}`}</div></Block>;
  if (!d) return <Block title="Streamlit app"><div className="muted">…</div></Block>;
  const who: Row[] = d.who || [], objs: Row[] = d.objects || [], as: Row[] = d.runs_as || [];
  // a live app always has an owner grant: no grant rows at all means not recorded, not "nobody"
  const known = !!d.shares && d.shares.length > 0;
  const live: Row[] | null = known ? (d.shares as Row[]).filter((r) => !r.revoked_at) : null;
  return (
    <>
      <SummaryTileRow compact>
        <SummaryTile label="Runs" value={fmtInt(who.reduce((s, w) => s + num(w.runs), 0))} base={`opens and reruns, last ${days} days`} />
        <SummaryTile label="Opened by" value={fmtInt(who.length)} unit={who.length === 1 ? " user" : " users"} base={who.length ? `last ${newest(who)} UTC` : "nobody in the window"} />
        <SummaryTile label="Can open it" value={known && d.can_open ? fmtInt(d.can_open.length) : "–"} unit={known && d.can_open ? " users" : undefined} base={!known ? "no grant on it in this export" : d.can_open ? "through the roles it is shared with" : "no grant links in this export"} />
        <SummaryTile label="Queries it ran" value={fmtInt(as.reduce((s, x) => s + num(x.queries), 0))} base={d.rights === "caller" ? "as each viewer" : as.length ? `as ${as[0].role_name}` : "none in the window"} />
      </SummaryTileRow>
      <div className="pf-blocks">
        <Block title="Who opened it" sub="Runs per user, with the role they used" ids={["sf_use_streamlit_access"]}>
          {who.length ? <Bars aria="Viewers" n={8} rows={who.map((w) => ({ key: String(w.user_name), label: String(w.user_name), value: num(w.runs), text: plural(num(w.runs), "run"),
            sub: `${w.roles || "–"} · ${plural(num(w.days), "day")} · last ${at(w.last_at)}` }))} /> : <div className="muted">Nobody opened it in this window.</div>}
        </Block>
        <Block title="What it reads and writes" sub="Objects its queries touched" ids={["sf_use_access_log"]} only={{ match: [`via:streamlit ${name.toUpperCase()}`], label: name }}>
          {objs.length ? <Bars aria="Objects" n={8} rows={objs.map((r) => ({ key: String(r.object_fqn), label: String(r.object_fqn), value: num(r.reads) + num(r.writes) + num(r.ddl),
            text: [num(r.reads) ? plural(num(r.reads), "read") : null, num(r.writes) ? plural(num(r.writes), "write") : null, num(r.ddl) ? `${fmtInt(num(r.ddl))} DDL` : null].filter(Boolean).join(" · "),
            sub: `${String(r.object_domain || "").toLowerCase()} · last ${at(r.last_at)}`,
            onClick: () => open(/TABLE/.test(String(r.object_domain)) ? "table" : "object", String(r.object_fqn)) }))} /> : <div className="muted">No object recorded for it in this window.</div>}
        </Block>
        <Block title="Shared with" sub="Live grants on the app" ids={["sf_acc_streamlit_shares"]}>
          {!live ? <div className="muted">– No grant on it in this export, so who it is shared with is not known.</div> : live.length
            ? <ul>{live.slice(0, 12).map((r, i) => <li key={i}>{`${r.grantee_name} · ${String(r.privilege || "").toLowerCase()}`}</li>)}{live.length > 12 && <li className="muted">{`and ${fmtInt(live.length - 12)} more`}</li>}</ul>
            : <div className="muted">Shared with nobody.</div>}
        </Block>
      </div>
    </>
  );
}

function objectParts(t: Target, B: Record<string, CheckRows>, rowsOf: RowsOf, has: (id: string) => boolean, days: number,
  findingsById: Record<string, Finding>, meta: Meta | null, goTo: GoToFn, open: Open, shapes: Map<string, ShapeInfo> | null) {
  const act = rowsOf("sf_use_table_activity").find((r) => r.row_level === "table");
  const la = rowsOf("sf_use_last_active").find((r) => !r.is_total_row);
  const oa = rowsOf("sf_use_object_activity").find((r) => !r.is_total_row);
  const isTable = !!act;
  const kindWord = String((act && act.table_type) || (la && (la.object_subtype || la.object_kind)) || (oa && (oa.object_subtype || oa.object_domain)) || (has("sf_use_table_procedures") ? "procedure" : "object")).toLowerCase().replace(/_/g, " ");
  const domain = String((oa && oa.object_domain) || (la && la.object_kind) || "").toLowerCase();
  const isApp = !act && !domain && (!!B.sf_use_streamlit_access || !!B.sf_acc_streamlit_shares || rowsOf("sf_obj_streamlit_notebooks").some((r) => /streamlit/i.test(String(r.app_type))));
  const what = isApp ? "Streamlit app" : domain && !act && !kindWord.includes(domain) ? `${kindWord} ${domain}` : kindWord;
  const owner = (act && act.table_owner) || (la && la.object_owner) || (oa && oa.object_owner);
  const created = (act && act.created) || (la && la.created) || (oa && oa.created);
  const reads = act ? num(act.read_queries) : oa ? num(oa.read_queries) : 0;
  // A view or other object missing from object activity: its last read (a year of history) tells 0 from "not kept".
  const asOf = meta && meta.as_of_date ? Date.parse(`${String(meta.as_of_date).slice(0, 10)}T00:00:00Z`) : NaN;
  const lastRead = la && la.last_read_at ? Date.parse(String(la.last_read_at).slice(0, 10)) : NaN;
  const readInWindow = Number.isFinite(lastRead) && Number.isFinite(asOf) && lastRead >= asOf - days * 86400000;
  const oaRan = !!findingsById.sf_use_object_activity && findingsById.sf_use_object_activity.outcome === "ok_rows";
  const runs = /task|procedure|pipe|function|alert/.test(String((oa && oa.object_domain) || (la && la.object_kind) || "").toLowerCase());
  const writes = act ? num(act.write_queries) : oa ? num(oa.write_queries) : 0;
  const lastAt = (la && la.last_active_at) || (oa && oa.last_activity_at) || (act && (act.last_read_at || act.last_write_at));
  const price = (() => { const f = findingsById.sf_use_table_activity || Object.values(findingsById)[0]; return f && f.export_price ? f.export_price.storage_price_usd_tb_month : null; })();
  const gb = act ? num(act.storage_gb) : la ? num(la.storage_gb) : 0;
  const disc = meta && meta.discount_pct != null ? num(meta.discount_pct) : 0;
  const stor = price != null && gb ? (gb / 1024) * Number(price) * (1 - disc) : null;
  const uw = rowsOf("sf_storage_unused_tables")[0];
  const cc = rowsOf("sf_storage_table_compute_cost").find((r) => !r.is_total_row);
  const writeUsd = cc && (cc.est_write_usd_list_disc ?? cc.est_write_usd_list) != null ? num(cc.est_write_usd_list_disc ?? cc.est_write_usd_list)
    : uw && uw.est_write_usd_list != null ? num(uw.est_write_usd_list_disc ?? uw.est_write_usd_list) : null;
  const readUsd = cc && cc.est_read_usd_list != null ? num(cc.est_read_usd_list_disc ?? cc.est_read_usd_list) : null;
  const procs = rowsOf("sf_use_table_procedures");
  const asProc = procs.filter((r) => String(r.procedure_name).toUpperCase() === t.id.toUpperCase() || String(r.root_procedure_name).toUpperCase() === t.id.toUpperCase());
  const onTable = procs.filter((r) => String(r.table_fqn).toUpperCase() === t.id.toUpperCase());
  const readers = rowsOf("sf_use_table_readers");
  // a table's own rows name procedures too; only an object that is not a table can be one
  const isProc = !act && (domain === "procedure" || (!domain && asProc.length > 0));
  const people = Array.from(new Set(readers.map((r) => String(r.user_name))));
  const flaggedN = Object.values(B).filter((c) => !!(c.status_counts && (c.status_counts.CRITICAL || c.status_counts.WARN))).length;

  const crit = Object.values(B).some((c) => !!(c.status_counts && c.status_counts.CRITICAL));
  const toChecks = () => { const el = document.getElementById("pf-checks"); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); };
  const lede = (
    <ul className="pf-lede">
      <li>{`${/^[aeiou]/i.test(what) ? "An" : "A"} ${what}${owner ? `, owned by ${owner}` : ""}`}</li>
      {!isProc && !isApp && <li>{isTable || oa ? `${plural(reads, "read")} and ${plural(writes, "write")} in the last ${days} days${people.length ? `, by ${plural(people.length, "user")}` : ""}` : "No reads or writes recorded for it"}</li>}
      {lastAt && <li>{`Last active ${day(lastAt)}`}</li>}
      {asProc.length > 0 && <li>{`As a procedure it touched ${plural(new Set(asProc.map((r) => r.table_fqn)).size, "table")}`}</li>}
      <li>{flaggedN
        ? <button type="button" className={`pf-flag ${crit ? "crit" : "warn"}`} onClick={toChecks}>{`${plural(flaggedN, "check")} flag it ↓`}</button>
        : <span className="pf-flag ok">No check flags it</span>}</li>
    </ul>
  );
  // Active, Time Travel, Fail-safe and clone bytes (from this export on): what the storage is made of.
  const split: Part[] | null = act && act.active_gb != null && act.time_travel_gb != null
    ? splitOf(num(act.active_gb), num(act.time_travel_gb), num(act.failsafe_gb), num(act.clone_gb))
    : null;
  // Why a section is empty: its check did not run (left out of a lite or standard export), or ran with no rows here.
  const why = (id: string, what: string) => {
    const f = findingsById[id];
    if (!f) return `– ${what}: not in this export.`;
    if (f.outcome === "not_assessed" || f.outcome === "error") {
      const label = String((f.not_assessed && f.not_assessed.label) || "");
      if (/lite_check/.test(String(f.not_assessed_reason || "")) || /lite export/i.test(label)) return `– ${what}: not in a lite export. Export again without --lite.`;
      return /deep/i.test(label) || /deep_check/.test(String(f.not_assessed_reason || ""))
        ? `– ${what}: a deep check, and this export ran without them. Export again with the deep checks on.`
        : `– ${what}: ${label || "did not run in this export"}.`;
    }
    return `No ${what.toLowerCase()} for this table in the last ${days} days${f.truncated ? " (the check kept only its busiest tables)" : ""}.`;
  };
  const facts: Fact[] = [
    created ? { k: "Created", v: day(created) } : null,
    act && act.row_count != null ? { k: "Rows", v: fmtInt(num(act.row_count)) } : null,
    act && act.retention_time != null ? { k: "Time Travel", v: plural(num(act.retention_time), "day") } : null,
    act ? { k: "DDL", v: fmtInt(num(act.ddl_queries)), sub: act.last_ddl_at ? `last ${day(act.last_ddl_at)}${act.last_ddl_user_name ? ` by ${act.last_ddl_user_name}` : ""}` : undefined } : null,
    act ? { k: "Active days", v: `${fmtInt(num(act.active_days))} of ${fmtInt(days)}`, share: days ? num(act.active_days) / days : 0 } : null,
    la && la.dependents != null ? { k: "Dependents", v: fmtInt(num(la.dependents)) } : null,
    act && act.clustering_key ? { k: "Clustered by", v: String(act.clustering_key), mono: true } : null,
    act && act.is_transient ? { k: "Kind", v: "transient" } : null,
  ].filter(Boolean) as Fact[];

  const daily = rowsOf("sf_use_table_daily").slice().sort((a, b) => String(a.usage_date).localeCompare(String(b.usage_date)));
  const cols = rowsOf("sf_use_table_columns");
  const related = rowsOf("sf_use_related_tables").filter((r) => String(r.table_fqn).toUpperCase() === t.id.toUpperCase());
  // One row per shape: the check splits a shape on a table by user and warehouse, so add those back up.
  const qshapes = Array.from(rowsOf("sf_use_top_query_shapes").filter((r) => r.row_level === "table" || r.table_fqn)
    .reduce((m, r) => {
      const k = String(r.shape_hash), x = m.get(k), runs = num(r.runs);
      if (!x) m.set(k, { ...r, runs, _t: num(r.avg_elapsed_s) * runs, _s: num(r.scan_pct) * runs, gb_spilled: num(r.gb_spilled) });
      else { x.runs += runs; x._t += num(r.avg_elapsed_s) * runs; x._s += num(r.scan_pct) * runs; x.gb_spilled += num(r.gb_spilled); }
      return m;
    }, new Map<string, Row>()).values() as IterableIterator<Row>)
    .map((x: Row): Row => ({ ...x, avg_elapsed_s: x.runs ? x._t / x.runs : 0, scan_pct: x.runs ? x._s / x.runs : x.scan_pct }));
  const byUser = new Map<string, { reads: number; writes: number; roles: Set<string>; last: string }>();
  readers.forEach((r) => {
    const u = String(r.user_name);
    const x = byUser.get(u) || { reads: 0, writes: 0, roles: new Set<string>(), last: "" };
    x.reads += num(r.read_queries); x.writes += num(r.write_queries) + num(r.ddl_queries);
    if (r.role_name) x.roles.add(String(r.role_name));
    if (String(r.last_at || "") > x.last) x.last = String(r.last_at || "");
    byUser.set(u, x);
  });
  const types = new Map<string, number>();
  rowsOf("sf_use_top_query_shapes").filter((r) => r.row_level === "table" || r.table_fqn).forEach((r) => {
    const k = String(r.query_type || "OTHER").toUpperCase().replace(/_/g, " ");
    types.set(k, (types.get(k) || 0) + num(r.runs));
  });
  const byType: BarRow[] = [...types.entries()].map(([k, v]) => ({ key: k, label: k, value: v, text: `${fmtInt(v)} runs` })).sort((a, b) => b.value - a.value);
  const task = has("sf_task_failures") || /task/.test(kindWord);
  const body = (
    <>
      {facts.length > 0 && <FactGrid facts={facts} />}
      {isProc && <ProcBlocks name={t.id} days={days} tables={findingsById.sf_use_table_procedures ? new Set(asProc.map((r) => r.table_fqn)).size : null} />}
      {isApp && <AppBlocks name={t.id} days={days} open={open} />}
      {!isProc && !isApp && <SummaryTileRow compact>
        <SummaryTile label="Reads" value={act || oa ? fmtInt(reads) : la && (!readInWindow || oaRan) ? "0" : "–"}
          base={act ? <TileList items={[plural(num(act.readers), "reader"), `last ${day(act.last_read_at)}`]} />
            : oa ? `${plural(num(oa.users), "user")} · queries that named it, last ${days} days`
            : la ? (Number.isFinite(lastRead) ? `last read ${day(la.last_read_at)}${readInWindow && !oaRan ? " · count not in this export" : ""}` : "no read in the last year of history")
            : "not in this export"} />
        {isTable || runs ? (
          <SummaryTile label={isTable ? "Writes" : "Runs"} value={fmtInt(isTable ? writes : num(oa && oa.executions) || writes)}
            base={act ? <TileList items={[plural(num(act.writers), "writer"), `last ${day(act.last_write_at)}`, num(act.dml_rows) ? `${fmtInt(num(act.dml_rows))} rows changed` : null]} /> : la ? `last run ${day(la.last_run_at)}` : "–"} />
        ) : (
          <SummaryTile label="Built on it" value={la && la.dependents != null ? fmtInt(num(la.dependents)) : "–"} base="live views and tables that depend on it" />
        )}
        <SummaryTile label="Storage" value={gb ? `${gb >= 1024 ? (gb / 1024).toFixed(1) : gb.toFixed(gb < 1 ? 2 : 1)}` : "–"} unit={gb >= 1024 ? " TB" : " GB"}
          base={<><div>{stor != null ? `${money(stor)} a month` : "not priced"}</div>{split && <StorageSplit parts={split} usd={stor} />}</>} kind="Storage / month" />
        <SummaryTile label="Writing it" value={writeUsd != null ? money(writeUsd) : "–"}
          base={readUsd != null ? `${money(readUsd)} reading it · attributed compute, last ${days} days` : uw ? `${uw.written_by_task ? "a task" : String(uw.main_writer || "–")} writes it` : "attributed compute is not in this export"}
          kind="Spend" />
      </SummaryTileRow>}
      <div className="pf-blocks">
        {(daily.length > 0 || isTable) && (
          <Block title="Reads and writes per day" sub={`Queries a day; one that reads and writes counts in both · ${fmtInt(daily.reduce((s, r) => s + num(r.dml_rows), 0))} rows changed in the window`} ids={["sf_use_table_daily"]} days={days} span>
            {daily.length ? <RwCols rows={daily} />
              : <div className="muted">{why("sf_use_table_daily", "Daily reads and writes")}</div>}
          </Block>
        )}
        {isTable && (
          <Block title="Who uses it" sub={`${plural(num(act && act.readers), "reader")} · ${plural(num(act && act.writers), "writer")} · top 3 by queries; all of them on Activity › Tables`} ids={["sf_use_table_readers"]} days={days}>
            {byUser.size ? (
              <Bars aria="Top users by queries" n={3} rows={Array.from(byUser.entries()).map(([u, x]) => ({ key: u, label: u, value: x.reads + x.writes,
                text: `${fmtInt(x.reads)} reads${x.writes ? ` · ${fmtInt(x.writes)} writes` : ""}`, sub: `${Array.from(x.roles).slice(0, 2).join(", ") || "–"} · last ${day(x.last)}` })).sort((a, b) => b.value - a.value).slice(0, 3)} />
            ) : <div className="muted">{why("sf_use_table_readers", "Users")}</div>}
          </Block>
        )}
        {isTable && byType.length > 0 && (
          <Block title="By statement type" sub="Runs of the shapes on it, by type: reads (SELECT) against writes and DDL" ids={["sf_use_top_query_shapes"]} days={days}>
            <Bars aria="Statement types" rows={byType} />
          </Block>
        )}
        {(cols.length > 0 || isTable) && (
          <Block title="How it is queried" sub="Columns in WHERE and JOIN, by queries · how well each prunes" ids={["sf_use_table_columns"]} days={days}>
            {!cols.length ? <div className="muted">{why("sf_use_table_columns", "WHERE and JOIN columns")}</div> : <Bars aria="Columns by queries" rows={cols.map((r) => ({ key: `${r.column_name}|${r.access_type}`, label: <span className="mono">{String(r.column_name)}</span>, value: num(r.queries),
              text: `${fmtInt(num(r.queries))} queries`, sub: `${String(r.access_type || "").toLowerCase().replace(/_/g, " ")}${r.prune_pct != null ? ` · prunes ${Math.round(num(r.prune_pct))}%` : ""}` })).sort((a, b) => b.value - a.value)} />}
          </Block>
        )}
        {(related.length > 0 || isTable) && (
          <Block title="Read together with" sub="Other tables the same queries read: joins, unions, subqueries (deep)" ids={["sf_use_related_tables"]} days={days}>
            {!related.length ? <div className="muted">{why("sf_use_related_tables", "Tables read with it")}</div> : <Bars aria="Related tables" rows={related.map((r) => ({ key: String(r.related_fqn), label: String(r.related_fqn), value: num(r.shared_queries),
              text: `${fmtInt(num(r.shared_queries))} queries`, sub: `${r.share_of_reads != null ? `${Math.round(num(r.share_of_reads) * 100)}% of its reads · ` : ""}${plural(num(r.users), "user")} · last ${day(r.last_at)}`,
              onClick: () => open("table", String(r.related_fqn)) })).sort((a, b) => b.value - a.value)} />}
          </Block>
        )}
        {qshapes.length > 0 && (
          <Block title="Top statement shapes on it" sub="By runs · named from the tag, task or table; SQL text is never stored" ids={["sf_use_top_query_shapes"]} days={days} span>
            <Grid head={["Shape", "Runs", "Avg time", "Scanned", "Spilled"]} cols="minmax(220px, 2.4fr) repeat(4, minmax(70px, .6fr))"
              rows={qshapes.sort((a, b) => num(b.runs) - num(a.runs)).slice(0, 12).map((r) => ({
                key: String(r.shape_hash), cells: [
                  <ShapeLabel hash={String(r.shape_hash)} names={shapes} row={r} days={days} onOpen={() => open("shape", String(r.shape_hash))} />,
                  fmtInt(num(r.runs)), `${num(r.avg_elapsed_s).toFixed(1)} s`, r.scan_pct != null ? `${Math.round(num(r.scan_pct))}%` : "–", `${num(r.gb_spilled).toFixed(1)} GB`],
              }))} />
          </Block>
        )}
        {onTable.length > 0 && (
          <Block title="Procedures that touch it" sub="Statements run inside a stored procedure, by the CALL they belong to (deep)" ids={["sf_use_table_procedures"]} days={days}>
            <Bars aria="Procedures" rows={onTable.map((r) => ({ key: `${r.procedure_name}|${r.root_procedure_name}`, label: String(r.procedure_name), value: num(r.reads) + num(r.writes) + num(r.ddl_statements),
              text: [num(r.writes) ? `${fmtInt(num(r.writes))} writes` : null, num(r.reads) ? `${fmtInt(num(r.reads))} reads` : null, num(r.ddl_statements) ? `${fmtInt(num(r.ddl_statements))} DDL` : null].filter(Boolean).join(" · "),
              sub: `${r.statement_types ? `${stmtWords(r.statement_types)} · ` : ""}${plural(num(r.calls), "call")} · last ${day(r.last_at)}${r.root_procedure_name && r.root_procedure_name !== r.procedure_name ? ` · called from ${r.root_procedure_name}` : ""}`,
              onClick: String(r.procedure_name).startsWith("(") ? null : () => open("object", String(r.procedure_name)) }))} />
          </Block>
        )}
        {asProc.length > 0 && (
          <Block title="Tables it touches" sub="As a stored procedure: what its statements read, write or truncate (deep)" ids={["sf_use_table_procedures"]} days={days}>
            <Bars aria="Tables" rows={asProc.map((r) => ({ key: String(r.table_fqn), label: String(r.table_fqn), value: num(r.reads) + num(r.writes) + num(r.ddl_statements),
              text: [num(r.writes) ? `${fmtInt(num(r.writes))} writes` : null, num(r.reads) ? `${fmtInt(num(r.reads))} reads` : null, num(r.ddl_statements) ? `${fmtInt(num(r.ddl_statements))} DDL` : null].filter(Boolean).join(" · "),
              sub: `${r.statement_types ? `${stmtWords(r.statement_types)} · ` : ""}${plural(num(r.calls), "call")} · last ${day(r.last_at)}`, onClick: () => open("table", String(r.table_fqn)) }))} />
          </Block>
        )}
        {lineageBlock(t, rowsOf, open, days, isTable ? why("sf_lin_declared_links", "Lineage") : null)}
        <AccessBlock fqn={t.id} />
        {task && (
          <Block title="Task runs" sub="Every run, its state, duration and errors">
            <button type="button" className="pf-link" onClick={() => TaskFocus.open(null, t.id)}>Open the task's runs →</button>
          </Block>
        )}
      </div>
    </>
  );
  return { lede, body };
}

function shapeParts(t: Target, B: Record<string, CheckRows>, rowsOf: RowsOf, days: number, shapes: Map<string, ShapeInfo> | null, open: Open) {
  const info = (shapes && shapes.get(t.id)) || (rowsOf("sf_query_shape_names")[0] as ShapeInfo | undefined) || null;
  const top = rowsOf("query_top_by_cost")[0];
  const n = shapeName(t.id, info, top || null, days);
  const daily = new Map<string, number>();
  rowsOf("sf_query_shape_daily").forEach((r) => { const d = String(r.usage_date).slice(0, 10); daily.set(d, (daily.get(d) || 0) + num(r.est_usd_list_disc ?? r.est_usd_list)); });
  const usd = info && info.est_usd_list != null ? num((info as Row).est_usd_list_disc ?? info.est_usd_list) : top ? num(top.est_cost_usd_list_disc ?? top.est_cost_usd_list) : null;
  const runs = num((info && info.runs) ?? (top && top.runs));
  const share = top && top.share_of_warehouse_cost != null ? num(top.share_of_warehouse_cost) : null;
  const flagged = Object.values(B).filter((c) => !!(c.status_counts && (c.status_counts.CRITICAL || c.status_counts.WARN)));
  const lede = (
    <>
      {`${n.name} ran ${plural(runs, "time")} in the last ${days} days`}
      {usd != null ? ` for ${money(usd)} of attributed compute${runs ? `, ${money(usd / runs)} a run` : ""}` : ""}
      {share != null ? `, ${Math.round(share * 100)}% of its warehouse` : ""}.
      {flagged.length ? ` ${plural(flagged.length, "check")} flag it.` : " No check flags it."}
    </>
  );
  const pts = Array.from(daily.entries()).sort().map(([d, v]) => ({ day: d, v }));
  const body = (
    <>
      <div className="pf-basis">{n.sub}</div>
      <SummaryTileRow compact>
        <SummaryTile label="Spend" value={usd != null ? money(usd) : "–"} base={runs ? `${plural(runs, "run")}${usd != null ? ` · ${money(usd / runs)} each` : ""}` : "no runs recorded"} kind="Spend" />
        <SummaryTile label="Per run" value={top && top.avg_exec_ms != null ? `${(num(top.avg_exec_ms) / 1000).toFixed(1)}` : "–"} unit=" s"
          base={top ? `${(num(top.read_bytes) / Math.max(1, runs) / 1024 ** 3).toFixed(2)} GB read · ${Math.round(num(top.from_result_cache_share) * 100)}% from cache` : "not in the costliest shapes"} />
        <SummaryTile label="Checks that flag it" value={fmtInt(flagged.length)} base={flagged.length ? getCheckLabel(flagged[0].query_id, flagged[0].title).title : "none"} />
        <SummaryTile label="Share of its warehouse" value={share != null ? `${Math.round(share * 100)}%` : "–"} base={(info && info.warehouse_name) || (top && top.warehouse_id) || "–"} />
      </SummaryTileRow>
      <div className="pf-blocks">
        <Block title="Spend per day" sub={pts.length ? "Attributed compute at list price, one bar a day" : "No daily series: the costliest 500 shapes have one in a deep export"} ids={["sf_query_shape_daily"]} days={days} span>
          {pts.length ? <Cols points={pts} unit="$" fmt={(v) => money(v)} /> : <div className="muted">–</div>}
        </Block>
        <Block title="What it is" sub="How the name was found, and where it runs" ids={["sf_query_shape_names", "sf_query_shape_objects"]} days={days}>
          <div className="pf-facts">
            <div>{`Type ${(info && info.query_type) || (top && top.statement_type) || "–"} · warehouse ${(info && info.warehouse_name) || "–"} · mostly by ${(info && info.user_name) || (top && top.top_user) || "–"}`}</div>
            {info && info.main_query_tag && <div>Query tag <span className="mono">{String(info.main_query_tag)}</span> · <button type="button" className="pf-link" onClick={() => open("tag", String(info.main_query_tag))}>every shape with this tag →</button></div>}
            {info && info.task_full_name && <div>Run by task <button type="button" className="pf-link mono" onClick={() => open("object", String(info.task_full_name))}>{String(info.task_full_name)}</button></div>}
            {info && info.main_written_object && <div>Writes <button type="button" className="pf-link mono" onClick={() => open("table", String(info.main_written_object))}>{String(info.main_written_object)}</button></div>}
            {info && info.main_read_object && <div>Reads <button type="button" className="pf-link mono" onClick={() => open("table", String(info.main_read_object))}>{String(info.main_read_object)}</button></div>}
            <div className="muted">{`First seen ${day(info && info.first_seen)} · last seen ${day(info && info.last_seen)} · hash ${t.id}`}</div>
          </div>
        </Block>
      </div>
    </>
  );
  return { lede, body };
}

function tagParts(t: Target, rowsOf: RowsOf, days: number, tagShapes: ShapeInfo[] | null, shapes: Map<string, ShapeInfo> | null, open: Open) {
  const list = tagShapes || [];
  const usd = list.reduce((s, x) => s + num((x as Row).est_usd_list_disc ?? x.est_usd_list), 0);
  const runs = list.reduce((s, x) => s + num(x.runs), 0);
  const daily = new Map<string, number>();
  rowsOf("sf_query_shape_daily").forEach((r) => { const d = String(r.usage_date).slice(0, 10); daily.set(d, (daily.get(d) || 0) + num(r.est_usd_list_disc ?? r.est_usd_list)); });
  const whs = Array.from(new Set(list.map((x) => x.warehouse_name).filter(Boolean)));
  const lede = list.length
    ? `${tagName(t.id)} ran ${plural(list.length, "statement shape")}, ${plural(runs, "time")} in all, for ${money(usd)} of attributed compute in the last ${days} days${whs.length ? ` on ${whs.slice(0, 3).join(", ")}${whs.length > 3 ? " and more" : ""}` : ""}.`
    : `No query shape in this export carries the tag ${t.id} most of the time.`;
  const pts = Array.from(daily.entries()).sort().map(([d, v]) => ({ day: d, v }));
  const body = (
    <>
      <div className="pf-basis">{`Query tag ${t.id} · money is query-attributed compute at list price`}</div>
      <div className="pf-blocks">
        <Block title="Spend per day" sub="Its shapes together, attributed compute" ids={["sf_query_shape_daily"]} days={days} span>
          {pts.length ? <Cols points={pts} unit="$" fmt={(v) => money(v)} /> : <div className="muted">No daily series in this export.</div>}
        </Block>
        <Block title="Its statement shapes" sub="By spend · open one for its own profile" ids={["sf_query_shape_names"]} days={days} span>
          <Bars aria="Shapes" rows={list.map((x) => ({ key: x.hash, label: <ShapeLabel hash={x.hash} names={shapes} days={days} />, value: num((x as Row).est_usd_list_disc ?? x.est_usd_list),
            text: `${money(num((x as Row).est_usd_list_disc ?? x.est_usd_list))} · ${plural(num(x.runs), "run")}`, onClick: () => open("shape", x.hash) })).sort((a, b) => b.value - a.value)} />
        </Block>
      </div>
    </>
  );
  return { lede, body };
}
