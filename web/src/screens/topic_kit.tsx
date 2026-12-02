// web/src/screens/topic_kit.tsx -- what the redesigned topics share beyond the cost screens: a table, bars and a
// section made from one check's rows, the fixes of a topic's checks, and the last tab. A cell prints what its column
// is (money after the discount, share, hours, size, date); a column the export does not have is left out.
import React from "react";
import { fmtBytes, fmtDayShort, fmtInt, fmtMoney, fmtSchedule, plainText } from "../format";
import { columnMeta } from "../components/columns";
import { nameOfCell } from "../components/check_picture";
import { actionsOf, checksOfTopic, withTitles, worstText } from "../components/finding_page";
import { useMultiFindingData } from "../components/hooks";
import { columnEnumLabel, getCheckLabel } from "../components/labels";
import { useNames } from "../components/names";
import { ActionList, Btn, LoadingRows, ObjectLink, kindOfMoney } from "../components/kit";
import type { Action } from "../components/kit";
import { CxBars, CxTable } from "../components/cx";
import type { CxBarItem } from "../components/cx";
import { DrawerBus } from "../components/drawer";
import { windowShortLabel } from "../components/overview_tile";
import { fixesOf, openProfile } from "../components/profile";
import { useShapeNames, shapeNameOf } from "../components/shapes";
import { TOPICS } from "../components/frame_nav";
import { ACTION_TEMPLATES } from "../tabs/tab_actions";
import { Band, BasisFoot, ChecksPart, CutNote, Gone } from "./cost_kit";
import { datesOf, useSrc } from "./totals";
import type { Src } from "./totals";
import type { Headline, Part } from "./headline";
import { num } from "./today_data";
import { GROUP_SIZE_COLS, MOST, SIZE_COLS, SIZE_PARTS, groupKey, partGb, sizeKey, useGroupSizes, useTableSizes } from "./table_size";
import type { ScreenPart, ScreenProps } from "./registry";
import type { Finding, Row } from "../types";
import { SubSummary } from "./sub_summary";
import "./topic.css";
import { csvAllowed } from "../components/csv";

// ─────────── Reading a row
/** A money column after the discount. */
export const usd = (r: Row, k: string): number | null => num(r[`${k}_disc`] ?? r[k]);
/** A sum over the rows that have the value; null when none has one, never $0. */
export function sumOf(rows: Row[] | null, f: (r: Row) => number | null): number | null {
  if (!rows) return null;
  const v = rows.map(f).filter((x): x is number => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) : null;
}
/** A total of a whole check: null when the export cut the list. */
export const totalOf = (s: Src, f: (r: Row) => number | null, keep: (r: Row) => boolean = () => true): number | null => (s.rows && !s.cut ? sumOf(s.rows.filter(keep), f) : null);
export const byValue = (f: (r: Row) => number | null) => (a: Row, b: Row) => (f(b) ?? -Infinity) - (f(a) ?? -Infinity);
export const desc = (k: string) => byValue((r) => (/usd/.test(k) ? usd(r, k) : num(r[k])));
export const pctOf = (part: number | null, whole: number | null): number | null => (part != null && whole ? (100 * part) / whole : null);
export const changePct = (now: number | null, before: number | null): number | null => (now != null && before ? (100 * (now - before)) / before : null);
export const shortName = (v: unknown) => String(v ?? "").split(".").pop() || String(v ?? "");
/** Hours as people read them. */
export const hrs = (h: number) => (h === 0 ? "0" : Math.abs(h) >= 1 ? `${h < 100 ? h.toFixed(1) : fmtInt(Math.round(h))} h` : `${h * 60 >= 1 ? Math.round(h * 60) : h > 0 ? "<1" : 0} min`);
export const secs = (s: number) => (s >= 3600 ? hrs(s / 3600) : s >= 60 ? `${Math.round(s / 60)} min` : `${s < 10 ? +s.toFixed(1) : Math.round(s)} s`);
export const gb = (v: number) => (v === 0 ? "0" : v >= 1000 ? `${(v / 1024).toFixed(1)} TB` : v > 0 && v < 1 ? "<1 GB" : `${fmtInt(Math.round(v))} GB`);
export const cash = (v: number) => (Math.abs(v) < 0.005 ? "$0" : fmtMoney(v, Math.abs(v) < 10 ? 2 : 0));
export const pct = (v: number) => (v > 0 && v < 1 ? "<1%" : `${Math.round(v)}%`);
export const n1 = (n: number, one: string, many = `${one}s`) => `${fmtInt(n)} ${n === 1 ? one : many}`;

// ─────────── Headline
export const B = (t: string): Part => ({ t, b: true });
/** "; up 25% on the period before" from now and before, its own bullet in the band; nothing when there is nothing before. */
export function changeParts(now: number | null, before: number | null): Part[] {
  const c = changePct(now, before);
  if (c == null) return [];
  if (Math.abs(c) < 5) return [{ t: "; about the same as the period before" }];
  // Past double, the amount before reads better than a multiple of a small base.
  if (c >= 100) return [{ t: "; " }, { t: `up from ${cash(before!)}`, b: true, tone: "up" }, { t: " the period before" }];
  return [{ t: "; " }, { t: `${c > 0 ? "up" : "down"} ${pct(Math.abs(c))}`, b: true, tone: c > 0 ? "up" : "down" }, { t: " on the period before" }];
}
export const say = (...parts: (Part | Part[] | string)[]): Headline => ({ variant: "problem", subject: "money", parts: parts.flatMap((x) => (typeof x === "string" ? [{ t: x }] : x)) });

// ─────────── Cells
export type CellKind = "usd" | "pct" | "hours" | "secs" | "ms" | "min" | "gb" | "bytes" | "int" | "day" | "text" | "yes" | "x";
export type LinkKind = "table" | "object" | "warehouse" | "user" | "task" | "query" | "role" | "tag" | "database";
export interface Col {
  k: string; label?: string; kind?: CellKind; link?: LinkKind;
  /** What the column means: the hover of its head, and a line under "What this shows". */
  help?: string;
  /** The column that has the full name or the id behind the printed one. */
  id?: string;
  render?: (r: Row) => React.ReactNode;
  /** What the column sorts and is found by when `render` is given. */
  value?: (r: Row) => number | string | null;
  width?: string;
  /** A figure, when `render` hides it. */
  num?: boolean;
}
/** What a column holds, from its name; null: the value decides. */
export function kindOfCol(k: string): CellKind | null {
  if (/usd/.test(k)) return "usd";
  if (/(_pct$|_pct_|^pct_|percent)/.test(k)) return "pct";
  if (/(_time|_at|_on|_date|_seen|^day|^created|_altered|_day|^last_run|^last_call|^last_used|^last_read|^last_load)$/.test(k) && !/(per_day|active_day|^days_)/.test(k)) return "day";
  if (/(^|_)hours(_|$)|total_elapsed_h$/.test(k)) return "hours";
  if (/_ms(_|$)/.test(k)) return "ms";
  if (/(_s|_secs|_seconds)$|_s_sum$/.test(k)) return "secs";
  if (/_min$|_minutes$|minutes_/.test(k)) return "min";
  if (/(^|_)gb(_|$)/.test(k)) return "gb";
  if (/(^|_)tb$/.test(k)) return null;
  if (/bytes/.test(k)) return "bytes";
  if (/^(is_|has_|flag_|needs_)|_enabled$|_deleted$/.test(k) && !/^rows_/.test(k)) return "yes";
  return null;
}
const kindFor = (c: Col, v: unknown): CellKind => c.kind || kindOfCol(c.k) || (typeof v === "boolean" ? "yes" : typeof v === "number" ? "int" : "text");
const numericCol = (c: Col, rows: Row[]): boolean => {
  if (c.link) return false;
  const r = rows.find((x) => x[c.k] != null && x[c.k] !== "");
  if (c.render && c.value) { const v = rows.length ? c.value(rows[0]) : null; return typeof v === "number"; }
  return !!r && !c.render && !["text", "yes", "day"].includes(kindFor(c, r[c.k]));
};
export function cellText(r: Row, c: Col): string {
  const raw = kindOfCol(c.k) === "usd" || c.kind === "usd" ? usd(r, c.k) : r[c.k];
  if (raw == null || raw === "") return "–";
  const kind = kindFor(c, raw), v = num(raw);
  if (kind === "yes") return raw === true || raw === "true" || raw === 1 ? "yes" : "no";
  if (kind === "day") { const d = String(raw); return /^\d{4}-\d{2}-\d{2}/.test(d) ? fmtDayShort(d.slice(0, 10)) : d; }
  if (v != null && v < 0 && /days_to_|days_left|days_until/.test(c.k)) return `${fmtInt(Math.round(-v))} days ago`;
  if (kind === "text" || v == null) return wordOf(c.k, raw);
  switch (kind) {
    case "usd": return cash(v);
    case "pct": return pct(v);
    case "hours": return hrs(v);
    case "secs": return secs(v);
    case "ms": return secs(v / 1000);
    case "min": return hrs(v / 60);
    case "gb": return gb(v);
    case "bytes": return fmtBytes(v);
    case "x": return `${v.toFixed(1)}x`;
    default: return Number.isInteger(v) ? fmtInt(v) : Math.abs(v) < 100 ? String(Number(v.toFixed(2))) : fmtInt(Math.round(v));
  }
}
/** "4061.3 GB still billed" as "4.0 TB still billed", the unit the column beside it has. */
export const inTb = (s: string) => s.replace(/(?<![\w.])(\d[\d,]*(?:\.\d+)?) GB\b/g, (m, n) => { const v = Number(String(n).replace(/,/g, "")); return v >= 1024 ? `${(v / 1024).toFixed(1)} TB` : m; });
export const readable = plainText;
/** Columns that hold a code, never a name. */
const CODE_COL = /(^|_)(type|subtype|domain|kind|reason|state|topic|event|action|scenario)$|insight|overlap/;
/** A code in words; a name stays as it is. */
function wordOf(col: string, raw: unknown): string {
  const s = nameOfCell(col, "id", raw), word = columnEnumLabel(col, raw);
  if (word) return word;
  if (/schedule$|^attr_value$/.test(col)) return fmtSchedule(s);
  if (CODE_COL.test(col) && /^[A-Z]+(_[A-Z0-9]+)+$/.test(s)) return s.replace(/^QUERY_INSIGHT_/, "").replace(/_/g, " ").toLowerCase();
  return /^[a-z]+(_[a-z0-9]+)+$/.test(s) ? s.replace(/_/g, " ") : inTb(readable(s));
}
const short = (c: Col) => c.link === "table" || c.link === "object" || c.link === "task";
/** A name as its link; a name with no page is plain text. */
export function NameLink({ r, c, p }: { r: Row; c: Col; p: ScreenProps }) {
  const v = r[c.k];
  if (c.link === "query") {
    const h = String(r[c.id || c.k] || "");
    return h ? <button type="button" className="k-ob" title={h} onClick={(e) => { e.stopPropagation(); openProfile(p.goTo, "shape", h); }}>{shapeNameOf(h, r, p.filters.window).name}</button> : <span>–</span>;
  }
  if (v == null || v === "") return <span>–</span>;
  const name = nameOfCell(c.k, "id", v), id = c.link === "warehouse" ? name : String(r[c.id || c.k] ?? v);
  return <ObjectLink kind={c.link!} name={short(c) ? shortName(name) : localPart(name)} id={id.startsWith("(") ? null : id} goTo={p.goTo} />;
}
/** The parts of a list of names ("A, B, C"); null for plain text. A comma inside quotes is part of the name. */
export function namesIn(col: string, v: unknown): string[] | null {
  if (typeof v !== "string" || !v.includes(", ") || /reason|to_know|finding|why|path/.test(col)) return null;
  const parts = plainText(v).split(/, (?=(?:[^"]*"[^"]*")*[^"]*$)/).map((x) => x.trim()).filter(Boolean);
  return parts.length > 1 && (/sample|example|_list$|objects|names|tables|roles|users|columns|rights|through|grantees/.test(col) || parts.every((x) => /^["\w$#.-]+$/.test(x))) ? parts : null;
}
const FEW = 3;
function NameList({ list }: { list: string[] }) {
  const [all, setAll] = React.useState(false);
  return (
    <span className="k-nl">
      {(all ? list : list.slice(0, FEW)).map((x, i) => <span key={i} title={x}>{x}</span>)}
      {list.length > FEW && <button type="button" className="k-textlink k-xs" aria-expanded={all} onClick={(e) => { e.stopPropagation(); setAll(!all); }}>{all ? "Show fewer" : `${fmtInt(list.length - FEW)} more`}</button>}
    </span>
  );
}
const MAIL = /^([^@\s]+)@[^@\s]+\.[^@\s]+$/;
const localPart = (v: string) => { const m = MAIL.exec(v); return m ? m[1] : v; };
const textCell = (r: Row, c: Col): React.ReactNode => {
  const mail = typeof r[c.k] === "string" && MAIL.exec(r[c.k]);
  if (mail) return <span title={r[c.k]}>{mail[1]}</span>; const l = namesIn(c.k, r[c.k]); return l ? <NameList list={l} /> : cellText(r, c); };
const cell = (r: Row, c: Col, p: ScreenProps, twice?: Set<string>): React.ReactNode => (c.render ? c.render(r) : c.link ? <><NameLink r={r} c={c} p={p} />{twice && short(c) && twice.has(shortName(r[c.k])) && String(r[c.k]).includes(".") && <><br /><span className="k-xs k-mut">{String(r[c.k]).split(".").slice(0, -1).join(".")}</span></>}</> : textCell(r, c));
const sortValue = (r: Row, c: Col): number | string | null => {
  if (c.value) return c.value(r);
  if (c.link === "query") return shapeNameOf(String(r[c.id || c.k] || ""), r).name;
  const v = kindOfCol(c.k) === "usd" ? usd(r, c.k) : r[c.k];
  return v == null || v === "" ? null : num(v) ?? String(v);
};
/** An empty result: "No data for this in 16–22 Sep." */
export function noData(p: Pick<ScreenProps, "meta" | "filters">): string {
  const r = windowShortLabel(p.meta && p.meta.as_of_date, p.filters.window, p.meta && p.meta.snapshot_days);
  return `No data for this in ${r ? r.replace(/, \d+ days of data$/, "") : `the last ${datesOf(p.meta, p.filters.window).days} days`}.`;
}
export const labelOf = (c: Col): string => c.label ?? columnMeta(c.k, null).label.replace(/^Est\. /, "").replace(/ List$/, "");

// ─────────── Rows of one check as a table: sort by a click, find, CSV; the first rows, then the rest.
function toCsv(cols: Col[], rows: Row[]) {
  const q = (v: unknown) => { const s = String(v ?? ""); return `"${(/^[=+\-@\t]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s).replace(/"/g, '""')}"`; };
  return [cols.map((c) => q(labelOf(c))).join(","), ...rows.map((r) => cols.map((c) => q(sortValue(r, c))).join(","))].join("\r\n");
}
const firstOf = (t: unknown) => { const m = /^(.*?[.!?])(\s|$)/.exec(String(t || "").trim()); return (m ? m[1] : String(t || "")).trim(); };
/** "What this shows": at most three points with a colour, from the check's own words; the rest is on the check's page. */
function About({ s, cols, say: own }: { s: Src; cols: Col[]; say?: string }) {
  const h: Row = (s.data && s.data.header) || {};
  const plain = (t: unknown) => withTitles(String(t).replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g, (k) => { const c = cols.find((x) => x.k === k); return c ? `“${labelOf(c)}”` : k; }), (s.data && s.data.columns) || undefined);
  const todo = fixesOf(Array.isArray(h.actions) ? h.actions : h.actions ? [h.actions] : [])[0];
  const points = ([["var(--accent)", own ? firstOf(own) : firstOf(h.read_this)], ["var(--warn-mark)", h.investigate_if && !/^n\/a/i.test(String(h.investigate_if)) ? `Flagged: ${firstOf(h.investigate_if)}` : ""], ["var(--ok)", todo ? `Do: ${firstOf(todo.text)}` : ""]] as [string, string][]).filter(([, t]) => t);
  if (!points.length) return null;
  return <details className="k-about"><summary>What this shows</summary><ul>{points.map(([c, t]) => <li key={t}><i style={{ background: c }} />{plain(t)}</li>)}</ul></details>;
}
export function Rows({ p, s, cols, rows, sort, n = 12, noun = "rows", empty, minWidth, keyCol, onOpen, foot, about }: {
  p: ScreenProps; s: Src; cols: (string | Col)[];
  /** The rows to list when it is not every row of the check. */
  rows?: Row[]; sort?: string; n?: number; noun?: string; empty?: string; minWidth?: number;
  /** The column the row's own check page is narrowed to. */
  keyCol?: string; onOpen?: (r: Row) => void; foot?: React.ReactNode;
  /** What the table shows in plain words, when the check's own text is too technical. */
  about?: string;
}) {
  useNames();
  useShapeNames(p.filters.window, p.filters.accountIds);
  // Wherever a table's size is listed, its four parts are too.
  const given = cols.map((c): Col => (typeof c === "string" ? { k: c } : c)), all = rows || s.rows || [];
  const tc = given.find((c) => c.link === "table" || c.link === "object"), hasSize = !!tc && given.some((c) => SIZE_COLS.includes(c.k));
  const fqn = (r: Row) => String((tc && r[tc.id || tc.k]) ?? "");
  const named = hasSize && all.some((r) => fqn(r).split(".").length >= 3);
  // A list of schemas or databases: one row each, so a list of months or of something inside them is not one.
  const grouped = !named && !tc && given.some((c) => GROUP_SIZE_COLS.includes(c.k)) && all.length > 0 && all.every((r) => r.database_name || r.schema_fqn) && !all.some((r) => r.month_start && r.row_kind !== "schema") && new Set(all.map(groupKey)).size === all.length;
  const groupSizes = useGroupSizes(grouped, p.filters, p.findingsById);
  const missing = named || grouped ? SIZE_PARTS.filter((x) => !given.some((c) => x.gb.includes(c.k) || x.bytes.includes(c.k))) : [];
  const first = named && missing.some((x) => all.some((r) => partGb(r, x) == null)) ? (sort ? [...all].sort((a, b) => (num(b[sort]) ?? 0) - (num(a[sort]) ?? 0)) : all) : [];
  const sizes = useTableSizes(first.map(fqn), p.filters, p.findingsById);
  const extra = missing.map((x): Col => {
    const v = (r: Row) => partGb(r, x) ?? partGb(grouped ? groupSizes.get(groupKey(r)) : sizes.map.get(sizeKey(fqn(r))), x);
    return { k: x.key, label: x.label, help: grouped ? `${x.help} Live tables of today, so the parts can add up to less than the size.` : x.help, value: v, num: true, render: (r) => { const n = v(r); return n == null ? <span title={grouped ? "No live table in it, or not recorded" : sizes.asked.has(sizeKey(fqn(r))) ? "Not recorded for this object" : `Read for the first ${MOST} rows`}>–</span> : n === 0 ? "0" : gb(n); } };
  });
  const at = given.reduce((a, c, i) => ((grouped ? GROUP_SIZE_COLS : SIZE_COLS).includes(c.k) ? i : a), -1);
  const [order, setOrder] = React.useState<{ k: string; down: boolean } | null>(sort ? { k: sort, down: true } : null);
  const [q, setQ] = React.useState("");
  const [touched, setTouched] = React.useState(false);
  if (s.loading) return <LoadingRows rows={4} />;
  if (!s.rows) return <Gone title={`${getCheckLabel(s.id).title} is not shown`} why={s.why} />;
  const src = rows || s.rows;
  if (!src.length) return <p className="k-sm k-mut k-none">{empty || noData(p)}</p>;
  // A column the check does not send at all is left out, never drawn as a column of dashes.
  const have = (extra.length ? [...given.slice(0, at + 1), ...extra, ...given.slice(at + 1)] : given).filter((c) => c.render || src.some((r) => c.k in r));
  const words = q.trim().toLowerCase();
  const text = (r: Row, c: Col) => `${sortValue(r, c) ?? ""} ${c.render || c.link ? "" : cellText(r, c)}`.toLowerCase();
  const hit = words ? src.filter((r) => have.some((c) => text(r, c).includes(words))) : src;
  const sc = order && have.find((c) => c.k === order.k);
  const rank = (r: Row) => (r.status === "CRITICAL" ? 0 : r.status === "WARN" ? 1 : 2), asGiven = !!order && order.k === sort && order.down && !touched;
  const list = sc ? [...hit].sort((a, b) => {
    if (asGiven && rank(a) !== rank(b)) return rank(a) - rank(b);
    const x = sortValue(a, sc), y = sortValue(b, sc);
    if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1;
    const d = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
    return order!.down ? -d : d;
  }) : hit;
  const key = keyCol || (have.find((c) => c.link) || have[0]).k;
  const open = (r: Row) => (onOpen ? onOpen(r) : DrawerBus.open({ id: s.id, ...(r[key] != null && r[key] !== "" ? { col: key, val: String(r[key]), label: nameOfCell(key, "id", r[key]) } : {}) } as any));
  const csv = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([toCsv(have, list)], { type: "text/csv" }));
    a.download = `${s.id}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  // Two names that read the same get their schema under them.
  const nameCol = have.find((c) => c.link && short(c) && !c.render), fulls = new Map<string, Set<string>>();
  if (nameCol) src.forEach((r) => { const k = shortName(r[nameCol.k]); fulls.set(k, (fulls.get(k) || new Set()).add(String(r[nameCol.k]))); });
  const twice = new Set([...fulls].filter(([, x]) => x.size > 1).map(([k]) => k));
  const isNum = have.map((c) => c.num || numericCol(c, src)), hasStatus = src.some((x) => x.status != null);
  return (
    <div>
      <About s={s} cols={have} say={about} />
      {src.length > 8 && (
        <div className="k-tk-tools">
          <label className="k-sm">Find <input type="search" className="k-in" value={q} onChange={(e) => setQ(e.target.value)} aria-label={`Find in ${noun}`} /></label>
          {csvAllowed() && <Btn small onClick={csv}>{`CSV, ${n1(list.length, "row")}`}</Btn>}
        </div>
      )}
      <CxTable ariaLabel={getCheckLabel(s.id).title} noun={noun} n={n} minWidth={minWidth ?? (have.length > 7 ? Math.max(1080, have.length * 100) : undefined)} empty={words ? "Nothing found." : undefined}
        cols={have.map((c, i) => ({ num: isNum[i], width: c.width || (src.some((r) => namesIn(c.k, r[c.k])) ? "minmax(220px, 2fr)" : c.link ? "minmax(150px, 1.5fr)" : undefined), label: (
          <button type="button" className={order && order.k === c.k ? "k-tk-sort k-on" : "k-tk-sort"} title={c.help || columnMeta(c.k, null).help || undefined}
            onClick={() => { setTouched(true); setOrder({ k: c.k, down: order && order.k === c.k ? !order.down : isNum[i] }); }}>{labelOf(c)}{order && order.k === c.k ? (order.down ? " ↓" : " ↑") : ""}</button>) }))}
        rows={list.map((r, i) => ({ key: `${i}|${r[key]}`, get cells(): React.ReactNode[] { return have.map((c) => cell(r, c, p, c === nameCol ? twice : undefined)); }, status: hasStatus ? r.status : undefined, onOpen: () => open(r) }))} foot={foot} />
      <CutNote s={s} />
    </div>
  );
}

/** One ranked list as bars; a bar opens the row in its check. */
export function BarsOf({ p, s, name, value, fmt = cash, n = 7, rows, label, sub, tone, share, keyCol, max }: {
  p: ScreenProps; s: Src; name: Col; value: (r: Row) => number | null; fmt?: (v: number) => string; n?: number; rows?: Row[]; label: string;
  sub?: (r: Row) => React.ReactNode; tone?: (r: Row) => CxBarItem["tone"]; share?: (r: Row) => string | null; keyCol?: string; max?: number;
}) {
  useNames();
  useShapeNames(p.filters.window, p.filters.accountIds);
  if (s.loading) return <LoadingRows rows={4} />;
  if (!s.rows) return <Gone title={`${label} is not shown`} why={s.why} />;
  const list = [...(rows || s.rows)].filter((r) => (value(r) ?? 0) > 0).sort(byValue(value));
  if (!list.length) return <p className="k-sm k-mut k-none">{noData(p)}</p>;
  const key = keyCol || name.k;
  const text = (r: Row) => (name.link === "query" ? shapeNameOf(String(r[name.id || name.k] || ""), r, p.filters.window).name : short(name) ? shortName(r[name.k]) : nameOfCell(name.k, "id", r[name.k]));
  return <CxBars ariaLabel={label} layout="grid" n={n} max={max} noun="rows" items={list.map((r, i) => ({
    key: `${i}|${r[key]}`, label: text(r), value: value(r)!, valueText: fmt(value(r)!), share: share ? share(r) : undefined, sub: sub ? sub(r) : undefined, tone: tone ? tone(r) : "c1",
    onClick: () => DrawerBus.open({ id: s.id, col: key, val: String(r[key] ?? ""), label: text(r) } as any) }))} />;
}

/** A section: its title is the finding; scope and method are a hover. */
export const Section = ({ title, go, children, of }: { title: React.ReactNode; go?: React.ReactNode; of?: string; children: React.ReactNode }) => (
  <section className="k-sec"><div className="k-take" title={of}><div><h2>{title}</h2></div>{go && <div className="k-go">{go}</div>}</div>{children}</section>
);
/** A sub-tab: its first finding is the band's headline, the rest are sections. */
export const SubTab = ({ title, children, p }: { title: React.ReactNode; children: React.ReactNode; p: ScreenProps }) => (
  <div><Band text={title} />{children}<BasisFoot basis={datesOf(p.meta, p.filters.window).basis} /></div>
);

// ─────────── The fixes of a topic's checks
/** The check's own effort in the catalog of fixes; not set when the catalog has none. */
/** The catalog's own words for a check: what to do, on how many, and the effort. */
function catalogOf(f: Finding): { do: string | null; effort: string | null } {
  const t = ACTION_TEMPLATES.find((x) => x.checks.includes(f.query_id)), n = Number((f.affected && f.affected.flagged) || 0);
  if (!t) return { do: null, effort: null };
  const c = t.byCheck && t.byCheck[f.query_id], noun = (c || t).noun, own = t.checks[0] === f.query_id || !!c;
  return { do: own && n > 0 ? (c || t).title(fmtInt(n), n === 1 ? noun[0] : noun[1]) : null, effort: t.effort };
}
const KIND_RANK: Record<string, number> = { cut: 0, save: 1, ask: 2, deadline: 3, risk: 4 };
const countOf = (f: Finding, k: string) => Number((f.status_counts && f.status_counts[k]) || 0);
/** Waste, then saving, then decisions, then risk; inside each the larger amount, then critical before warning. */
export function rankChecks(list: Finding[]): Finding[] {
  const kind = (f: Finding) => KIND_RANK[kindOfMoney(f.money && f.money.kind) || "risk"] ?? 4;
  const amount = (f: Finding) => Number((f.money && (f.money.basis === "all" ? f.money.usd_flagged : f.money.usd)) || 0);
  return [...list].sort((a, b) => kind(a) - kind(b) || amount(b) - amount(a) || Number(countOf(b, "CRITICAL") > 0) - Number(countOf(a, "CRITICAL") > 0) || a.query_id.localeCompare(b.query_id));
}
/** What a card names first: critical, then money a change would stop or save, then the larger share flagged. */
export const rankForCard = (list: Finding[]): Finding[] => { const order = rankChecks(list); return [...order].sort((a, b) => Number(countOf(b, "CRITICAL") > 0) - Number(countOf(a, "CRITICAL") > 0)); };
/** The check behind a page's headline: its fix comes first. */
export const LEAD: Record<string, string[]> = {
  "compute-warehouses": ["sf_wh_idle_minutes"], "compute-waiting": ["sf_query_blocked_lock_waits", "query_queuing_waits"], "compute-serverless": ["sf_storage_search_optimization_value"], "compute-ai": ["sf_ai_services_spend_trend"],
  "compute-slow": ["sf_query_remote_spill"], "compute-queries": ["query_top_by_cost"], "pipe-tasks": ["sf_task_duration_regression"], "obj-lineage": ["sf_lin_blast_radius", "sf_obj_broken_views"], "acc-roles": ["sf_gov_public_role_grants"],
};
export function leadFirst(list: Finding[], lead: string[]): Finding[] {
  const at = (f: Finding) => { const i = lead.indexOf(f.query_id); return i < 0 ? lead.length : i; };
  return [...list].sort((a, b) => at(a) - at(b));
}
/** One fix per flagged check, the check's own first one, with the money on its flagged rows, what it flagged and the worst one. */
/** "ACCOUNTADMIN, ADMIN_BOB: 56 queries on tables": the flagged rows by name, with what the check says of each. */
export function flaggedNames(f: Finding, rows: Row[]): { name: string; why: string; row: Row }[] {
  const own = ((f.affected && f.affected.columns) || []) as string[], seen = new Set<string>();
  return rows.filter((r) => r.status === "CRITICAL" || r.status === "WARN").map((r) => {
    const cols = [...own, ...["user_name", "role_name", "warehouse_name", "table_fqn", "object_fqn"].filter((k) => !own.includes(k) && r[k] && !own.some((o) => o.replace(/_(id|fqn|name)$/, "") === k.replace(/_(id|fqn|name)$/, "")))].slice(0, 2);
    const name = cols.map((k) => { const b = k.replace(/_id$/, ""); return r[k] == null ? "" : String(k.endsWith("_id") ? r[`${b}_full_name`] || r[`${b}_fqn`] || r[`${b}_name`] || nameOfCell(k, "id", r[k]) : nameOfCell(k, "id", r[k])); }).filter(Boolean).map(plainText).join(", ");
    const n = ["queries", "statements", "logins", "grants", "objects", "failed_runs"].find((k) => num(r[k]) != null);
    const why = r.reasons || r.reason || r.waste_reason || (n ? `${fmtInt(num(r[n])!)} ${n.replace(/_/g, " ")}` : "");
    return { name, why: plainText(why), row: r };
  }).filter((x) => x.name && !seen.has(`${x.name}|${x.why}`) && seen.add(`${x.name}|${x.why}`));
}
const cutTo = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, "")}…` : s);
export function useCheckFixes(p: ScreenProps, ids: string[], top = 5, lead: string[] = []): { loading: boolean; acts: Action[]; more: number } {
  const flagged = leadFirst(rankChecks([...new Set([...lead, ...ids])].map((id) => p.findingsById[id]).filter((f) => f && countOf(f, "CRITICAL") + countOf(f, "WARN") > 0)), lead);
  const picked = flagged.slice(0, top + 3);
  const st = useMultiFindingData(picked.map((f) => f.query_id), p.filters.window, p.filters.accountIds, 20, ["CRITICAL", "WARN"]);
  if (st.phase !== "ready") return { loading: picked.length > 0, acts: [], more: 0 };
  const acts: Action[] = [];
  picked.forEach((f) => {
    const d = st.byId[f.query_id] && st.byId[f.query_id].data;
    const a = d && d.header ? actionsOf(f, d, worstText(f))[0] : null;
    const who = a && d ? flaggedNames(f, d.rows || []) : [], more = Math.max(0, Number((d && d.rows_total) || 0) - 5);
    if (a) acts.push({ ...a, key: f.query_id,
      why: who.length ? `${String(a.why).split("; ")[0]}: ${cutTo(`${who[0].name}${who[0].why ? `, ${who[0].why}` : ""}`, 110)}` : a.why,
      proof: <>{who.length > 0 && <div className="k-who"><b>Which ones</b><ul>{who.slice(0, 5).map((x, i) => <li key={i}><b>{x.name}</b>{x.why ? ` ${cutTo(x.why, 140)}` : ""}</li>)}</ul>{more > 0 && <p className="k-xs k-mut">{`${fmtInt(more)} more rows: Open the check`}</p>}</div>}{a.proof}</>, do: catalogOf(f).do || a.do, effort: catalogOf(f).effort, acts: <>{a.acts}<Btn onClick={() => DrawerBus.open({ id: f.query_id } as any)}>Open the check</Btn></> });
  });
  return { loading: false, acts: acts.slice(0, top), more: Math.max(0, flagged.length - top) };
}
export function Fixes({ p, ids, topic, first = [], rule }: { p: ScreenProps; ids: string[]; topic: string; first?: Action[]; rule?: string }) {
  const f = useCheckFixes(p, ids, 3, LEAD[topic]), d = datesOf(p.meta, p.filters.window);
  return (
    <section className="k-sec">
      {f.loading ? <LoadingRows rows={3} /> : <ActionList actions={[...first, ...f.acts]} dataTo={d.asOf} rule={rule || "waste, then saving, then decisions and risk; the largest first in each. Not added up: the same money can be in two rows."}
        go={<><GoPart p={p} topic={topic} part="checks">{f.more ? `${fmtInt(f.more)} more flagged checks` : "All checks"}</GoPart> <button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "fix-first" })}>All fixes</button></>} />}
    </section>
  );
}
export const GoPart = ({ p, topic, part, children }: { p: ScreenProps; topic: string; part: string; children: React.ReactNode }) =>
  <button type="button" className="k-textlink" onClick={() => p.goTo({ tab: topic, subtab: part })}>{children}</button>;

/** The main tab: headline, at most three facts, one picture, at most five fixes. */
export function MainTab({ p, h, facts, title, picture, go, ids, topic, first, of, loading, rule }: {
  p: ScreenProps; h: Headline | null; facts?: React.ReactNode; title: React.ReactNode; of?: string; picture: React.ReactNode; go?: React.ReactNode; ids: string[]; topic: string; first?: Action[]; loading?: boolean; rule?: string;
}) {
  const d = datesOf(p.meta, p.filters.window);
  return (
    <div className="k-mainp">
      {loading || !h ? <Band text="…" /> : <Band h={h} facts={facts} />}
      {loading ? <LoadingRows rows={5} /> : <Section title={title} go={go} of={of}>{picture}</Section>}
      {!loading && <SubSummary p={p} topic={topic} />}
      <Fixes p={p} ids={ids} topic={topic} first={first} rule={rule} />
      <BasisFoot basis={d.basis} partial={d.partialDay ? fmtDayShort(d.partialDay) : null} />
    </div>
  );
}

/** The topic's checks: the ones its screens name, and every other check at home there, so a new check is listed with no change here. */
export function topicChecks(topic: string, ids: string[], findings: Finding[]): string[] {
  const t = TOPICS.find((x) => x.id === topic);
  return [...new Set([...ids, ...(t ? checksOfTopic(t.parts, "", findings).map((f) => f.query_id) : [])])];
}
export const checksPart = (topic: string, ids: string[]): ScreenPart =>
  ({ key: "checks", label: "Checks", View: (p: ScreenProps) => <ChecksPart ids={topicChecks(topic, ids, p.findings)} p={p} /> });

// ─────────── A sub-tab made of checks: one table per check, the first one's finding in the band.
export interface Block {
  id: string; cols: (string | Col)[]; noun?: [string, string]; sort?: string; n?: number; empty?: string; keyCol?: string;
  title?: (rows: Row[], s: Src) => string | null;
  keep?: (r: Row) => boolean;
  /** What the table shows in plain words, when the check's own text is too technical. */
  about?: string;
  /** One line under the table, e.g. where a related list lives. */
  foot?: string;
  /** A picture over the table. */
  pic?: (rows: Row[], s: Src, p: ScreenProps) => React.ReactNode;
}
/** What a block found, when it names nothing better: how many are flagged, of how many. */
/** `label` replaces the check's own title, as a profile names its blocks after the one object. */
export function blockTitle(b: Block, s: Src, label?: string): string {
  const name = label || getCheckLabel(b.id).title;
  if (s.loading) return "…";
  if (!s.rows) return `${name === b.id ? "A check this export does not have" : name}: not shown`;
  const rows = b.keep ? s.rows.filter(b.keep) : s.rows;
  const own = b.title && rows.length ? b.title(rows, s) : null;
  if (own) return own;
  if (!rows.length) return `${name}: nothing found`;
  const [one, many] = b.noun || ["row", "rows"], flagged = rows.filter((r) => r.status === "CRITICAL" || r.status === "WARN").length;
  if (s.cut) return `${name}: ${flagged ? `${fmtInt(flagged)} flagged among the listed ${many}` : `the list holds ${fmtInt(rows.length)} of more ${many}`}`;
  return rows.some((r) => r.status != null) ? `${name}: ${fmtInt(flagged)} of ${n1(rows.length, one, many)} flagged` : `${name}: ${n1(rows.length, one, many)}`;
}
export function BlockBody({ p, b, s }: { p: ScreenProps; b: Block; s: Src }) {
  const rows = s.rows ? (b.keep ? s.rows.filter(b.keep) : s.rows) : undefined;
  return <>{b.pic && rows && rows.length ? b.pic(rows, s, p) : null}<Rows p={p} s={s} cols={b.cols} rows={rows} sort={b.sort} n={b.n} noun={b.noun ? b.noun[1] : undefined} empty={b.empty} keyCol={b.keyCol} about={b.about} foot={b.foot} /></>;
}
/** The picture of a table: its largest rows by the figure it is sorted by, else the rows by status and by their first kind. */
export function AutoPic({ p, b, s }: { p: ScreenProps; b: Block; s: Src }) {
  if (s.loading || !s.rows) return null;
  const rows = b.keep ? s.rows.filter(b.keep) : s.rows, cols = b.cols.map((c): Col => (typeof c === "string" ? { k: c } : c));
  if (rows.length < 2) return null;
  const numeric = (c?: Col) => !!c && !c.link && rows.filter((r) => (sortValue(r, c) as number) > 0 && typeof sortValue(r, c) === "number").length >= 2;
  const name = cols.find((c) => c.link && !c.render && rows.some((r) => r[c.k])) || cols.find((c) => !c.render && typeof rows[0][c.k] === "string" && !numeric(c));
  const by = [cols.find((c) => c.k === b.sort), ...cols].find((c) => numeric(c) && !/(_id|age|days_since|rank|^days)/.test(c!.k));
  const crit = rows.filter((r) => r.status === "CRITICAL").length, warn = rows.filter((r) => r.status === "WARN").length, judged = rows.some((r) => r.status != null), na = rows.filter((r) => r.status === "NOT_ASSESSED").length, fine = rows.length - crit - warn - na;
  const kind = cols.find((c) => { if (c === name || c.link || c.render) return false; const n = new Set(rows.map((r) => r[c.k]).filter((x) => x != null && x !== "")).size; return n >= 2 && n <= 8 && rows.every((r) => r[c.k] == null || typeof r[c.k] === "string" || typeof r[c.k] === "boolean"); });
  const count = new Map<string, number>();
  if (kind) rows.forEach((r) => { const k = cellText(r, kind); if (k !== "–") count.set(k, (count.get(k) || 0) + 1); });
  const groups = [...count].sort((x, y) => y[1] - x[1]);
  return (
    <div className="k-autopic">
      {name && by ? (
        <div><h3 className="k-tk-h3">{`The largest by ${labelOf(by).toLowerCase()}`}</h3><BarsOf p={p} s={s} rows={rows} name={name} n={6} value={(r) => Number(sortValue(r, by)) || null} fmt={(v) => cellText({ [by.k]: v }, { ...by, kind: by.kind || kindOfCol(by.k) || "int" })} label={`The largest by ${labelOf(by)}`} /></div>
      ) : groups.length > 1 ? <div><h3 className="k-tk-h3">{`Rows by ${labelOf(kind!).toLowerCase()}`}</h3><CxBars ariaLabel={`Rows by ${labelOf(kind!)}`} layout="grid" n={6} noun="kinds" items={groups.map(([k, v]) => ({ key: k, label: k, value: v, valueText: fmtInt(v) }))} /></div> : null}
      {judged && <div className="k-autosplit"><h3 className="k-tk-h3">{`${fmtInt(crit + warn)} of ${fmtInt(rows.length)} flagged`}</h3><span className="k-wsplit" role="img" aria-label={`${crit} critical, ${warn} warning, ${fine} OK, ${na} not judged`}>{crit > 0 && <i style={{ flex: crit, background: "var(--crit)" }} />}{warn > 0 && <i style={{ flex: warn, background: "var(--warn-mark)" }} />}{fine > 0 && <i style={{ flex: fine, background: "var(--ok)" }} />}{na > 0 && <i style={{ flex: na, background: "var(--line-2)" }} />}</span>
        <ul>{([["Critical", crit, "var(--crit)"], ["Warning", warn, "var(--warn-mark)"], ["OK", fine, "var(--ok)"], ["Not judged", na, "var(--line-2)"]] as [string, number, string][]).filter(([, v]) => v > 0).map(([k, v, c]) => <li key={k}><i style={{ background: c }} />{k}<b>{fmtInt(v)}</b></li>)}</ul></div>}
    </div>
  );
}
/** A sub-tab of blocks; `after` adds something under them, from the first block's rows. */
export function tab(key: string, label: string, blocks: Block[], roles?: string[], after?: (p: ScreenProps, s: Src) => React.ReactNode): ScreenPart {
  function View(p: ScreenProps) {
    // The number of blocks never changes for a sub-tab, so the order of the hooks is fixed.
    const src = blocks.map((b) => useSrc(b.id, p.filters, p.findingsById)); // eslint-disable-line react-hooks/rules-of-hooks
    return (
      <SubTab p={p} title={blockTitle(blocks[0], src[0])}>
        <section className="k-sec">{!blocks[0].pic && <AutoPic p={p} b={blocks[0]} s={src[0]} />}<BlockBody p={p} b={blocks[0]} s={src[0]} /></section>
        {blocks.slice(1).map((b, i) => <Section key={b.id + i} title={blockTitle(b, src[i + 1])}><BlockBody p={p} b={b} s={src[i + 1]} /></Section>)}
        {after && <section className="k-sec">{after(p, src[0])}</section>}
      </SubTab>
    );
  }
  return { key, label, View, roles, ids: [...new Set(blocks.map((b) => b.id))] };
}
/** The checks a list of tabs reads, for the Checks part and the fixes. */
export const idsOf = (...blocks: Block[][]): string[] => [...new Set(blocks.flat().map((b) => b.id))];
