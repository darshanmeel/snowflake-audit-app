// web/src/components/flat_bars.tsx -- a bar chart whose bars cannot tell its rows apart (one bar, or
// every bar the same length) says so in one line, with the names, instead of drawing equal bars.
import React from "react";

const NAMES = 3;

export interface FlatItem { key: string; label: React.ReactNode; value: number; valueText?: React.ReactNode; onClick?: (() => void) | null }

/** The one line, or null when the bars differ enough to read as a chart. */
export function flatNote(items: FlatItem[]): React.ReactNode | null {
  if (!items.length) return null;
  const vals = items.map((it) => Math.abs(it.value));
  const top = Math.max(...vals), low = Math.min(...vals);
  const flat = items.length === 1 || (items.length > 1 && (top === 0 || (top - low) / top <= 0.02));
  if (!flat) return null;
  const head = items.slice(0, NAMES);
  const more = items.length - head.length;
  return (
    <div className="chart-note-oneline flat-note">
      {items.length === 1 ? null : <>{`Each of these ${items.length} reads `}<b>{items[0].valueText ?? items[0].value}</b>{": "}</>}
      {head.map((it, i) => (
        <React.Fragment key={it.key}>
          {i > 0 && (i === head.length - 1 && !more ? " and " : ", ")}
          {it.onClick ? <button type="button" className="flat-pick" onClick={it.onClick}>{it.label}</button> : it.label}
          {items.length === 1 && it.valueText != null && <>{" · "}<b>{it.valueText}</b></>}
        </React.Fragment>
      ))}
      {more > 0 && ` and ${more} more`}
      {items.length === 1 ? " (the only one)" : "."}
    </div>
  );
}
