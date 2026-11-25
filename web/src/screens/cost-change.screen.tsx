// web/src/screens/cost-change.screen.tsx -- Cost > Spend & change. Main tab: the headline, three facts, one picture (what
// raised spend) and at most five actions; the rest is in the sub-tabs. Every figure comes from screens/totals.ts.
import { fmtDayShort, fmtInt, fmtMoney } from "../format";
import { ActionList, Btn, Gap, Take } from "../components/kit";
import type { Action } from "../components/kit";
import { ChangeBars } from "../components/pics";
import { CxTable } from "../components/cx";
import { LoadingBars, LoadingRows } from "../components/kit";
import { DrawerBus } from "../components/drawer";
import { MonthChart, serviceWords } from "../tabs/tab_cost";
import { buildMonthBars } from "../components/hooks";
import { isUnpricedAgg } from "../components/scope";
import { useDims, warehouseName } from "../components/hooks";
import { BasisFoot, Band, ChecksPart, CheckLink, CutNote, Dash, Fact, Gone, PicTake, money, share, signed } from "./cost_kit";
import { contractItemOf } from "./contract_item";
import { dateAction } from "./today_actions";
import { DayMarks, insideOf, marksOf } from "./cost_days";
import type { Mark } from "./cost_days";
import { changeHeadline } from "./headline";
import { useAgg, useChange, useContract, useForecast, useLimits, useSpend, useSrc, datesOf } from "./totals";
import type { SpendT, ChangeT } from "./totals";
import { Rows, Section } from "./topic_kit";
import { SubSummary } from "./sub_summary";
import type { Screen, ScreenProps } from "./registry";

const CHECKS = ["cost_daily_spikes", "sf_cost_anomalies_vs_spikes", "cost_period_over_period", "cost_by_hour_of_day", "sf_cost_month_end_forecast",
  "cost_dollarized_by_service_day", "cost_monthly_actuals", "cost_daily_by_resource", "cost_chargeback_by_service", "sf_cost_cloud_services_billed",
  "sf_cost_cloud_services_drivers", "sf_cost_data_transfer_egress", "cost_chargeback_by_warehouse", "sf_query_shape_names"];
/** A service that moves less than this share of the rise has no action of its own. */
const ACT_SHARE = 0.05, ACT_MIN_USD = 100;

const open = (id: string, col?: string, val?: string) => () => DrawerBus.open({ id, col, val } as any);

function useActions(p: ScreenProps, change: ChangeT, spikes: ReturnType<typeof useSrc>): Action[] {
  const ct = useContract(p.filters, p.findingsById), fc = useForecast(p.filters, p.findingsById), dates = datesOf(p.meta, p.filters.window);
  const out: Action[] = [];
  const ci = contractItemOf(ct);
  if (ci) out.push(dateAction(ci, ct, p.goTo));
  change.risers.filter((g) => g.delta >= ACT_MIN_USD && change.rise > 0 && g.delta / change.rise >= ACT_SHARE).slice(0, 3).forEach((g, i) => out.push({
    key: `riser${i}`, group: "Money", do: `Find what raised ${serviceWords(g.svc)}`, kind: "ask", amount: signed(g.delta), basis: `against the ${dates.days} days before`, effort: "1 meeting",
    why: `${share((100 * g.delta) / change.rise)} of the rises: ${fmtMoney(g.prev, 0)} to ${fmtMoney(g.cur, 0)}`,
    steps: ["Open the rows of this service in the check and read which part moved.", "Ask who owns the work behind it. The export does not record an owner for a billing line."],
    acts: <Btn onClick={open("cost_period_over_period", "billing_origin_product", g.svc)}>Open the rows</Btn>,
  }));
  const spike = spikes.rows ? spikes.rows.filter((r) => r.status === "CRITICAL" || r.status === "WARN").sort((a, b) => (Number(b.est_day_usd_list) - Number(b.est_baseline_usd_list)) - (Number(a.est_day_usd_list) - Number(a.est_baseline_usd_list)))[0] : null;
  if (spike) {
    const above = (Number(spike.est_day_usd_list_disc ?? spike.est_day_usd_list) - Number(spike.est_baseline_usd_list_disc ?? spike.est_baseline_usd_list));
    out.push({
      key: "spike", group: "Money", do: `Look at ${serviceWords(spike.billing_origin_product)} on ${fmtDayShort(String(spike.usage_date).slice(0, 10))}`, kind: "ask", amount: signed(above), basis: "above its baseline, that day only", effort: "1 meeting",
      why: `${fmtMoney(Number(spike.est_day_usd_list_disc ?? spike.est_day_usd_list), 0)} that day, ${spike.spike_ratio_actual != null ? `${Number(spike.spike_ratio_actual).toFixed(1)} times ` : ""}its baseline`,
      steps: ["Open Day by day: the marked day lists what is inside where the export records it.", "Ask about the work of that day. It is spent once, not a saving."],
      acts: <Btn onClick={() => p.goTo({ tab: "cost-change", subtab: "day" })}>Open Day by day</Btn>,
    });
  }
  const budgetUnset = p.findingsById["sf_cost_month_end_forecast"] && fc.projected.value != null && fc.lastMonth != null && fc.perDayVsLastPct != null && fc.perDayVsLastPct >= 15;
  if (budgetUnset) {
    out.push({
      key: "budget", group: "Money", do: `Set a budget for ${dates.month || "this month"}`, kind: "ask", amount: fmtMoney(fc.projected.value!, 0), basis: "month-end projection, a figure to explain", effort: "15 min",
      why: `heads for ${fmtMoney(fc.projected.value!, 0)} against ${fmtMoney(fc.lastMonth!, 0)} last month: ${Math.round(fc.perDayVsLastPct!)}% more per day`,
      steps: ["Agree a monthly figure with the owner of the account.", "Set it as a budget so Snowflake notifies before the month ends."],
    });
  }
  return out;
}

function RisePicture({ change, spend, goTo }: { change: ChangeT; spend: SpendT; goTo: ScreenProps["goTo"] }) {
  const mv = change.movers;
  if (!mv) return null;
  const sorted = [...mv.all].filter((g) => Math.max(g.cur, g.prev) >= 0.5).sort((a, b) => Math.max(b.cur, b.prev) - Math.max(a.cur, a.prev) || a.svc.localeCompare(b.svc));
  const n = sorted.length <= 10 ? 10 : 9, shown = sorted.slice(0, n), rest = sorted.slice(n), most = [...sorted].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0], riser = [...sorted].sort((a, b) => b.delta - a.delta)[0];
  const rows = shown.map((g) => ({ key: g.svc, name: <CheckLink id="cost_period_over_period" col="billing_origin_product" val={g.svc}>{serviceWords(g.svc)}</CheckLink>, before: g.prev, now: g.cur, hot: g === most }));
  if (rest.length) rows.push({ key: "rest", name: <span>{`${fmtInt(rest.length)} smaller ${rest.length === 1 ? "service" : "services"}`}</span>, before: rest.reduce((a, g) => a + g.prev, 0), now: rest.reduce((a, g) => a + g.cur, 0), hot: false });
  const today = spend.partialDay && spend.service ? [...spend.service].map(([k, d]) => ({ k, v: d.get(spend.partialDay!) || 0 })).filter((x) => x.v >= 0.5).sort((a, b) => b.v - a.v) : [];
  const top = shown[0];
  const title = top ? `${serviceWords(top.svc)} is ${mv.cur > 0 ? Math.round(100 * top.cur / mv.cur) : 0}% of the spend: ${fmtMoney(top.cur, 0)}, ${signed(top.delta)}${riser && riser !== top && riser.delta >= 0.5 ? `; the largest rise is ${serviceWords(riser.svc)}, ${signed(riser.delta)}` : ""}` : `Spend ${mv.delta >= 0 ? "rose" : "fell"} by ${fmtMoney(Math.abs(mv.delta), 0)}`;
  return (
    <section className="k-sec">
      <PicTake title={title} of={`${fmtMoney(mv.prev, 0)} to ${fmtMoney(mv.cur, 0)}, metered at your effective rate`} go={<button type="button" className="k-textlink" onClick={() => goTo({ tab: "cost-change", subtab: "why" })}>All services</button>} />
      <ChangeBars rows={rows} fmt={(v) => fmtMoney(v, 0)} words={["before", "now"]} label="Spend per service, before and now" />
      {today.length > 0 && <p className="k-sm k-mut">{`Full days only. Today so far (${fmtDayShort(spend.partialDay!)}), left out on both sides: ${fmtMoney(today.reduce((a, x) => a + x.v, 0), 0)}, most of it ${today.slice(0, 2).map((x) => `${serviceWords(x.k)} ${fmtMoney(x.v, 0)}`).join(" and ")}.`}</p>}
    </section>
  );
}

function Main(p: ScreenProps) {
  const { filters, meta, findingsById: by } = p;
  const spend = useSpend(filters, meta, by), change = useChange(filters, by, meta), fc = useForecast(filters, by), ct = useContract(filters, by), lim = useLimits(filters, by);
  const spikes = useSrc("cost_daily_spikes", filters, by);
  const acts = useActions(p, change, spikes);
  const dates = datesOf(meta, filters.window);
  const loading = spend.loading || change.loading;
  const top = change.risers[0];
  const h = loading ? null : changeHeadline({ spend: spend.total.value, why: spend.total.why, pct: change.pct, delta: change.delta.value, noEarlier: change.noEarlier, changeWhy: change.why, rise: change.rise, days: dates.days, top: top ? { name: serviceWords(top.svc), delta: top.delta } : null });
  const facts = (
    <>
      <Fact k={`${dates.month || "Month"} forecast`} scope="acct" v={fc.projected.loading ? "…" : money(fc.projected.value, fc.projected.why)}
        n={fc.monthToDate != null ? `so far ${fmtMoney(fc.monthToDate, 0)}${fc.lastMonth != null ? `; last month ${fmtMoney(fc.lastMonth, 0)}` : ""}` : fc.projected.why || undefined} />
      <Fact k="Contract runs out" scope="org" onClick={() => p.goTo({ tab: "cost-contract" })}
        v={ct.state === "exhausted" ? "balance used up" : ct.state === "runs_out" && ct.depletion ? `about ${fmtDayShort(ct.depletion)}` : ct.runwayDays.loading ? "…" : ct.state === "lasts" ? "not before its end" : ct.state === "no_end" ? "no end date recorded" : <Dash why={ct.runwayDays.why} />}
        n={ct.state === "exhausted" ? "usage bills on demand" : ct.short.value != null ? `${ct.usd ? fmtMoney(ct.short.value, 0) : `${fmtInt(Math.round(ct.short.value))} ${ct.currency}`} short at the end date` : ct.endDate ? `ends ${fmtDayShort(ct.endDate)}` : undefined} />
      <Fact k="Nothing stops" scope="acct" onClick={() => p.goTo({ tab: "cost-contract", subtab: "stop" })}
        v={lim.noStop.n != null ? `${fmtInt(lim.noStop.n)} of ${fmtInt(lim.noStop.of || 0)} warehouses` : lim.noStop.usd.loading ? "…" : <Dash why={lim.noStop.usd.why} />}
        n={[lim.noStop.usd.value != null ? `${fmtMoney(lim.noStop.usd.value, 0)} of spend, ${dates.days} days` : null, lim.noStop.hidden ? `${fmtInt(lim.noStop.hidden)} not visible to this role` : null].filter(Boolean).join("; ") || undefined} />
    </>
  );
  return (
    <div className="k-mainp">
      <Band h={h} text={loading ? "…" : undefined} facts={facts} sub={`${dates.first ? `${fmtDayShort(dates.first)} to ${fmtDayShort(dates.dataThrough)}` : "The window"}${dates.partialDay ? `, and today (${fmtDayShort(dates.partialDay)}), partial` : ""}`} />
      {loading ? <LoadingBars /> : change.movers ? <RisePicture change={change} spend={spend} goTo={p.goTo} /> : <Gone title="What raised spend is not shown" why={change.delta.why} />}
      <SubSummary p={p} topic="cost-change" />
      <section className="k-sec">
        <ActionList actions={acts} rule="dates first, then the largest amount." worth="Worth" groups={{ Dates: "days left, counted from the data cut-off", Money: `dollars, ${dates.days} days, this account` }}
          go={<button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "fix-first" })}>All fixes</button>} dataTo={dates.asOf} />
      </section>
      <BasisFoot basis={dates.basis} partial={dates.partialDay ? fmtDayShort(dates.partialDay) : null} cut={spend.cutAt != null ? `Spend is cut at ${fmtInt(spend.cutAt)} rows by the export, a lower bound` : null} />
    </div>
  );
}

// ─────────── What raised it: every service, before and now
function Why(p: ScreenProps) {
  const change = useChange(p.filters, p.findingsById, p.meta), dates = datesOf(p.meta, p.filters.window);
  const mv = change.movers;
  const split = useSrc("cost_chargeback_by_service", p.filters, p.findingsById);
  if (change.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  const all = mv ? [...mv.all].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.svc.localeCompare(b.svc)) : [];
  return (
    <div>
      <Band text={mv ? `${fmtInt(all.filter((g) => g.delta > 0).length)} services rose and ${fmtInt(all.filter((g) => g.delta < 0).length)} fell; the net is ${signed(mv.delta)}` : "What raised spend is not shown"} />
      {!mv ? <Gone title="No change to show" why={change.delta.why} /> : (
        <>
          <Take title={`Every service, against the ${dates.days} days before`} />
          <CxTable ariaLabel="Spend per service, before and now" chart="Now" cols={[{ label: "Service" }, { label: "Before", num: true }, { label: "Now", num: true }, { label: "Change", num: true }]}
            rows={all.map((g) => ({ key: g.svc, onOpen: open("cost_period_over_period", "billing_origin_product", g.svc), cells: [serviceWords(g.svc), fmtMoney(g.prev, 0), fmtMoney(g.cur, 0), signed(g.delta)] }))}
            foot={<span>{`${fmtInt(all.length)} services · before ${fmtMoney(mv.prev, 0)} · now ${fmtMoney(mv.cur, 0)} · change ${signed(mv.delta)}`}</span>} />
          {(split.rows || []).some((r) => r.change_from_use_usd_list != null) && <Section title="More use, or a dearer unit" of="use: more or less of it, at the price before; price: the rest">
            <Rows p={p} s={split} sort="change_usd_list" noun="services" keyCol="billing_origin_product" cols={[{ k: "billing_origin_product", label: "Service", value: (r) => serviceWords(String(r.billing_origin_product)), render: (r) => serviceWords(String(r.billing_origin_product)) }, { k: "change_usd_list", label: "Change" }, { k: "change_from_use_usd_list", label: "From use" }, { k: "change_from_price_usd_list", label: "From price" }, { k: "prev_usage_quantity", label: "Quantity before" }, { k: "usage_quantity", label: "Now" }, { k: "usage_unit", label: "Unit" }]} />
          </Section>}
        </>
      )}
    </div>
  );
}

// ─────────── Day by day
function Day(p: ScreenProps) {
  const { filters, meta, findingsById: by } = p;
  const spend = useSpend(filters, meta, by);
  const wh = useAgg("cost_daily_by_resource", filters, by, ["resource_type", "warehouse_name", "usage_date"], "usd_list");
  const shapes = useSrc("sf_query_shape_names", filters, by);
  const dates = datesOf(meta, filters.window);
  if (spend.loading) return <><Band text="…" /><LoadingBars /></>;
  if (!spend.days) return <><Band text="Spend per day is not shown" /><Gone title="No days to draw" why={spend.total.why} /></>;
  const marks = marksOf(spend.service, spend.days.map((d) => d.day), spend.partialDay);
  const whDay = new Map<string, Map<string, number>>();
  (wh.groups || []).filter((g) => g.key[0] === "warehouse" && g.key[1]).forEach((g) => {
    const n = String(g.key[1]);
    if (!whDay.has(n)) whDay.set(n, new Map());
    whDay.get(n)!.set(String(g.key[2]).slice(0, 10), Number(g.value) * (1 - wh.disc));
  });
  const biggest = marks[0];
  const title = marks.length ? `${fmtInt(new Set(marks.map((m) => m.day)).size)} ${new Set(marks.map((m) => m.day)).size === 1 ? "day stands" : "days stand"} out, the largest ${serviceWords(biggest.service)} on ${fmtDayShort(biggest.day)}: ${fmtMoney(biggest.value, 0)}, typical ${fmtMoney(biggest.typical, 0)}` : "No day stands out from its own typical day";
  const row = (m: Mark) => {
    const ins = insideOf(m, whDay.size ? whDay : null, shapes.rows);
    const named = ins.pattern;
    return {
      key: `${m.day}|${m.service}`, cells: [fmtDayShort(m.day), serviceWords(m.service), fmtMoney(m.value, 0), fmtMoney(m.typical, 0),
        ins.warehouse ? <span>{`warehouse ${ins.warehouse.name} ${fmtMoney(ins.warehouse.value, 0)}, typical ${fmtMoney(ins.warehouse.typical, 0)}`}{named ? <>; in it one query pattern, 1 day only: <b>{fmtMoney(named.usd, 0)}</b>{`, ${fmtInt(named.runs)} ${named.type} runs`}{named.name ? <>, <span className="k-mono">{named.name}</span></> : null}</> : null}</span>
          : <Gap why="The export holds this billing line per day, not what is inside it">billing line only</Gap>,
        ins.pattern ? ins.pattern.how : ins.warehouse ? "query cost leaves out idle time" : "not recorded per day"],
    };
  };
  return (
    <div>
      <Band text={marks.length ? `${fmtInt(marks.length)} marked ${marks.length === 1 ? "line" : "lines"} on ${fmtInt(new Set(marks.map((m) => m.day)).size)} days` : "No day is far above its own typical day"} sub={`${dates.first ? fmtDayShort(dates.first) : ""} to ${fmtDayShort(dates.partialDay || dates.dataThrough)}`} />
      <Take title={title} of="gold: far above its own typical day" />
      <DayMarks days={spend.days} marks={marks} partialDay={spend.partialDay} />
      {marks.length > 0 && (
        <>
          <Take level={3} title="What is behind each marked day" />
          <CxTable ariaLabel="Marked days" cols={[{ label: "Day", width: "70px" }, { label: "Billing line", width: "150px" }, { label: "That day", num: true, width: "90px" }, { label: "Its typical day", num: true, width: "110px" }, { label: "What is inside" }, { label: "Where the name comes from", width: "230px" }]} rows={marks.map(row)} n={12} noun="marks" />
        </>
      )}
      <CutNote s={shapes} />
    </div>
  );
}

// ─────────── By warehouse
function ByWarehouse(p: ScreenProps) {
  const s = useSrc("cost_chargeback_by_warehouse", p.filters, p.findingsById), dims = useDims(), dates = datesOf(p.meta, p.filters.window);
  if (s.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  if (!s.rows) return <><Band text="Spend per warehouse is not shown" /><Gone title="No warehouses to list" why={s.why} /></>;
  const keep = 1 - s.disc;
  const rows = s.rows.map((r) => {
    const id = String(r.warehouse_id ?? "");
    const name = r.is_other ? `${fmtInt(r.pooled_count || 0)} other warehouses` : id === "0" ? "cloud services, no warehouse" : `${warehouseName(dims, id)} (${id})`;
    return { r, name, now: r.usd_list == null ? null : Number(r.usd_list) * keep, before: r.prev_usd_list == null ? null : Number(r.prev_usd_list) * keep, change: r.change_usd_list == null ? null : Number(r.change_usd_list) * keep };
  }).sort((a, b) => Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0) || a.name.localeCompare(b.name));
  const top = rows.find((x) => x.change != null && x.change > 0);
  const totalChange = rows.reduce((a, x) => a + (x.change ?? 0), 0);
  return (
    <div>
      <Band text={top ? `${top.name} moved most: ${signed(top.change!)} of ${signed(totalChange)}` : "No warehouse rose"} />
      <Take title={`Billed spend per warehouse, against the ${dates.days} days before`} of="billed spend includes idle time; a warehouse's own compute is on its page" />
      <CxTable ariaLabel="Spend per warehouse" chart="Now" cols={[{ label: "Warehouse" }, { label: "Before", num: true }, { label: "Now", num: true }, { label: "Change", num: true }]}
        rows={rows.map((x) => ({ key: `${x.r.account_id}|${x.r.warehouse_id}|${x.name}`, onOpen: x.r.is_other ? null : open("cost_chargeback_by_warehouse", "warehouse_id", String(x.r.warehouse_id)),
          cells: [x.name, x.before == null ? <Dash why="no earlier period" /> : fmtMoney(x.before, 0), x.now == null ? <Dash why="not priced" /> : fmtMoney(x.now, 0), x.change == null ? <Dash /> : signed(x.change)] }))}
        n={20} noun="warehouses" foot={<span>{`${fmtInt(rows.length)} rows · change ${signed(totalChange)}`}</span>} />
      <CutNote s={s} />
    </div>
  );
}

// ─────────── Month end
function Month(p: ScreenProps) {
  const filters = p.filters, byId = p.findingsById;
  const m = useAgg("cost_monthly_actuals", filters, byId, ["month_start", "partial_reason"], "net_list_cost_usd");
  const fc = useForecast(filters, byId), dates = datesOf(p.meta, filters.window);
  if (m.loading || fc.projected.loading) return <><Band text="…" /><LoadingBars /></>;
  const months = m.groups && !isUnpricedAgg(m.data) ? buildMonthBars(m.groups, m.disc, 13) : null;
  const last = months ? [...months].reverse().find((x) => !x.partial) : null;
  return (
    <div>
      <Band text={fc.projected.value != null ? `${dates.month || "This month"} will end near ${fmtMoney(fc.projected.value, 0)}${last ? `, against ${fmtMoney(last.total, 0)} in ${last.label}` : ""}` : "The month-end forecast is not shown"} />
      <Take title="Calendar months, and this month so far" of="this month is partial" />
      {months && months.length ? <MonthChart months={months} /> : <Gone title="No months to draw" why={m.why} />}
      <Take level={3} title="How the forecast is made" of="so far plus the pace of the last days; a projection, not spend" />
      {fc.projected.value == null ? <Gone title="No forecast" why={fc.projected.why} /> : (
        <table className="k-pl k-narrow"><tbody>
          <tr><td>So far this month</td><td className="k-r"><b>{money(fc.monthToDate)}</b></td></tr>
          <tr><td>Month end at the recent pace</td><td className="k-r"><b>{money(fc.projected.value)}</b></td></tr>
          <tr><td>Last month</td><td className="k-r"><b>{money(fc.lastMonth)}</b></td></tr>
          <tr><td>Per day against last month</td><td className="k-r"><b>{fc.perDayVsLastPct == null ? <Dash /> : `${fc.perDayVsLastPct >= 0 ? "+" : "−"}${Math.round(Math.abs(fc.perDayVsLastPct))}%`}</b></td></tr>
        </tbody></table>
      )}
    </div>
  );
}

export const screen: Screen = {
  topic: "cost-change",
  parts: [
    { key: "main", label: "Overview", View: Main },
    { key: "why", label: "What raised it", View: Why },
    { key: "day", label: "Day by day", View: Day },
    { key: "wh", label: "By warehouse", View: ByWarehouse },
    { key: "month", label: "Month end", View: Month },
    { key: "checks", label: "Checks", View: (p) => <ChecksPart ids={CHECKS} p={p} /> },
  ],
  replaces: { "cost.summary": "main", "cost.trend": "main", "cost.service": "why" },
};
