// web/src/components/pics.tsx -- the kit's pictures, drawn once: bars per day, the split of waiting time, the
// heat grid, the connected picture and the before/now bars. Each takes ready values; nothing here fetches.
import React from "react";
import { fmtDayShort, fmtInt } from "../format";

type Fmt = (v: number) => string;
const top = (vals: (number | null)[]) => Math.max(0, ...vals.map((v) => v || 0)) || 1;

/** One value per day; null is a day the source has no row for, drawn hatched, never as zero. */
export interface DayValue { day: string; value: number | null }

/** The colours of the kinds in a picture: red and green stay for what is wrong and what is fine. */
export const kindColour = (i: number) => `var(--p${(i % 8) + 1})`;
/** The same colour for the same name, everywhere. */
export const nameColour = (name: string) => kindColour([...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7));
/** The dates under a strip of bars: every day of a short strip, else about eight of them and the last. */
export function dateTicks(n: number): number[] {
  if (n <= 10) return Array.from({ length: n }, (_, i) => i);
  const step = Math.ceil(n / 9);
  return Array.from({ length: n }, (_, i) => i).filter((i) => i % step === 0 && i <= n - 1 - step * 0.7).concat(n - 1);
}
export function SparkDates({ days }: { days: string[] }) {
  if (!days.length) return null;
  return <span className="k-sparkdates">{dateTicks(days.length).map((i) => <small key={i} style={{ left: `${(100 * (i + 0.5)) / days.length}%` }}>{fmtDayShort(days[i])}</small>)}</span>;
}
/** Small bars in a table row, each on its own scale. */
export function Spark({ days, fmt = fmtInt, color }: { days: DayValue[]; fmt?: Fmt; color?: string }) {
  if (!days.length) return null;
  const max = top(days.map((d) => d.value));
  return (
    <span className="k-spark" role="img" aria-label={`${days.length} days, highest ${fmt(max)}`}>
      {days.map((d) => <i key={d.day} className={d.value == null ? "k-hatch" : undefined} title={`${fmtDayShort(d.day)}: ${d.value == null ? "no data" : fmt(d.value)}`}
        style={{ height: d.value == null ? "100%" : `${Math.max(d.value > 0 ? 6 : 0, (100 * d.value) / max)}%`, background: d.value != null ? color : undefined }} />)}
    </span>
  );
}

/** Bars per day with the highest day named; `partial` marks today. */
export function DayBars({ days, fmt = fmtInt, unit, height = 130, partial, label, color }: {
  days: DayValue[]; fmt?: Fmt; unit: string; height?: number; partial?: string | null; label: string; color?: string;
}) {
  if (!days.length) return null;
  const max = top(days.map((d) => d.value));
  const peak = days.reduce((a, d) => ((d.value || 0) > (a.value || 0) ? d : a), days[0]);
  const gaps = days.some((d) => d.value == null), tone = color || nameColour(label);
  return (
    <figure className="k-days" role="img" aria-label={`${label}: highest ${fmtDayShort(peak.day)}, ${fmt(peak.value || 0)} ${unit}`}>
      <div className="k-days-top"><b className="k-num">{fmt(max)}</b> <span className="k-mut k-xs">{`${unit}, ${fmtDayShort(peak.day)}`}</span></div>
      <div className="k-days-plot">
      <div className="k-days-y" style={{ height }} aria-hidden="true"><span>{fmt(max)}</span><span>{fmt(max / 2)}</span><span>{fmt(0)}</span></div>
      <div><div className="k-days-bars" style={{ height }}>
        {days.map((d) => <i key={d.day} className={d.value == null ? "k-hatch" : d.day === partial ? "k-two" : undefined}
          title={`${fmtDayShort(d.day)}: ${d.value == null ? "no data" : `${fmt(d.value)} ${unit}`}${d.day === partial ? ", partial" : ""}`}
          style={{ height: d.value == null ? "100%" : `${Math.max(d.value > 0 ? 1 : 0, (100 * d.value) / max)}%`, background: d.value == null || d.day === partial ? undefined : tone }} />)}
      </div>
      <SparkDates days={days.map((d) => d.day)} /></div></div>
      {gaps && <div className="k-xs k-mut">hatched: no data</div>}
    </figure>
  );
}

/** Several values of a day in one bar, with the last series beside it: `beside` is never added to the others. */
export interface DaySeries { key: string; label: string; color: string; values: (number | null)[]; beside?: boolean }
export function StackDays({ days, series, fmt, height = 170, label, partial }: { days: string[]; series: DaySeries[]; fmt: Fmt; height?: number; label: string; partial?: string | null }) {
  const stack = series.filter((x) => !x.beside), side = series.filter((x) => x.beside), sum = (i: number) => stack.reduce((a, x) => a + (x.values[i] || 0), 0);
  const max = top(days.flatMap((_, i) => [sum(i), ...side.map((x) => x.values[i])]));
  if (!days.length) return null;
  const bar = (i: number, list: DaySeries[]) => <span>{list.map((x) => (x.values[i] ? <i key={x.key} title={`${fmtDayShort(days[i])}, ${x.label}: ${fmt(x.values[i]!)}${days[i] === partial ? ", partial day" : ""}`} style={{ height: `${(100 * x.values[i]!) / max}%`, background: x.color, opacity: days[i] === partial ? 0.6 : 1 }} /> : null))}</span>;
  return (
    <figure className="k-days" role="img" aria-label={label}>
      <div className="k-key k-mb">{series.map((x) => <span key={x.key}><i style={{ background: x.color }} />{`${x.label}: ${fmt(x.values.reduce((a: number, v) => a + (v || 0), 0))}`}</span>)}{partial && days.includes(partial) && <span className="k-mut">{`paler: ${fmtDayShort(partial)} is partial`}</span>}</div>
      <div className="k-days-plot">
        <div className="k-days-y" style={{ height }} aria-hidden="true"><span>{fmt(max)}</span><span>{fmt(max / 2)}</span><span>{fmt(0)}</span></div>
        <div><div className="k-days-bars" style={{ height, gap: 6 }}>{days.map((d, i) => <div key={d} className="k-stackday">{bar(i, stack)}{side.map((x) => <React.Fragment key={x.key}>{bar(i, [x])}</React.Fragment>)}</div>)}</div>
          <SparkDates days={days} /></div>
      </div>
    </figure>
  );
}

/** Waiting time per row: lock, full, start on one scale; compile is work and sits beside, never added. */
export interface WaitRow { key: string; name: React.ReactNode; lock?: number | null; full?: number | null; start?: number | null; compile?: number | null }
const WAITS: ["lock" | "full" | "start", string, string][] = [
  ["lock", "lock", "another query had the table locked"], ["full", "no free slot", "every slot of the warehouse was taken"], ["start", "start", "the warehouse was starting"],
];
export function WaitBars({ rows, fmt, label }: { rows: WaitRow[]; fmt: Fmt; label: string }) {
  const total = (r: WaitRow) => WAITS.reduce((a, [k]) => a + (r[k] || 0), 0);
  const max = Math.max(0, ...rows.map((r) => Math.max(total(r), r.compile || 0))) || 1;
  const kinds = WAITS.filter(([k]) => rows.some((r) => r[k] != null));
  const compile = rows.some((r) => r.compile != null);
  return (
    <div role="img" aria-label={label}>
      <div className="k-key k-mb">
        {kinds.map(([k, w, says]) => <span key={k} title={says}><i style={{ background: `var(--${k})` }} />{w}: {says}</span>)}
        {compile && <span><i style={{ background: "var(--compile)" }} />compile: planning the query; work, not waiting</span>}
      </div>
      <div className="k-waits">
        <span /><b className="k-sm">Waited</b><b className="k-sm">{compile ? "Compiling: planning the query, not waiting" : ""}</b>
        {rows.map((r) => (
          <React.Fragment key={r.key}>
            <span className="k-ell">{r.name}</span>
            <span className="k-wait">{kinds.map(([k, w]) => (r[k] ? <i key={k} title={`${w} ${fmt(r[k]!)}`} style={{ width: `${(62 * r[k]!) / max}%`, background: `var(--${k})` }} /> : null))}<b className="k-num">{fmt(total(r))}</b></span>
            <span className="k-wait">{r.compile != null && <><i title={`compile ${fmt(r.compile)}`} style={{ width: `${(62 * r.compile) / max}%`, background: "var(--compile)" }} /><span className="k-xs k-mut">{fmt(r.compile)}</span></>}</span>
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}

/** Rows by columns, five steps of one colour; a cell without a value is dashed, never the lightest step. */
export function HeatGrid({ rows, cols, value, fmt, unit, label, colLabel, showValue, onPick }: {
  rows: { key: string; label: React.ReactNode }[]; cols: { key: string; label: string }[];
  value: (row: string, col: string) => number | null; fmt: Fmt; unit: string; label: string; colLabel?: string;
  /** Few columns: the number stands in its cell. */
  showValue?: boolean;
  /** Opens what is behind a cell that holds something. */
  onPick?: (row: string, col: string) => void;
}) {
  const all = rows.flatMap((r) => cols.map((c) => value(r.key, c.key)));
  const max = top(all);
  const step = (v: number) => (v <= 0 ? 0 : Math.min(5, Math.ceil((5 * v) / max)));
  return (
    <div className="k-heatbox">
      <table className={showValue ? "k-heat k-few" : "k-heat"} aria-label={label}>
        <thead><tr><th scope="col" className="k-xs k-mut">{colLabel}</th>{cols.map((c) => <th key={c.key} scope="col">{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.label}</th>
              {cols.map((c) => {
                const v = value(r.key, c.key);
                return <td key={c.key} className={v == null ? "k-q" : `k-h${step(v)}`} onClick={onPick && v ? () => onPick(r.key, c.key) : undefined} style={onPick && v ? { cursor: "pointer" } : undefined} title={`${c.label}: ${v == null ? "no data" : `${fmt(v)} ${unit}`}`}><span className={showValue ? "k-cellv" : "k-sr"}>{v == null ? (showValue ? "" : "no data") : showValue && !v ? "" : fmt(v)}</span></td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="k-key k-xs"><span>0</span>{[1, 2, 3, 4, 5].filter((i) => max >= 5 || !Number.isInteger(max) || i % Math.ceil(5 / max) === 0).map((i) => <span key={i}><i style={{ background: `var(--h${i})` }} />{`to ${fmt((max * i) / 5)}`}</span>)}<span>{unit}</span></div>
    </div>
  );
}

/** What is linked to what: names left and right, one line per link, as wide as its value. */
export interface Link { from: string; to: string; value: number; bad?: boolean }
export function Linked({ links, left, right, fmt, unit, cut }: { links: Link[]; left: string; right: string; fmt: Fmt; unit: string; cut?: boolean }) {
  const rank = (side: "from" | "to") => {
    const m = new Map<string, number>();
    links.forEach((l) => m.set(l[side], (m.get(l[side]) || 0) + l.value));
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map((x) => x[0]);
  };
  const L = rank("from"), R = rank("to"), row = 30, h = Math.max(L.length, R.length, 1) * row + 8;
  const y = (list: string[], n: string) => list.indexOf(n) * row + (h - list.length * row) / 2 + row / 2;
  const max = top(links.map((l) => l.value));
  const short = (n: string) => (n.length > 46 ? `…${n.slice(-45)}` : n);
  return (
    <div>
      <div className="k-linkhead k-xs k-mut"><span>{left}</span><span>{right}</span></div>
      <svg viewBox={`0 0 1312 ${h}`} width="100%" role="img" aria-label={`${fmtInt(links.length)} links from ${left} to ${right}`}>
        {links.map((l, i) => {
          const a = y(L, l.from), b = y(R, l.to);
          return <path key={i} className={l.bad ? "k-s-crit k-f-none" : "k-f-none"} style={l.bad ? undefined : { stroke: kindColour(L.indexOf(l.from)), strokeOpacity: 0.75 }} strokeWidth={Math.max(1.5, (12 * l.value) / max)} d={`M440 ${a}C640 ${a} 672 ${b} 872 ${b}`}><title>{`${l.from} to ${l.to}: ${fmt(l.value)} ${unit}`}</title></path>;
        })}
        {L.map((n) => <text key={n} x={428} y={y(L, n) + 5} className="k-tw k-end"><title>{n}</title>{short(n)}</text>)}
        {R.map((n) => <text key={n} x={884} y={y(R, n) + 5} className="k-tw"><title>{n}</title>{short(n)}</text>)}
      </svg>
      <p className="k-xs k-mut">{`Line width: ${unit}.${cut ? " The rest is in All rows." : ""}`}</p>
    </div>
  );
}

/** Before and now per row on one scale; the change is printed, and a fall keeps its light end. */
export interface ChangeRow { key: string; name: React.ReactNode; before: number | null; now: number | null; hot?: boolean }
export function ChangeBars({ rows, fmt, words, label }: { rows: ChangeRow[]; fmt: Fmt; words: [string, string]; label: string }) {
  const max = top(rows.flatMap((r) => [r.before, r.now]));
  return (
    <div role="img" aria-label={label}>
      <div className="k-key k-mb"><span><i style={{ background: "var(--d2)" }} />{words[0]}</span><span><i style={{ background: "var(--d1)" }} />{words[1]}</span></div>
      <div className="k-change">
        {rows.map((r) => {
          const d = r.before != null && r.now != null ? r.now - r.before : null;
          return (
            <React.Fragment key={r.key}>
              <span className="k-ell">{r.name}</span>
              <span className="k-two-bars">
                <i style={{ width: `${(70 * (r.before || 0)) / max}%`, background: "var(--d2)" }} title={r.before == null ? `${words[0]}: not recorded` : `${words[0]} ${fmt(r.before)}`} />
                <i style={{ width: `${(70 * (r.now || 0)) / max}%`, background: "var(--d1)" }} title={r.now == null ? `${words[1]}: not recorded` : `${words[1]} ${fmt(r.now)}`} />
              </span>
              <span className="k-r"><b className="k-num">{r.now == null ? "–" : fmt(r.now)}</b> <span className="k-num">{d == null ? "" : `${d > 0 ? "+" : d < 0 ? "−" : ""}${fmt(Math.abs(d))}${r.before && r.before > 0 && Math.abs(d / r.before) < 10 ? ` (${d > 0 ? "+" : d < 0 ? "−" : ""}${Math.round(Math.abs(100 * d / r.before))}%)` : ""}`}</span> <span className="k-xs k-mut">{`from ${r.before == null ? "–" : fmt(r.before)}`}</span></span>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
}
