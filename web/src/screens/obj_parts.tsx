// web/src/screens/obj_parts.tsx -- what the Objects screens share: an explorer of the old pages drawn inside a new screen, and the split bar.
import { AREA_CHART_PAGES } from "../components/area_pages";
import { useDims } from "../components/hooks";
import { Band } from "./cost_kit";
import type { ScreenPart, ScreenProps } from "./registry";

/** An explorer that keeps its own drawing (lineage, who can access what, the access log), inside the new frame. */
export function Explorer({ p, area, subtab }: { p: ScreenProps; area: string; subtab: string }) {
  const dims = useDims(), Page = AREA_CHART_PAGES[area] && AREA_CHART_PAGES[area][subtab];
  if (!Page || !dims) return null;
  return <div className="k-oldblock"><Page area={area} subtab={subtab} findings={p.findings} filters={p.filters} dims={dims as any} meta={p.meta || {}} goTo={p.goTo} allFindingsIndex={p.findingsById} /></div>;
}
export const explorerPart = (key: string, label: string, area: string, subtab: string, title: string): ScreenPart =>
  ({ key, label, View: (p: ScreenProps) => <div><Band text={title} /><Explorer p={p} area={area} subtab={subtab} /></div> });

/** A bar of parts on one scale. */
export const Split = ({ parts, max, title }: { parts: { v: number; color: string; name: string }[]; max: number; title: string }) => (
  <span className="k-tk-segbar" title={`${title}: ${parts.map((x) => x.name).join(", ")}`}>{parts.map((x) => x.v > 0 && <i key={x.name} title={x.name} style={{ width: `${(76 * x.v) / (max || 1)}%`, background: x.color }} />)}</span>
);
export const tb = (v: number) => (Math.abs(v) >= 1 ? `${Math.abs(v) < 10 ? v.toFixed(1) : Math.round(v)} TB` : `${Math.round(v * 1024)} GB`);
