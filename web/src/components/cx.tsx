// web/src/components/cx.tsx -- the one table and the one ranked-bars list the pages share. A table cell
// and a bar row take what the page already worked out; nothing here fetches.
import React from "react";
import { fmtInt } from "../format";
import { flatNote } from "./flat_bars";

const MARK: Record<string, [string, string]> = {
  critical: ["crit", "Critical"], error: ["crit", "Critical"], warn: ["warn", "Warning"], warning: ["warn", "Warning"], ok: ["ok", "OK"],
  not_assessed: ["na", "Not assessed"], reference: ["ref", "Reference"], ranked: ["ref", "Ranked"],
};
const markOf = (s: unknown): [string, string] | null => (s == null || s === "" ? null : MARK[String(s).toLowerCase()] || ["ref", String(s)]);

/** A status as its shape; the word is for hover and screen readers. */
export function StatusMark({ status }: { status?: unknown }) {
  const m = markOf(status);
  return m ? <span className={`k-st k-${m[0]} k-markonly`} title={m[1]}><span className="k-sr">{`${m[1]}: `}</span></span> : null;
}
function MarkLegend({ statuses }: { statuses: unknown[] }) {
  const seen = new Map<string, string>();
  statuses.forEach((s) => { const m = markOf(s); if (m) seen.set(m[0], m[1]); });
  return seen.size ? <span className="k-marklegend">{[...seen].map(([c, w]) => <span key={c} className={`k-st k-${c}`}>{w}</span>)}</span> : null;
}

// ─────────── Table
export interface CxCol { label: React.ReactNode; num?: boolean; width?: string; cls?: string }
export interface CxRow {
  key: string;
  cells?: React.ReactNode[];
  status?: unknown;
  title?: string;
  onOpen?: (() => void) | null;
  onClick?: (() => void) | null;
  /** Opened in place: `body` shows under the row while `open`. */
  open?: boolean;
  body?: React.ReactNode;
  /** The row the page has picked. */
  on?: boolean;
  /** A heading over the rows that follow, in place of cells. */
  group?: React.ReactNode;
}
export interface CxGroup { key: string; head: React.ReactNode; total?: React.ReactNode; rows: CxRow[] }

/** Columns line up over every row (one grid); numbers right; a status mark before the first cell; wide tables
 * scroll in their own box. `n` shows the first rows and counts the rest. */
/** The text of a cell, and the number in it: "$1,234", "12%", "−3.4 h"; null when it holds none. */
export function cellWords(x: React.ReactNode): string {
  if (x == null || typeof x === "boolean") return "";
  if (Array.isArray(x)) return x.map(cellWords).join("");
  if (React.isValidElement(x)) { const p = x.props as any; return p.children != null ? cellWords(p.children) : typeof p.name === "string" ? p.name : ""; }
  return String(x);
}
export function cellNumber(x: React.ReactNode): number | null {
  const m = /([+\-−]?)\s*\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(TB|GB|MB|K|M)?/.exec(cellWords(x));
  if (!m) return null;
  const v = Number(m[2].replace(/,/g, "")) * ({ TB: 1024, GB: 1, MB: 1 / 1024, K: 1e3, M: 1e6 } as Record<string, number>)[m[3] || "GB"];
  return Number.isFinite(v) ? v : null;
}
export function CxTable({ cols, rows = [], groups, n, aria, ariaLabel, noun = "rows", minWidth, foot, empty, chart }: {
  cols: CxCol[]; rows?: CxRow[]; groups?: CxGroup[]; n?: number; aria?: string; ariaLabel?: string; noun?: string; minWidth?: number;
  foot?: React.ReactNode; empty?: React.ReactNode;
  /** The label of the column drawn as bars over the table. */
  chart?: string;
}) {
  const [all, setAll] = React.useState(false);
  const data = rows.filter((r) => !r.group);
  if (!groups && !data.length && empty !== undefined) return <div className="k-cxempty">{empty || "Nothing to list."}</div>;
  let seen = 0;
  const shown = n && !all ? rows.filter((r) => (r.group ? true : (seen += 1) <= n)) : rows;
  const style = { gridTemplateColumns: cols.map((c, i) => c.width || (i === 0 ? "minmax(140px, 2fr)" : "minmax(min-content, 1fr)")).join(" "), minWidth } as React.CSSProperties;
  const cls = (i: number) => [cols[i] && cols[i].num ? "k-n" : "", (cols[i] && cols[i].cls) || ""].filter(Boolean).join(" ") || undefined;
  const row = (r: CxRow) => {
    if (r.group) return <div key={r.key} role="row" className="k-cxg"><span role="cell">{r.group}</span></div>;
    const open = r.onOpen || r.onClick;
    return (
      <React.Fragment key={r.key}>
        <div role="row" title={r.title} className={["k-cxr", open ? "k-go" : "", r.on || r.open ? "k-on" : ""].filter(Boolean).join(" ")}
          tabIndex={open ? 0 : undefined} aria-expanded={r.body !== undefined ? !!r.open : undefined} onClick={open || undefined}
          onKeyDown={open ? (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); open(); } } : undefined}>
          {(r.cells || []).map((c, i) => <span key={i} role="cell" className={cls(i)}>{i === 0 && r.status !== undefined && <StatusMark status={r.status} />}{c}</span>)}
        </div>
        {r.open && r.body ? <div className="k-cxb">{r.body}</div> : null}
      </React.Fragment>
    );
  };
  const more = !!n && data.length > n;
  // The shapes are named under the table, so a status is never a shape alone.
  const marks = (groups ? groups.flatMap((g) => g.rows) : data).map((r) => r.status).filter((x) => x !== undefined && x !== null && x !== "");
  const at = chart ? cols.findIndex((c) => c.label === chart) : -1;
  const drawn = at < 0 ? [] : data.map((r) => ({ r, v: cellNumber((r.cells || [])[at]) })).filter((x) => x.v).sort((a, b) => b.v! - a.v!).slice(0, 8);
  return (
    <div className="k-cxt">
      {drawn.length > 1 && <div className="k-cxpic"><b className="k-sm">{`The largest by ${String(chart).toLowerCase()}`}</b><CxBars ariaLabel={`The largest by ${chart}`} layout="grid" items={drawn.map(({ r, v }) => ({ key: r.key, label: cellWords((r.cells || [])[0]) || r.key, value: v!, valueText: cellWords((r.cells || [])[at]), onClick: r.onOpen || r.onClick }))} /></div>}
      <div className="k-cxs">
        <div role="table" aria-label={ariaLabel || aria} className="k-cxgrid" style={style}>
          <div role="row" className="k-cxh">{cols.map((c, i) => <span key={i} role="columnheader" className={cls(i)}>{c.label}</span>)}</div>
          {groups
            ? groups.map((g) => (
              <React.Fragment key={g.key}>
                <div role="row" className="k-cxg"><span role="cell">{g.head}</span>{g.total != null && <span role="cell">{g.total}</span>}</div>
                {g.rows.map(row)}
              </React.Fragment>
            ))
            : shown.map(row)}
        </div>
      </div>
      {(more || foot || marks.length > 0) && (
        <div className="k-cxf">
          {marks.length > 0 && <MarkLegend statuses={marks} />}
          {more && <span>{`${fmtInt(all ? data.length : n!)} of ${fmtInt(data.length)} ${noun} shown `}<button type="button" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${fmtInt(data.length - n!)} more`}</button></span>}
          {foot && <span>{foot}</span>}
        </div>
      )}
    </div>
  );
}

// ─────────── Ranked bars
/** One ranked row. `tone`: the series, a rise, a fall, the rest, or hatched (untagged, unknown). */
export interface CxBarItem {
  key: string;
  label?: React.ReactNode;
  name?: React.ReactNode;
  value: number;
  valueText?: React.ReactNode;
  /** Muted words after the figure. */
  share?: string | null;
  extra?: React.ReactNode;
  /** The figures after the bar when there are several: the first is the bold one. */
  cells?: React.ReactNode[];
  /** A line under the bar. */
  sub?: React.ReactNode;
  tone?: "c1" | "c2" | "c3" | "other" | "hatch";
  hatched?: boolean;
  color?: string;
  strong?: boolean;
  status?: any;
  title?: string;
  onClick?: (() => void) | null;
  onOpen?: (() => void) | null;
  /** Shown right under this row (an opened row's breakdown). */
  after?: React.ReactNode;
}
const TONE: Record<string, string> = { c1: "var(--c1)", c2: "var(--c2)", c3: "var(--c3)", other: "var(--c-other)" };

/** Bars start at zero and share one scale: the largest shown, or `max`. `grid` sets the label beside the bar,
 * `above` over it (long names). The tail past `n` is counted behind "Show more", never dropped. */
export function CxBars({ items, rows, layout, n = Infinity, max, onClick, noun = "rows", aria, ariaLabel, labelWidth, emptyText, dots = true, legend = true, foot }: {
  items?: CxBarItem[]; rows?: CxBarItem[]; layout?: "grid" | "above"; n?: number; max?: number;
  onClick?: ((it: any) => void) | null; noun?: string; aria?: string; ariaLabel?: string; labelWidth?: number;
  emptyText?: string; dots?: boolean; legend?: boolean; foot?: React.ReactNode;
}) {
  const [all, setAll] = React.useState(false);
  const list = items || rows || [];
  if (!list.length) return emptyText !== undefined ? <div className="k-cxempty">{emptyText}</div> : null;
  const openOf = (it: CxBarItem) => it.onClick || it.onOpen || (onClick ? () => onClick(it) : null);
  if (!rows) {
    const flat = flatNote(list.map((it) => ({ key: it.key, label: it.label ?? it.name, value: it.value, valueText: it.valueText, onClick: openOf(it) })));
    if (flat) return <>{flat}</>;
  }
  const shown = all ? list : list.slice(0, n);
  const scale = max && max > 0 ? max : Math.max(0, ...list.map((it) => Math.abs(it.value)));
  // A list whose bars all mean the same gets a colour per row, so a bar is found again by its colour.
  const plain = list.length > 1 && list.every((it) => !it.color && (!it.tone || it.tone === "c1" || it.tone === "hatch"));
  const how = layout || (list[0].label !== undefined ? "grid" : "above");
  return (
    <div className={`k-cxbars k-${how}`} role="list" aria-label={ariaLabel || aria} style={labelWidth ? ({ "--lw": `${labelWidth}px` } as React.CSSProperties) : undefined}>
      {shown.map((it, at) => {
        const open = openOf(it);
        const w = scale > 0 ? Math.max(it.value ? 1 : 0, Math.min(100, (100 * Math.abs(it.value)) / scale)) : 0;
        const hatch = it.hatched || it.tone === "hatch";
        const figs = it.cells || [it.valueText, it.share, it.extra].filter((x) => x != null && x !== "");
        const inner = (
          <>
            <span className={it.strong ? "k-cxl k-b" : "k-cxl"} title={typeof (it.label ?? it.name) === "string" ? String(it.label ?? it.name) : undefined}>
              {dots && it.status !== undefined && <StatusMark status={it.status} />}{it.label ?? it.name}
            </span>
            <span className="k-cxv">{figs.map((c, i) => (i === 0 ? <b key={i}>{c}</b> : <span key={i}>{" · "}{c}</span>))}</span>
            <span className="k-cxk" aria-hidden="true"><i className={hatch ? "k-hatch" : undefined} style={{ width: `${w}%`, background: hatch ? undefined : it.color || (plain ? `var(--p${(at % 8) + 1})` : TONE[it.tone || "c1"]) }} /></span>
            {it.sub != null && <span className="k-cxsub">{it.sub}</span>}
          </>
        );
        const line = open
          ? <button type="button" role="listitem" className="k-cxbar k-go" title={it.title} aria-expanded={it.after ? true : undefined} onClick={open}>{inner}</button>
          : <div role="listitem" className="k-cxbar" title={it.title}>{inner}</div>;
        return <React.Fragment key={it.key}>{line}{it.after}</React.Fragment>;
      })}
      {(list.length > n || foot || (legend && dots && list.some((it) => it.status !== undefined))) && (
        <div className="k-cxf">
          {legend && dots && <MarkLegend statuses={list.map((it) => it.status)} />}
          {list.length > n && <span>{`${fmtInt(shown.length)} of ${fmtInt(list.length)} ${noun} shown `}<button type="button" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${fmtInt(list.length - n)} more`}</button></span>}
          {foot && <span>{foot}</span>}
        </div>
      )}
    </div>
  );
}
