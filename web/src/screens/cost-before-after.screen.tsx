// web/src/screens/cost-before-after.screen.tsx -- Cost > Before & after. It starts from the size changes the export
// detected (sf_wh_resize_left_upsized) and sets the average day before each against the average day after, on whole days:
// the change day and today are in neither. Query speed is compared from sf_qry_daily_by_warehouse.
import { fmtDayShort, fmtInt, fmtMoney } from "../format";
import { ActionList, Btn, LoadingBars, LoadingRows, ObjectLink, Take } from "../components/kit";
import type { Action } from "../components/kit";
import { ChangeBars } from "../components/pics";
import { CxTable } from "../components/cx";
import { numOrZero } from "../components/hooks";
import { useFixes } from "../components/fixes";
import { DrawerBus } from "../components/drawer";
import { BasisFoot, Band, ChecksPart, Dash, Fact, Gone, PicTake, money, signed } from "./cost_kit";
import { beforeAfterHeadline, MOVE_MIN_USD } from "./headline";
import { datesOf, useAgg, useSpend, useSrc } from "./totals";
import { NO_PRICE_READING } from "../components/scope";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const CHECKS = ["sf_wh_resize_left_upsized", "sf_wh_state_daily", "sf_qry_daily_by_warehouse", "cost_daily_by_resource", "sf_task_duration_regression", "sf_task_cost"];
/** A side with fewer days than this is one odd day away from a different average. */
export const FEW_DAYS = 3;
/** A speed change under this share is not a change. */
export const SPEED_NOISE = 0.05;

export interface SizeChange {
  name: string; id: string; from: string; to: string; since: string; by: string | null; before: number | null; after: number | null; nb: number; na: number; faster: boolean | null; saving: number | null;
  /** The size change itself, from the credits a size draws: bigger when the ratio is over 1. Never taken from the cost that followed. */
  dir: "up" | "down" | null;
  /** Why before and after are missing: no price, or the warehouse is not in the daily check. */
  missing: string | null }
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);

/** One detected size change against the days around it. `usd` and `qry` are by day; days are YYYY-MM-DD. Pure, so it is tested. */
export function sizeChangeOf(r: Row, usd: Map<string, number> | null, qry: Map<string, { q: number; e: number }>, dayList: string[], partialDay: string | null): SizeChange | null {
  const m = /^(.*) \((\d+)\)$/.exec(String(r.warehouse || ""));
  const since = String(r.current_size_since || "").slice(0, 10);
  if (!since || !r.baseline_size) return null;
  const full = dayList.filter((d) => d !== partialDay);
  const b = full.filter((d) => d < since), a = full.filter((d) => d > since);
  const ba = usd && b.length ? mean(b.map((d) => usd.get(d) || 0)) : null, aa = usd && a.length ? mean(a.map((d) => usd.get(d) || 0)) : null;
  const ratio = r.size_credit_ratio == null ? null : Number(r.size_credit_ratio);
  const speed = (ds: string[]) => { let q = 0, e = 0; ds.forEach((d) => { const x = qry.get(d); if (x) { q += x.q; e += x.e; } }); return q > 0 ? e / q : null; };
  const sb = speed(b), sa = speed(a);
  return {
    name: m ? m[1] : String(r.warehouse), id: m ? m[2] : "", from: String(r.baseline_size), to: String(r.current_size), since, by: r.resized_by ? String(r.resized_by) : null,
    before: ba, after: aa, nb: b.length, na: a.length, faster: sb != null && sa != null && sb > 0 ? sa < sb * (1 - SPEED_NOISE) : null,
    saving: r.est_saving_usd_list_disc != null ? numOrZero(r.est_saving_usd_list_disc) : r.est_saving_usd_list != null ? numOrZero(r.est_saving_usd_list) : null,
    dir: ratio != null && Number.isFinite(ratio) && ratio !== 1 ? (ratio > 1 ? "up" : "down") : null, missing: usd ? null : "not in the daily check",
  };
}

function useChanges(p: ScreenProps) {
  const { filters, meta, findingsById: by } = p;
  const rz = useSrc("sf_wh_resize_left_upsized", filters, by);
  const wd = useAgg("sf_wh_state_daily", filters, by, ["warehouse_id", "usage_date"], "est_compute_usd_list");
  const qd = useAgg("sf_qry_daily_by_warehouse", filters, by, ["warehouse_id", "usage_date"], "queries", ["total_elapsed_s"]);
  const spend = useSpend(filters, meta, by), dates = datesOf(meta, filters.window);
  const loading = rz.loading || wd.loading || qd.loading || spend.loading;
  const dayList = spend.days ? spend.days.map((d) => d.day) : [];
  const usd = new Map<string, Map<string, number>>(), qry = new Map<string, Map<string, { q: number; e: number }>>();
  const daily = wd.groups && !wd.unpriced ? wd.groups : null;
  (daily || []).forEach((g) => { const id = String(g.key[0]); if (!usd.has(id)) usd.set(id, new Map()); usd.get(id)!.set(String(g.key[1]).slice(0, 10), numOrZero(g.value) * (1 - wd.disc)); });
  (qd.groups || []).forEach((g) => { const id = String(g.key[0]); if (!qry.has(id)) qry.set(id, new Map()); qry.get(id)!.set(String(g.key[1]).slice(0, 10), { q: numOrZero(g.value), e: numOrZero(g.also && g.also.total_elapsed_s) }); });
  // A day with no row is zero only inside the days the daily check covers; outside them it is unknown, not $0.
  const seen = (daily || []).map((g) => String(g.key[1]).slice(0, 10)).sort();
  const covered = seen.length ? dayList.filter((d) => d >= seen[0] && d <= seen[seen.length - 1]) : [];
  const list = (rz.rows || []).map((r) => {
    const id = (/\((\d+)\)$/.exec(String(r.warehouse || "")) || [])[1] || "";
    const c = sizeChangeOf(r, daily && usd.has(id) ? usd.get(id)! : null, qry.get(id) || new Map(), covered, dates.partialDay);
    if (c && wd.unpriced) c.missing = NO_PRICE_READING;
    return c;
  }).filter(Boolean) as SizeChange[];
  const moved = (c: SizeChange) => (c.before != null && c.after != null ? c.after - c.before : 0);
  list.sort((a, b) => Math.abs(moved(b)) - Math.abs(moved(a)) || a.name.localeCompare(b.name));
  const why = rz.why || (wd.why && !daily ? wd.why : null);
  return { loading, list, why, rz, wd, dates, dayList: covered, usd, moved, hasDaily: !!daily };
}

function Main(p: ScreenProps) {
  const c = useChanges(p), fixes = useFixes();
  if (c.loading) return <><Band text="…" /><LoadingBars /></>;
  const top = c.list.find((x) => x.before != null && x.after != null) || null;
  const h = beforeAfterHeadline({ name: top ? top.name : null, before: top ? top.before : null, after: top ? top.after : null, faster: top ? top.faster : null, changes: c.rz.rows ? c.list.length : null, dir: top ? top.dir : null, why: c.why });
  const rest = c.list.filter((x) => x !== top && x.before != null && x.after != null);
  const small = c.list.filter((x) => x.before != null && x.after != null && Math.abs(c.moved(x)) < 1).length;
  const word = (x: SizeChange) => (x.dir === "up" ? "made bigger" : x.dir === "down" ? "made smaller" : "resized");
  const rose = (x: SizeChange) => c.moved(x) >= MOVE_MIN_USD && c.moved(x) >= 0.2 * x.before!;
  const acts: Action[] = c.list.filter((x) => x.before != null && x.after != null && (rose(x) || (x.dir === "up" && (x.saving ?? 0) >= 100))).sort((a, b) => Number(rose(b)) - Number(rose(a)) || c.moved(b) - c.moved(a)).slice(0, 5).map((x) => ({
    key: x.id || x.name, effort: "30 min", kind: "save" as const,
    do: <>{x.dir === "up" ? "Check the size of warehouse " : "Check what raised the cost of warehouse "}<ObjectLink kind="warehouse" name={x.name} id={x.id || null} goTo={p.goTo} />{`: ${x.from} to ${x.to}`}</>,
    amount: x.saving != null ? `up to ${fmtMoney(x.saving, 0)}` : <Dash why="no price" />, basis: `check's own estimate, ${c.dates.days} days`,
    why: `${money(x.before)} to ${money(x.after)} a day since ${fmtDayShort(x.since)}${x.faster == null ? ", speed not compared" : x.faster ? ", queries faster" : ", queries no faster"}${rose(x) ? "" : "; the spend hardly moved, so the estimate is a worst case"}`,
    steps: [`Ask ${x.by || "the person who changed it (not recorded)"} why it was ${word(x)} on ${fmtDayShort(x.since)}.`, x.dir === "up" ? "Go back one size for a week and compare here." : "Look at what else changed on that day: a size change that lowers the credits a size draws does not explain a rise in cost."],
    acts: <Btn onClick={() => DrawerBus.open({ id: "sf_wh_resize_left_upsized", col: "warehouse", val: `${x.name} (${x.id})` } as any)}>Open the row</Btn>,
  }));
  const bars = c.list.filter((x) => x.before != null && x.after != null).slice(0, 7);
  return (
    <div className="k-mainp">
      <Band h={h} sub={top ? `average day before and after ${fmtDayShort(top.since)}; that day and today are in neither (${top.nb} days before, ${top.na} after)` : `${c.dates.days} days`}
        facts={<>
          <Fact k={rest[0] ? `Next: warehouse ${rest[0].name}` : "Next change"} v={rest[0] ? `${fmtMoney(rest[0].before!, rest[0].before! < 10 ? 2 : 0)} to ${fmtMoney(rest[0].after!, rest[0].after! < 10 ? 2 : 0)}` : <Dash why="no second change" />} n={rest[0] ? `a day since ${fmtDayShort(rest[0].since)}` : undefined} />
          <Fact k="Moved less than $1 a day" v={c.rz.rows ? `${fmtInt(small)} of ${fmtInt(c.list.length)}` : <Dash why={c.why} />} n="size changes with no real cost move" />
          <Fact k="Fixes marked as done" v={fixes == null ? "…" : fmtInt(fixes.length)} n={fixes && !fixes.length ? "no fix was marked yet" : "see the Fixes tab"} onClick={() => p.goTo({ tab: "cost-before-after", subtab: "fixes" })} />
        </>} />
      {!c.rz.rows ? <Gone title="Size changes are not shown" why={c.why} /> : !bars.length ? <Gone title="Nothing to set before against after" why={c.hasDaily ? "no size change has whole days on both sides" : c.wd.why} /> : (
        <section className="k-sec">
          <PicTake title={top ? `${top.name} costs ${fmtMoney(top.after!, 0)} a day since it was ${word(top)}, against ${fmtMoney(top.before!, 0)} before` : "Cost a day, before and after each size change"} of="compute per average whole day, metered at your effective rate" />
          <ChangeBars rows={bars.map((x, i) => ({ key: x.id || x.name, name: `${x.name}: ${x.from} to ${x.to}, ${fmtDayShort(x.since)}`, before: x.before, now: x.after, hot: i === 0 }))} fmt={(v) => fmtMoney(v, v < 10 ? 2 : 0)} words={["before the change", "after"]} label="Compute per day, before and after each size change" />
          {c.list.some((x) => Math.min(x.nb, x.na) < FEW_DAYS) && <p className="k-xs k-mut k-basisfoot">{`A side with fewer than ${FEW_DAYS} whole days is marked in the list under Sizes changed.`}</p>}
        </section>
      )}
      <section className="k-sec">
        <ActionList actions={acts} rule="the larger rise a day first." worth="Worth" dataTo={c.dates.asOf} empty="No size change raised the cost a day by 20% or more." go={<button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "fix-first" })}>All fixes</button>} />
      </section>
      <BasisFoot basis={c.dates.basis} partial={c.dates.partialDay ? fmtDayShort(c.dates.partialDay) : null} />
    </div>
  );
}

/** The warehouse by day, the change day marked, the average of each side as a dashed line. */
function DayBefore({ x, usd, days, partial }: { x: SizeChange; usd: Map<string, number>; days: string[]; partial: string | null }) {
  const W = 1312, H = 190, X0 = 50, B = 150, vals = days.map((d) => usd.get(d) || 0), max = Math.max(1, ...vals), sc = (B - 30) / max, st = (W - X0 - 10) / Math.max(1, days.length), bw = Math.max(2, st - 4);
  const at = days.indexOf(x.since), xc = X0 + at * st + bw / 2;
  const line = (v: number | null, a: number, b: number) => (v == null || b <= a ? null : <line x1={X0 + a * st} x2={X0 + b * st} y1={B - v * sc} y2={B - v * sc} className="k-s-ink k-dash" strokeWidth={1.5}><title>{`average ${fmtMoney(v, 2)} a day`}</title></line>);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${x.name} compute per day: ${money(x.before)} before ${fmtDayShort(x.since)}, ${money(x.after)} after`}>
      {days.map((d, i) => <rect key={d} x={X0 + i * st} y={B - vals[i] * sc} width={bw} height={Math.max(vals[i] > 0 ? 1 : 0, vals[i] * sc)} className={d === partial ? "k-f-d3" : d === x.since ? "k-f-acc" : "k-f-d2"}><title>{`${fmtDayShort(d)}: ${fmtMoney(vals[i], 2)}${d === partial ? ", partial" : ""}`}</title></rect>)}
      {at >= 0 && <line x1={xc} x2={xc} y1={8} y2={B} className="k-s-acc" strokeWidth={1.5} />}
      {at >= 0 && <text x={xc + 6} y={20} className="k-t12 k-tw">{`${fmtDayShort(x.since)}: ${x.from} to ${x.to}`}</text>}
      {at >= 0 && line(x.before, 0, at)}{at >= 0 && line(x.after, at + 1, days.length - (partial === days[days.length - 1] ? 1 : 0))}
      <line x1={X0} x2={W - 10} y1={B + 0.5} y2={B + 0.5} className="k-s-ink" />
      <text x={0} y={B - max * sc + 4} className="k-t12 k-t2">{fmtMoney(max, 0)}</text>
      <text x={X0} y={B + 17} className="k-t12 k-t2">{fmtDayShort(days[0])}</text><text x={W - 10} y={B + 17} className="k-t12 k-t2 k-end">{fmtDayShort(days[days.length - 1])}</text>
    </svg>
  );
}

function Day(p: ScreenProps) {
  const c = useChanges(p);
  if (c.loading) return <><Band text="…" /><LoadingBars /></>;
  const top = c.list.find((x) => x.before != null && x.after != null);
  if (!top) return <><Band text="No size change to draw" /><Gone title="Nothing to draw" why={c.why || "no size change has whole days on both sides"} /></>;
  return (
    <div>
      <Band text={`Warehouse ${top.name} by day, around ${fmtDayShort(top.since)}`} />
      <Take title={`${money(top.before)} a day before, ${money(top.after)} after`} of="compute per day; accent: the day the size changed, in neither average; dashed: the average of each side" />
      <DayBefore x={top} usd={c.usd.get(top.id) || new Map()} days={c.dayList} partial={c.dates.partialDay} />
    </div>
  );
}

function Sizes(p: ScreenProps) {
  const c = useChanges(p);
  if (c.loading) return <><Band text="…" /><LoadingRows rows={5} /></>;
  if (!c.rz.rows) return <><Band text="Size changes are not shown" /><Gone title="No size changes to list" why={c.why} /></>;
  return (
    <div>
      <Band text={`${fmtInt(c.list.length)} size changes were detected in this period`} />
      <Take title="Every size change, with the average day on each side" of="a warehouse whose change left fewer than 3 whole days on one side is marked: one odd day moves such an average" />
      <CxTable ariaLabel="Size changes" cols={[{ label: "Warehouse" }, { label: "Size" }, { label: "Changed", num: true }, { label: "Before, a day", num: true }, { label: "After, a day", num: true }, { label: "Move", num: true }, { label: "Queries" }]}
        rows={c.list.map((x) => ({ key: `${x.id}|${x.since}`, onOpen: () => DrawerBus.open({ id: "sf_wh_resize_left_upsized", col: "warehouse", val: `${x.name} (${x.id})` } as any),
          cells: [<span key="n">{x.name}{x.id && <span className="k-xs k-mut">{` (${x.id})`}</span>}</span>, `${x.from} to ${x.to}`, fmtDayShort(x.since), x.before == null ? <Dash why={x.missing || "no day before"} /> : `${fmtMoney(x.before, 2)}${x.nb < FEW_DAYS ? ` (${x.nb} d)` : ""}`,
            x.after == null ? <Dash why={x.missing || "no day after"} /> : `${fmtMoney(x.after, 2)}${x.na < FEW_DAYS ? ` (${x.na} d)` : ""}`, x.before != null && x.after != null ? signed(x.after - x.before) : <Dash />, x.faster == null ? "speed not compared" : x.faster ? "faster" : "no faster"] }))} n={30} noun="changes" />
    </div>
  );
}

function Fixes(p: ScreenProps) {
  const fixes = useFixes(), spend = useSpend(p.filters, p.meta, p.findingsById);
  if (fixes == null || spend.loading) return <><Band text="…" /><LoadingRows rows={4} /></>;
  const day = (d: string) => (spend.days || []).filter((x) => x.day !== spend.partialDay);
  const avg = (d: string, side: "b" | "a") => { const v = day(d).filter((x) => (side === "b" ? x.day < d : x.day > d)).map((x) => x.value); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  return (
    <div>
      <Band text={fixes.length ? `${fmtInt(fixes.length)} ${fixes.length === 1 ? "fix was" : "fixes were"} marked as done` : "No fix was marked as done yet"} />
      <Take title="Fixes marked as done, with the account's spend a day on each side" of="the whole account, not only the fix: other work moves it too" />
      <CxTable ariaLabel="Fixes marked done" cols={[{ label: "Fix" }, { label: "Object" }, { label: "Done on", num: true }, { label: "Account, a day before", num: true }, { label: "Account, a day after", num: true }]}
        rows={fixes.map((f) => ({ key: f.id, cells: [f.title || f.check_id, f.object || "", fmtDayShort(f.done_on), spend.days ? money(avg(f.done_on, "b"), "no day before") : <Dash why={spend.total.why} />, spend.days ? money(avg(f.done_on, "a"), "no day after") : <Dash />] }))}
        empty="Mark a fix as done on its check page, and it is listed here." noun="fixes" />
    </div>
  );
}

export const screen: Screen = {
  topic: "cost-before-after",
  parts: [
    { key: "main", label: "Overview", View: Main },
    { key: "day", label: "By day", View: Day },
    { key: "size", label: "Sizes changed", View: Sizes },
    { key: "fixes", label: "Fixes", View: Fixes },
    { key: "checks", label: "Checks", View: (p) => <ChecksPart ids={CHECKS} p={p} /> },
  ],
  replaces: { "cost.before": "main" },
};
