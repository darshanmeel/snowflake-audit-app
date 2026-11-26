// web/src/screens/time_went.tsx -- where a query's time went: waiting for a free slot, for the warehouse to start, for
// a lock, compiling or running. One bar per row, and one across many rows (all the queries on a table, of a user).
import React from "react";
import { fmtDuration, fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { numOrZero } from "../components/hooks";
import type { Row } from "../types";
import type { Col } from "./topic_kit";

export const TIME_PARTS = [
  { k: "queued_overload_s", word: "waited for a free slot", color: "var(--full)", tip: "Every slot of the warehouse was taken: more clusters, or move the work" },
  { k: "queued_provisioning_s", word: "waited for the warehouse to start", color: "var(--start)", tip: "The warehouse was starting, resuming or being repaired" },
  { k: "blocked_s", word: "waited for a lock", color: "var(--lock)", tip: "Another transaction held the table" },
  { k: "compilation_s", word: "compiling", color: "var(--compile)", tip: "Planning the query: complex SQL or a deep stack of views" },
  { k: "execution_s", word: "running", color: "var(--d1)", tip: "Just slow: spill, pruning or size" },
] as const;
const WAITS = TIME_PARTS.slice(0, 3);

/** The parts summed over the rows; null when no row has them (an export from before they were added). */
export function timeOf(rows: Row[]) {
  if (!rows.some((r) => TIME_PARTS.some((p) => r[p.k] != null))) return null;
  const parts = TIME_PARTS.map((p) => ({ ...p, v: rows.reduce((a, r) => a + numOrZero(r[p.k]), 0) }));
  const total = parts.reduce((a, p) => a + p.v, 0);
  return total > 0 ? { parts, total, top: [...parts].sort((a, b) => b.v - a.v)[0], wait: parts.slice(0, 3).reduce((a, p) => a + p.v, 0) } : null;
}

/** Share of the time spent waiting, 0-100: what the column sorts by. */
const waitPct = (r: Row) => { const t = timeOf([r]); return t ? Math.round(100 * t.wait / t.total) : null; };
const pctOf = (v: number, t: number) => `${Math.round(100 * v / t)}%`;

export function TimeBar({ rows, legend }: { rows: Row[]; legend?: boolean }) {
  const t = timeOf(rows);
  if (!t) return <span className="k-mut">–</span>;
  const shown = t.parts.filter((p) => p.v / t.total >= 0.01);
  return (
    <div>
      <div style={{ display: "flex", height: 8, borderRadius: 4, overflow: "hidden", minWidth: 80 }} role="img"
        aria-label={shown.map((p) => `${p.word} ${pctOf(p.v, t.total)}`).join(", ")}>
        {shown.map((p) => <span key={p.k} title={`${p.word}: ${pctOf(p.v, t.total)}. ${p.tip}`} style={{ width: `${100 * p.v / t.total}%`, background: p.color }} />)}
      </div>
      <div className="k-xs">{legend
        ? shown.map((p) => `${p.word} ${pctOf(p.v, t.total)}`).join(" · ")
        : `mostly ${t.top.word}, ${pctOf(t.top.v, t.total)}`}</div>
    </div>
  );
}

/** A table column: the row's bar, sorted by how much of its time was waiting. */
export const WENT: Col = { k: "time_went", label: "Where the time went", width: "minmax(180px, 1.6fr)", num: true,
  help: "Of the queries' time: waiting for a free slot, for the warehouse to start or for a lock, compiling, and running. Sorts by the share spent waiting.",
  render: (r) => <TimeBar rows={[r]} />, value: waitPct };

/** One line over many queries, e.g. all those on a table: what they waited for, and how much ran. */
export function TimeSplit({ rows, what }: { rows: Row[]; what: string }) {
  const t = timeOf(rows);
  if (!t) return null;
  const waits = WAITS.map((w) => t.parts.find((p) => p.k === w.k)!).filter((p) => p.v / t.total >= 0.01).sort((a, b) => b.v - a.v);
  return (
    <div className="k-mb">
      <h3 className="k-tk-h3">{`Where the time went, ${what}: ${waits.length ? `${pctOf(t.wait, t.total)} waiting, most of it ${waits[0].word.replace("waited ", "")}` : "almost none of it waiting"}`}</h3>
      <TimeBar rows={rows} legend />
    </div>
  );
}

/** Each part as its own column, to sort the queries by it. */
export const PART_COLS: Col[] = [
  { k: "queued_overload_s", label: "Slot wait", help: "Waited for a free slot: every slot of the warehouse was taken" },
  { k: "queued_provisioning_s", label: "Start wait", help: "Waited for the warehouse to start, resume or be repaired" },
  { k: "blocked_s", label: "Lock wait", help: "Waited for a lock another transaction held" },
  { k: "compilation_s", label: "Compiling", help: "Planning the query, in cloud services" },
  { k: "execution_s", label: "Running", help: "Running on the warehouse" },
];
export const TIME_COLS: Col[] = [WENT, ...PART_COLS];

/** The busiest tables (or users) with their time split: sortable by each part, run time, spill. One click picks one. */
export function TimeTable({ rows, name, onPick, n = 20 }: { rows: Row[]; name: string; onPick?: (v: string) => void; n?: number }) {
  const [by, setBy] = React.useState("waiting");
  const SORTS: [string, string, (r: Row) => number, (r: Row) => string][] = [
    ["queries", "Queries", (r) => numOrZero(r.queries), (r) => fmtInt(numOrZero(r.queries))],
    ["time", "Run time", (r) => numOrZero(r.total_elapsed_h), (r) => fmtDuration(numOrZero(r.total_elapsed_h) * 3600)],
    ["waiting", "Waiting", (r) => WAITS.reduce((a, w) => a + numOrZero(r[w.k]), 0), (r) => fmtDuration(WAITS.reduce((a, w) => a + numOrZero(r[w.k]), 0))],
    ...PART_COLS.map((c) => [c.k, c.label!, (r: Row) => numOrZero(r[c.k]), (r: Row) => fmtDuration(numOrZero(r[c.k]))] as [string, string, (r: Row) => number, (r: Row) => string]),
    ["spill", "Spilled", (r) => numOrZero(r.gb_spilled), (r) => (numOrZero(r.gb_spilled) ? `${fmtInt(Math.round(numOrZero(r.gb_spilled)))} GB` : "0")],
  ];
  const val = (SORTS.find((s) => s[0] === by) || SORTS[2])[2];
  const list = [...rows].sort((a, b) => val(b) - val(a));
  const head = (k: string, w: string) => <button type="button" className={`cx-sort${by === k ? " on" : ""}`} aria-sort={by === k ? "descending" : undefined} onClick={() => setBy(k)}>{w}{by === k ? " ↓" : ""}</button>;
  return (
    <CxTable ariaLabel="Where the time went, by table" n={n} minWidth={1300} noun="tables"
      cols={[{ label: "Table", width: "minmax(200px, 2fr)" }, { label: "Where the time went", width: "minmax(190px, 1.6fr)" }, ...SORTS.map(([k, w]) => ({ label: head(k, w), num: true }))]}
      rows={list.map((r) => ({ key: String(r[name]), onClick: onPick ? () => onPick(String(r[name])) : null,
        cells: [String(r[name] ?? "").split(".").pop(), <TimeBar rows={[r]} />, ...SORTS.map(([, , , t]) => t(r))] }))}
      foot="Times are whole queries: a query on three tables counts in full on each, like its spill." />
  );
}
