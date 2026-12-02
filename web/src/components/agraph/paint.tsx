// Lineage lines coloured by when the hop last ran or by how often a copy runs (edge.age / edge.freq from the server),
// instead of by kind. The legend line says what each colour means.
import type { Graph } from "./types";
import { FRESH, FREQ, TOKENS, type ThemeName } from "./theme";

export type LineMode = "" | "age" | "freq";

/** g with every line that has a last run (age) or a frequency (freq) coloured by it; the rest keep their kind. */
export function paint(g: Graph, mode: LineMode): Graph {
  if (!mode) return g;
  return { ...g, edges: g.edges.map((e) => {
    const tok = mode === "age" ? (e.age ? FRESH[e.age]?.[0] : null) : e.freq ? FREQ[e.freq] : null;
    return tok ? { ...e, color: tok } : e;
  }) };
}

export function LineModePick({ value, onPick }: { value: LineMode; onPick: (v: LineMode) => void }) {
  return (
    <label className="ae-field"><span>Colour lines by</span>
      <select className="ae-input" value={value} onChange={(e) => onPick(e.target.value as LineMode)}>
        <option value="">kind (defined, copied, late)</option>
        <option value="age">last run</option>
        <option value="freq">how often a copy runs</option>
      </select>
    </label>
  );
}

export function LineModeLegend({ mode, theme }: { mode: LineMode; theme: ThemeName }) {
  if (!mode) return null;
  const t = TOKENS[theme];
  const items: [string, string][] = mode === "age"
    ? Object.entries(FRESH).filter(([k]) => k !== "none").map(([k, [tok, word]]) => [t[tok] as string, `${k}: ${word}`])
    : Object.entries(FREQ).filter(([k]) => k !== "once").map(([k, tok]) => [t[tok] as string, k === "older" ? "seen only before the activity window" : k]);
  return (
    <div className="ae-legend">
      {items.map(([c, w]) => <span key={w} className="ae-legend-item"><svg width="26" height="10" aria-hidden><line x1="1" y1="5" x2="25" y2="5" stroke={c} strokeWidth="3" /></svg>{w}</span>)}
      <span className="ae-legend-item ae-muted">grey dashed: defined (no run to show)</span>
    </div>
  );
}
