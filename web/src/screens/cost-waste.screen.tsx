// web/src/screens/cost-waste.screen.tsx -- Cost > Waste & saving. Three kinds, each on its own and never added: waste (paid
// for nothing), saving (a change would cut it) and storage (per month). Every figure comes from the same worklist the
// other pages read (components/waste_total.tsx, via screens/totals.ts).
import React from "react";
import { fmtDayShort, fmtInt, fmtMoney } from "../format";
import { ActionList, Kind, KindLegend, LoadingRows, Status, Take } from "../components/kit";
import type { Action, KindKey } from "../components/kit";
import { CxTable } from "../components/cx";
import { DrawerBus } from "../components/drawer";
import type { WasteEntry } from "../components/waste_total";
import { BasisFoot, Band, Dash, Fact, Gone } from "./cost_kit";
import { toKitActions } from "./fix_kit";
import { useActions } from "../tabs/tab_actions";
import { wasteHeadline } from "./headline";
import { datesOf, useSrc, useWaste } from "./totals";
import { IDLE, SAVE } from "./compute-warehouses.screen";
import { BlockBody, Section, blockTitle } from "./topic_kit";
import type { Block } from "./topic_kit";
import { WasteCards } from "./waste_cards";
import type { Group } from "./waste_cards";
import { IDLE_ID, groupsOf } from "./waste_groups";
import type { Screen, ScreenProps } from "./registry";

type Unit = "waste" | "saving" | "month";
const KIND: Record<Unit, KindKey> = { waste: "cut", saving: "save", month: "save" };
const UNIT_WORD: Record<Unit, string> = { waste: "Waste", saving: "Saving", month: "Storage, per month" };
const ORDER: Unit[] = ["waste", "saving", "month"];
const QUOTA: Record<Unit, number> = { waste: 3, saving: 1, month: 1 };
const open = (id: string) => () => DrawerBus.open({ id } as any);

/** A quota per kind (3 waste, 1 saving, 1 storage), the rest filled from what is left in the same order. */
export function pickPerKind<T>(list: T[], unitOf: (t: T) => Unit | null, usdOf: (t: T) => number | null, titleOf: (t: T) => string, top = 5): T[] {
  const lists = ORDER.map((u) => list.filter((e) => unitOf(e) === u && usdOf(e) != null && usdOf(e)! > 0).sort((a, b) => usdOf(b)! - usdOf(a)! || titleOf(a).localeCompare(titleOf(b))));
  const first = lists.flatMap((l, i) => l.slice(0, QUOTA[ORDER[i]]));
  const rest = lists.flatMap((l, i) => l.slice(QUOTA[ORDER[i]]));
  return [...first, ...rest].slice(0, top).sort((a, b) => ORDER.indexOf(unitOf(a)!) - ORDER.indexOf(unitOf(b)!) || usdOf(b)! - usdOf(a)! || titleOf(a).localeCompare(titleOf(b)));
}
export const actionEntries = (entries: WasteEntry[], top = 5): WasteEntry[] => pickPerKind(entries, (e) => e.unit as Unit | null, (e) => e.usd, (e) => e.title, top);
const UNIT_OF: Record<string, Unit> = { waste: "waste", saving: "saving", storage: "month" };

function Main(p: ScreenProps) {
  const { filters, meta, findingsById: by } = p;
  const dates = datesOf(meta, filters.window), w = useWaste(by, dates.days);
  const cat = useActions(by, null, filters);
  // The fix is the catalog's own (what to change, on how many objects), the amount its own priced rows, the effort its own.
  const fixes = React.useMemo(() => toKitActions(cat.actions, dates.days), [cat.actions, dates.days]);
  const acts: Action[] = pickPerKind(fixes.filter((f) => UNIT_OF[f.bucket]), (f) => UNIT_OF[f.bucket], (f) => f.usd, (f) => String(f.do))
    .map((f) => ({ ...f, group: UNIT_WORD[UNIT_OF[f.bucket]], kind: KIND[UNIT_OF[f.bucket]], basis: UNIT_OF[f.bucket] === "month" ? "per month, all flagged" : `${dates.days} days, all flagged`,
      acts: <>{f.acts}</> }));
  const loading = !cat.ready;
  const none = w.ran === 0;
  const h = wasteHeadline({ waste: w.waste.value, saving: w.saving.value, storage: w.storage.value, ran: w.ran, total: w.total, flagged: w.flaggedNoAmount, unpriced: w.unpricedFlagged, why: w.waste.why });
  const fact = (u: Unit, f: typeof w.waste) => <Fact k={<>{UNIT_WORD[u]} <Kind kind={KIND[u]} /></>} v={f.value != null ? fmtMoney(f.value, 0) : <Dash why={f.why} />} n={`${f.basis}; ${f.source} ran`} />;
  return (
    <div className="k-mainp">
      <Band h={h} sub={`${fmtInt(w.ran)} of ${fmtInt(w.total)} waste checks ran${w.notRun ? `; ${fmtInt(w.notRun)} did not` : ""}. Kinds are not added: the same money can be in two of them.`}
        facts={<>{fact("waste", w.waste)}{fact("saving", w.saving)}{fact("month", w.storage)}</>} />
      {none ? <Gone title="Waste is not shown" why={w.waste.why} /> : <WasteCards p={p} groups={groupsOf(w, p)} />}
      <section className="k-sec">
        {loading ? <LoadingRows rows={3} /> : <ActionList actions={acts} rule="stop waste, then save, then storage; the largest first inside each." worth="Worth"
          groups={{ Waste: `paid for nothing, ${dates.days} days`, Saving: `a change would cut it, ${dates.days} days`, "Storage, per month": "freed each month" }} dataTo={dates.asOf}
          go={<button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "cost-waste", subtab: "all" })}>All checks</button>} />}
      </section>
      <BasisFoot basis={dates.basis} />
    </div>
  );
}

const IDLE_BLOCKS = [...IDLE].sort((a, b) => Number(b.id === IDLE_ID) - Number(a.id === IDLE_ID));
function GroupTab({ p, at, title, tables = [] }: { p: ScreenProps; at: number; title: (g: Group) => string; tables?: Block[] }) {
  const w = useWaste(p.findingsById, datesOf(p.meta, p.filters.window).days);
  const src = tables.map((b) => useSrc(b.id, p.filters, p.findingsById)); // eslint-disable-line react-hooks/rules-of-hooks
  const g = groupsOf(w, p)[at];
  return (
    <div>
      <Band text={w.entries.length ? title(g) : "…"} />
      {w.entries.length ? <WasteCards p={p} top={8} groups={[{ ...g, go: undefined }]} /> : <LoadingRows rows={5} />}
      {tables.map((b, i) => <Section key={b.id} title={blockTitle(b, src[i])}><BlockBody p={p} b={b} s={src[i]} /></Section>)}
    </div>
  );
}
const n2 = (n: number) => `${fmtInt(n)} ${n === 1 ? "type" : "types"}`;
const Idle = (p: ScreenProps) => <GroupTab p={p} at={0} title={(g) => (g.total == null ? "Idle compute is not priced" : g.total ? `${fmtMoney(g.total, 0)} paid while no query ran` : "No warehouse is flagged for idle time")} tables={IDLE_BLOCKS} />;
const Storage = (p: ScreenProps) => <GroupTab p={p} at={1} title={(g) => (g.total == null ? "Storage saving is not priced" : g.total ? `${fmtMoney(g.total, 0)} a month can be freed, in ${n2(g.entries.length)}` : "No storage to free is flagged")} />;
const Other = (p: ScreenProps) => <GroupTab p={p} at={2} title={(g) => (g.entries.length ? `${n2(g.entries.length)} flagged: resizing, tasks, queries and the rest; not added up` : "Nothing else is flagged")} tables={SAVE} />;

function All(p: ScreenProps) {
  const w = useWaste(p.findingsById, p.filters.window);
  const rows = ORDER.flatMap((u) => w.entries.filter((e) => e.unit === u).sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || a.title.localeCompare(b.title)));
  const why = (e: WasteEntry) => (!e.ran ? e.notRunLabel || "did not run" : e.unpriced ? "flagged, not priced in this export" : e.isFlagged ? "flagged, no figure of this kind" : "nothing flagged");
  return (
    <div>
      <Band text={`${fmtInt(rows.filter((e) => e.usd != null && e.usd > 0).length)} of ${fmtInt(rows.length)} priced checks flag an amount`} />
      <Take title="Every check that prices waste, saving or storage" of="a table two checks both name is counted once" />
      <CxTable ariaLabel="Every waste check" chart="Amount" cols={[{ label: "Check" }, { label: "Kind", width: "130px" }, { label: "Amount", num: true, width: "150px" }, { label: "Why no amount", width: "260px" }]}
        rows={rows.map((e) => ({ key: e.id, status: e.band, onOpen: open(e.id), cells: [e.title, <Kind key="k" kind={KIND[e.unit as Unit]} />, e.usd != null ? `${fmtMoney(e.usd, 0)}${e.unit === "month" ? " a month" : ""}` : <Dash />, e.usd != null ? "" : why(e)] }))} n={30} noun="checks"
        foot={<span><KindLegend kinds={["cut", "save"]} /></span>} />
    </div>
  );
}

const OWN_WORD: Record<string, string> = { saving: "possible saving", saving_month: "storage saving", spend: "spend", spend_month: "storage spend", context: "spend another check counts", change: "change" };
function Unpriced(p: ScreenProps) {
  const w = useWaste(p.findingsById, p.filters.window);
  if (!w.entries.length) return <><Band text="…" /><LoadingRows rows={4} /></>;
  const flagged = w.entries.filter((e) => e.ran && e.isFlagged && (e.unit == null || e.usd == null)).sort((a, b) => (a.band === "CRITICAL" ? 0 : 1) - (b.band === "CRITICAL" ? 0 : 1) || a.title.localeCompare(b.title));
  const notRun = w.entries.filter((e) => !e.ran);
  return (
    <div>
      <Band text={`${fmtInt(flagged.length)} checks flag something that is not added to the waste${notRun.length ? `; ${fmtInt(notRun.length)} did not run` : ""}`} />
      <Take title="Flagged, and not added to a total" of="left out of every total, never counted as $0" />
      <CxTable ariaLabel="Flagged, not priced" cols={[{ label: "Check" }, { label: "Status", width: "120px" }, { label: "Why it is not added" }]}
        rows={flagged.map((e) => ({ key: e.id, status: e.band, onOpen: open(e.id), cells: [e.title, <Status key="s" band={e.band} />, e.unit == null ? (e.ownMoney ? `${fmtMoney(e.ownMoney.usd, 0)}${e.ownMoney.perMonth ? " a month" : ""} of ${OWN_WORD[e.ownMoney.kind] || "spend"}; not waste by itself` : "it has no amount of its own") : e.unpriced ? "no price in this export" : "no figure of this kind on its flagged rows"] }))} n={30} noun="checks" empty="Nothing is flagged without an amount." />
      <Take level={3} title="Checks that did not run" of="not a clean result" />
      <CxTable ariaLabel="Checks that did not run" cols={[{ label: "Check" }, { label: "Why" }]} rows={notRun.map((e) => ({ key: e.id, onOpen: open(e.id), cells: [e.title, e.notRunLabel || "did not run"] }))} n={30} noun="checks" empty="Every waste check ran." />
    </div>
  );
}

function Method(p: ScreenProps) {
  const dates = datesOf(p.meta, p.filters.window), w = useWaste(p.findingsById, dates.days);
  const rows = (u: Unit) => w.entries.filter((e) => e.unit === u);
  return (
    <div>
      <Band text="Three kinds of money, each counted on its own" />
      <Take title="How the figures are counted" of={`${dates.days} days; flagged rows only; one price basis: ${dates.basis}`} />
      <table className="k-pl">
        <thead><tr><th>Kind</th><th>What it counts</th><th className="k-r">Checks that ran</th></tr></thead>
        <tbody>
          <tr><td><Kind kind="cut" /> waste</td><td>credits paid with nothing run for them: idle warehouses, failed statements, task runs that changed nothing</td><td className="k-r">{`${fmtInt(rows("waste").filter((e) => e.ran).length)} of ${fmtInt(rows("waste").length)}`}</td></tr>
          <tr><td><Kind kind="save" /> saving</td><td>what a change would cut, such as a smaller size; not waste, never added to it</td><td className="k-r">{`${fmtInt(rows("saving").filter((e) => e.ran).length)} of ${fmtInt(rows("saving").length)}`}</td></tr>
          <tr><td><Kind kind="save" /> storage</td><td>storage a change would free, per month; not added to the others</td><td className="k-r">{`${fmtInt(rows("month").filter((e) => e.ran).length)} of ${fmtInt(rows("month").length)}`}</td></tr>
        </tbody>
      </table>
      <ul className="k-sm k-methodlist">
        <li>A check that did not run has no figure: it reads – with its reason, and the total says how many ran.</li>
        <li>Spend that sits below a check's materiality floor is not counted, and the check page says so.</li>
        <li>A table or warehouse that two checks both name is counted once, at the larger amount.</li>
        <li>Partial today: {dates.partialDay ? `${fmtDayShort(dates.partialDay)} is in the window and partial` : "no partial day in this window"}.</li>
      </ul>
    </div>
  );
}

export const screen: Screen = {
  topic: "cost-waste",
  parts: [
    { key: "main", label: "Overview", View: Main },
    { key: "idle", label: "Compute idle", View: Idle }, { key: "storage", label: "Storage saving", View: Storage }, { key: "other", label: "Other checks", View: Other },
    { key: "all", label: "All checks", View: All },
    { key: "unpriced", label: "Flagged, not added", View: Unpriced },
    { key: "method", label: "How it is counted", View: Method },
  ],
  replaces: { "waste.priced": "main", "waste.unpriced": "unpriced", "waste.method": "method" },
};
