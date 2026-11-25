// web/src/screens/waste_groups.tsx -- what can be saved, in the three groups of Cost > Waste & saving, and their cards on Today and Fix first.
import { fmtInt, fmtMoney } from "../format";
import { DrawerBus } from "../components/drawer";
import { useMultiFindingData } from "../components/hooks";
import { ObjectLink } from "../components/kit";
import { useNames } from "../components/names";
import { kindColour } from "../components/pics";
import type { WasteEntry } from "../components/waste_total";
import { datesOf, useWaste } from "./totals";
import type { WasteT } from "./totals";
import { offendersOf } from "./waste_cards";
import type { Group } from "./waste_cards";
import type { ScreenProps } from "./registry";
import "./waste.css";

export const IDLE_ID = "sf_wh_idle_minutes";
/** Compute that ran for nothing, storage a change would free, and the rest: resizing, tasks, queries, AI. */
export function groupsOf(w: WasteT, p: ScreenProps): Group[] {
  const go = (subtab: string) => () => p.goTo({ tab: "cost-waste", subtab }), ran = w.entries.filter((e) => e.ran && e.unit), paid = (e: WasteEntry) => e.usd != null && e.usd > 0;
  const big = (l: WasteEntry[]) => l.filter(paid).sort((a, b) => b.usd! - a.usd! || a.title.localeCompare(b.title));
  const idle = ran.filter((e) => e.id === IDLE_ID), store = ran.filter((e) => e.unit === "month"), other = ran.filter((e) => e.unit !== "month" && e.id !== IDLE_ID);
  const idleUsd = idle.length && (idle[0].usd != null || !idle[0].isFlagged) ? idle[0].usd ?? 0 : null;
  return [
    { label: "Compute idle", kind: "cut", total: idleUsd, why: idle.length ? "flagged, not priced in this export" : "the check did not run", per: "", entries: big(idle), go: go("idle") },
    { label: "Storage saving", kind: "save", total: w.storage.value, why: w.storage.why, per: " a month", entries: big(store), clean: store.filter((e) => !e.isFlagged), go: go("storage") },
    { label: "Other checks: resizing, tasks, queries", kind: null, mixed: true, total: null, why: null, per: "", entries: big(other), clean: other.filter((e) => !e.isFlagged), go: go("other") },
  ];
}
const cash = (v: number) => fmtMoney(v, v > 0 && v < 10 ? 2 : 0);
/** One card per group: how much, and its two largest; the kinds are never added. */
export function SavingCards({ p }: { p: ScreenProps }) {
  useNames();
  const days = datesOf(p.meta, p.filters.window).days, w = useWaste(p.findingsById, days), gs = groupsOf(w, p), idle = gs[0].entries[0] || null;
  const st = useMultiFindingData(idle ? [IDLE_ID] : [], p.filters.window, p.filters.accountIds, 500, ["CRITICAL", "WARN"]);
  const d = idle && st.byId && st.byId[IDLE_ID] && st.byId[IDLE_ID].data, who = idle && d && d.outcome === "ok_rows" ? offendersOf(d.rows, (idle.affected && idle.affected.columns) || [], idle.col!, (d.rows_total || 0) <= d.rows.length) : null;
  if (!w.entries.length) return null;
  const note = ["paid while no query ran, " + days + " days", "a month, storage a change would free", "the largest; the kinds are not added"];
  return (
    <section className="k-sec">
      <div className="k-take"><div><h2>What can be saved</h2></div><div className="k-go"><button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "cost-waste" })}>Waste & saving</button></div></div>
      <div className="k-wcards">{gs.map((g, at) => {
        const v = g.mixed ? (g.entries[0] ? g.entries[0].usd : 0) : g.total, max = at === 0 ? (who && who[0] ? who[0].usd : 0) : g.entries[0] ? g.entries[0].usd! : 0;
        const line = (k: string, name: React.ReactNode, usd: number, i: number) => <li key={k}><span className="k-wn">{name}</span><b>{cash(usd)}</b><i style={{ width: `${Math.max(2, (100 * usd) / (max || 1))}%`, background: kindColour(at + i * 3) }} /></li>;
        return (
          <article className="k-wcard" key={g.label} style={{ borderTopColor: kindColour(at) }}>
            <button type="button" className="k-wt" onClick={g.go}>{g.label} →</button>
            <div className="k-wv"><b>{v == null ? "–" : cash(v)}</b><small>{v == null ? g.why : note[at]}</small></div>
            <ul>{at === 0 ? (who || []).slice(0, 2).map((o, i) => line(o.key, <ObjectLink kind="warehouse" name={o.name} id={o.id} goTo={p.goTo} />, o.usd, i))
              : g.entries.slice(0, 2).map((e, i) => line(e.id, <button type="button" className="k-ob" onClick={() => DrawerBus.open({ id: e.id } as any)}>{e.title}</button>, e.usd!, i))}
              {(at === 0 ? (who || []).length : g.entries.length) > 2 && <li className="k-xs k-mut">{`${fmtInt((at === 0 ? who!.length : g.entries.length) - 2)} more`}</li>}
              {!g.entries.length && <li className="k-xs k-mut">nothing flagged</li>}</ul>
          </article>
        );
      })}</div>
    </section>
  );
}
