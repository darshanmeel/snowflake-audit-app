// web/src/screens/cost-contract.screen.tsx -- Cost > Contract & limits. Main tab: when the contract runs out, one picture
// (the balance against the days to the end date) and the limits to set. Sub-tabs: what nothing stops, monitors on pace,
// invoice against metered, rates, budgets and parameters.
import { fmtDayShort, fmtInt, fmtMoney } from "../format";
import { ActionList, Btn, Gap, LoadingBars, LoadingRows, Take } from "../components/kit";
import type { Action } from "../components/kit";
import { CxTable } from "../components/cx";
import { numOrZero } from "../components/hooks";
import { DrawerBus } from "../components/drawer";
import { BasisFoot, Band, ChecksPart, CutNote, Dash, Fact, Gone, days, money } from "./cost_kit";
import { contractHeadline } from "./headline";
import { datesOf, useContract, useLimits, useSrc } from "./totals";
import type { ContractT } from "./totals";
import type { Screen, ScreenProps } from "./registry";

const CHECKS = ["sf_cost_contract_balance_burn", "sf_cost_resource_monitor_coverage", "sf_cost_resource_monitor_projection", "sf_acct_budgets", "sf_acct_parameters_posture", "sf_cost_invoice_vs_metered", "sf_cost_rate_sheet"];
const open = (id: string, col?: string, val?: string) => () => DrawerBus.open({ id, col, val } as any);
const cur = (c: ContractT, v: number | null) => (v == null ? null : c.usd ? fmtMoney(v, 0) : `${fmtInt(Math.round(v))} ${c.currency}`);

/** The balance against the days to the contract end: the part the balance covers, and the part it does not. */
export function Runway({ c, from }: { c: ContractT; from: string | null }) {
  const run = c.runwayDays.value, end = c.daysToEnd.value;
  if (run == null || end == null) return null;
  const W = 1312, X0 = 0, X1 = W - 8, scale = (d: number) => X0 + ((X1 - X0) * Math.min(d, Math.max(end, run))) / Math.max(end, run, 1);
  const short = run < end;
  return (
    <svg viewBox={`0 0 ${W} 96`} width="100%" role="img" aria-label={`The balance lasts ${days(run)} days; the contract ends in ${days(end)} days`}>
      <rect x={X0} y={30} width={scale(Math.min(run, end)) - X0} height={26} className="k-f-d1"><title>{`covered: ${days(Math.min(run, end))} days at the recent burn`}</title></rect>
      {short && <rect x={scale(run)} y={30} width={scale(end) - scale(run)} height={26} className="k-f-crit"><title>{`${days(end - run)} days with no balance left`}</title></rect>}
      {!short && run > end && <rect x={scale(end)} y={30} width={scale(run) - scale(end)} height={26} className="k-f-d3"><title>balance left after the end date</title></rect>}
      <line x1={scale(end)} x2={scale(end)} y1={22} y2={64} className="k-s-ink" strokeWidth={2} />
      <text x={X0} y={78} className="k-t12 k-t2">{from ? `${fmtDayShort(from)}, data cut-off` : "data cut-off"}</text>
      <text x={scale(Math.min(run, end))} y={18} className={`k-t12 k-tw ${run > end * 0.8 ? "k-end" : ""}`}>{`balance lasts ${days(run)} days${c.depletion ? `, to ${fmtDayShort(c.depletion)}` : ""}`}</text>
      <text x={scale(end)} y={78} className="k-t12 k-tw k-end">{`contract ends in ${days(end)} days${c.endDate ? `, ${fmtDayShort(c.endDate)}` : ""}`}</text>
    </svg>
  );
}

function Main(p: ScreenProps) {
  const { filters, meta, findingsById: by } = p;
  const ct = useContract(filters, by), lim = useLimits(filters, by), dates = datesOf(meta, filters.window), proj = useSrc("sf_cost_resource_monitor_projection", filters, by);
  const loading = ct.runwayDays.loading || lim.noStop.usd.loading;
  const h = loading ? null : contractHeadline({
    currency: ct.currency, runwayDays: ct.runwayDays.value, daysToEnd: ct.daysToEnd.value, gapDays: ct.gapDays, short: ct.short.value, depletion: ct.depletion, endDate: ct.endDate,
    noStop: lim.noStop.n, noStopOf: lim.noStop.of, noStopUsd: lim.noStop.usd.value, why: ct.runwayDays.why, whyLimits: lim.noStop.usd.why,
  });
  const run = ct.runwayDays.value, end = ct.daysToEnd.value, runsOut = run != null && end != null && run < end;
  const acts: Action[] = [];
  if (runsOut) acts.push({
    key: "contract", group: "Date", do: "Decide the contract: top up, renew or cut", kind: "deadline", amount: `${days(run!)} d left`,
    basis: `${ct.depletion ? fmtDayShort(ct.depletion) : "date not recorded"}${ct.short.value != null ? `, ${cur(ct, ct.short.value)} short` : ""}`, why: `balance ${cur(ct, ct.balance.value) || "–"} lasts ${days(run!)} days at ${cur(ct, ct.burn.value) || "–"} a day`,
    steps: ["Read the balance, the burn and the end date below.", "Decide with the owner of the contract: top up, renew or cut the burn."],
  });
  (proj.rows || []).filter((r) => (r.status === "CRITICAL" || r.status === "WARN") && r.days_to_quota != null).sort((a, b) => numOrZero(a.days_to_quota) - numOrZero(b.days_to_quota)).slice(0, 2).forEach((r, i) => acts.push({
    key: `mon${i}`, group: "Date", do: `Check the quota of monitor ${r.monitor_name}`, kind: "deadline", amount: `${days(numOrZero(r.days_to_quota))} d left`, basis: `projected ${Math.round(numOrZero(r.projected_pct))}% of its quota`,
    why: `used ${Math.round(numOrZero(r.used_pct))}% of ${fmtInt(numOrZero(r.credit_quota))} credits, ${r.has_suspend ? "suspends" : "only notifies"} at its limit`,
    steps: ["Decide whether the quota is right for the rest of this cycle.", "Raise it, or move the work, before the quota is used."], acts: <Btn onClick={open("sf_cost_resource_monitor_projection", "monitor_name", String(r.monitor_name))}>Open the row</Btn>,
  }));
  lim.noStop.names.filter((w) => w.usd != null && w.usd > 0).slice(0, 3).forEach((w, i) => acts.push({
    key: `stop${i}`, group: "Money", do: `Give warehouse ${w.name} a limit that stops it`, kind: "ask", amount: fmtMoney(w.usd!, 0), basis: "spend, 30 days, of a warehouse nothing stops",
    why: lim.noStop.usd.value ? `${Math.round((100 * w.usd!) / lim.noStop.usd.value)}% of the spend that nothing stops` : "no monitor on it suspends it",
    steps: ["Pick a monthly credit quota from the spend above.", "Create a resource monitor with a suspend action and assign it to the warehouse. A stop can end the jobs on it: notify first if it runs tasks."],
  }));
  return (
    <div className="k-mainp">
      <Band h={h} text={loading ? "…" : undefined} sub={`${dates.days} days to ${fmtDayShort(dates.partialDay || dates.dataThrough)}`}
        facts={<>
          <Fact k="Balance left" scope="org" v={ct.balance.loading ? "…" : ct.balance.value != null ? cur(ct, ct.balance.value) : <Dash why={ct.balance.why} />} n={ct.burn.value != null ? `${cur(ct, ct.burn.value)} a day at the recent burn` : undefined} />
          <Fact k="Monitors on pace to pass their quota" scope="acct" v={lim.pace.n != null ? `${fmtInt(lim.pace.n)} of ${fmtInt(lim.pace.of || 0)}` : proj.loading ? "…" : <Dash why={proj.why} />}
            n={lim.pace.nearest ? `${lim.pace.nearest.name} in ${days(lim.pace.nearest.days)} days` : undefined} />
          <Fact k="Nothing stops" scope="acct" v={lim.noStop.n != null ? `${fmtInt(lim.noStop.n)} of ${fmtInt(lim.noStop.of || 0)} warehouses` : "…"} n={lim.noStop.usd.value != null ? `${fmtMoney(lim.noStop.usd.value, 0)} of spend, 30 days` : lim.noStop.usd.why || undefined} />
        </>} />
      {loading ? <LoadingBars /> : run != null && end != null ? (
        <section className="k-sec">
          <Take title={runsOut ? `At today's pace the balance runs dry ${ct.gapDays ?? days(end - run)} days before the contract ends` : "The balance lasts to the end date"}
            of={`whole organization; ${ct.count > 1 ? `the worst of ${fmtInt(ct.count)} contracts` : "one contract"}, in ${ct.currency}`} />
          <Runway c={ct} from={dates.dataThrough} />
        </section>
      ) : <Gone title="The contract is not shown" why={ct.runwayDays.why} />}
      <section className="k-sec">
        <ActionList actions={acts} rule="dates first, then the largest amount." worth="Worth" groups={{ Date: "days left, counted from the data cut-off", Money: `spend, ${dates.days} days, this account` }} dataTo={dates.asOf}
          go={<button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "fix-first" })}>All fixes</button>} />
      </section>
      <BasisFoot basis={`${ct.currency} for the contract, ${dates.basis} for the rest`} />
    </div>
  );
}

function Stop(p: ScreenProps) {
  const lim = useLimits(p.filters, p.findingsById), s = useSrc("sf_cost_resource_monitor_coverage", p.filters, p.findingsById);
  if (s.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  if (!s.rows) return <><Band text="Limits are not shown" /><Gone title="No warehouses to list" why={s.why} /></>;
  const names = lim.noStop.names;
  return (
    <div>
      <Band text={`${fmtInt(lim.noStop.n ?? names.length)} of ${fmtInt(lim.noStop.of ?? 0)} warehouses have no limit that stops them${lim.noStop.hidden ? `; ${fmtInt(lim.noStop.hidden)} more are not visible to this role` : ""}`} />
      <Take title="Warehouses nothing stops, largest spend first" of="no resource monitor with a suspend action covers them; a monitor that only notifies does not stop spend" />
      <CxTable ariaLabel="Warehouses with no limit that stops them" cols={[{ label: "Warehouse" }, { label: "Spend, 30 days", num: true }]}
        rows={names.map((w) => ({ key: `${w.id}|${w.name}`, onOpen: open("sf_cost_resource_monitor_coverage", "warehouse_id", w.id), cells: [<span key="n">{w.name}{w.id && <span className="k-xs k-mut">{` (${w.id})`}</span>}</span>, money(w.usd, "not priced")] }))}
        n={25} noun="warehouses" foot={<span>{`${fmtInt(names.length)} warehouses with no stop; the check counts ${fmtInt(lim.noStop.n ?? 0)} flagged`}</span>} />
      <CutNote s={s} />
    </div>
  );
}

function Limits(p: ScreenProps) {
  const s = useSrc("sf_cost_resource_monitor_projection", p.filters, p.findingsById);
  if (s.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  if (!s.rows) return <><Band text="Monitors are not shown" /><Gone title="No monitors to list" why={s.why} /></>;
  const rows = [...s.rows].sort((a, b) => numOrZero(a.days_to_quota ?? 1e9) - numOrZero(b.days_to_quota ?? 1e9) || String(a.monitor_name).localeCompare(String(b.monitor_name)));
  const hot = rows.filter((r) => r.status === "CRITICAL" || r.status === "WARN");
  return (
    <div>
      <Band text={`${fmtInt(hot.length)} of ${fmtInt(rows.length)} monitors are on pace to pass their quota`} />
      <Take title="Every monitor, the nearest quota first" of="projected: the share of the quota used so far, at the rate of the cycle" />
      <CxTable ariaLabel="Resource monitors" cols={[{ label: "Monitor" }, { label: "Level" }, { label: "Used", num: true }, { label: "Projected", num: true }, { label: "Days to quota", num: true }, { label: "At its limit" }]}
        rows={rows.map((r) => ({ key: String(r.monitor_name), status: r.status, onOpen: open("sf_cost_resource_monitor_projection", "monitor_name", String(r.monitor_name)),
          cells: [String(r.monitor_name), String(r.monitor_level || ""), r.used_pct == null ? <Dash /> : `${Math.round(numOrZero(r.used_pct))}%`, r.projected_pct == null ? <Dash /> : `${Math.round(numOrZero(r.projected_pct))}%`,
            r.days_to_quota == null ? <Gap>not reached this cycle</Gap> : days(numOrZero(r.days_to_quota)), r.has_suspend ? "suspends" : "only notifies"] }))} n={25} noun="monitors" />
      <CutNote s={s} />
    </div>
  );
}

function Invoice(p: ScreenProps) {
  const s = useSrc("sf_cost_invoice_vs_metered", p.filters, p.findingsById);
  if (s.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  if (!s.rows) return <><Band text="Invoice against metered is not shown" /><Gone title="No invoice lines" why={s.why} /></>;
  const rows = s.rows.filter((r) => !r.is_total_row).sort((a, b) => numOrZero(b.invoice_amount) - numOrZero(a.invoice_amount));
  const foreign = [...new Set(rows.map((r) => String(r.currency || "").toUpperCase()).filter((c) => c && c !== "USD"))];
  const amt = (r: Record<string, any>, v: any) => (v == null ? <Dash why="no amount" /> : String(r.currency || "USD").toUpperCase() === "USD" ? fmtMoney(numOrZero(v), 0) : `${fmtInt(Math.round(numOrZero(v)))} ${String(r.currency).toUpperCase()}`);
  return (
    <div>
      <Band text={`${fmtInt(rows.length)} invoice lines against what the usage views metered${foreign.length ? `; in ${foreign.join(", ")}, so not compared with $` : ""}`} />
      <Take title="Invoiced usage against metered usage, by line" of="the invoice view lags up to 72 hours; support, rebates and fees are not usage" />
      <CxTable ariaLabel="Invoice against metered" cols={[{ label: "Usage line" }, { label: "Billing type" }, { label: "Invoiced", num: true }, { label: "Metered", num: true }, { label: "Credit gap", num: true }]}
        rows={rows.map((r, i) => ({ key: `${r.usage_type}|${r.billing_type}|${i}`, status: r.status, cells: [String(r.usage_type || "").replace(/_/g, " ").toLowerCase(), String(r.billing_type || "consumption").toLowerCase(), amt(r, r.invoice_amount),
          r.est_metered_usd_list == null ? <Dash why="not priced" /> : fmtMoney(numOrZero(r.est_metered_usd_list) * (1 - s.disc), 0), r.credit_gap_pct == null ? <Dash /> : `${numOrZero(r.credit_gap_pct) >= 0 ? "+" : "−"}${Math.abs(numOrZero(r.credit_gap_pct)).toFixed(1)}%`] }))} n={25} noun="lines" />
      <CutNote s={s} />
    </div>
  );
}

function Rates(p: ScreenProps) {
  const s = useSrc("sf_cost_rate_sheet", p.filters, p.findingsById);
  if (s.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  if (!s.rows) return <><Band text="The rate sheet is not shown" /><Gone title="No rates to list" why={s.why} /></>;
  const rows = [...s.rows].sort((a, b) => Math.abs(numOrZero(b.change_pct)) - Math.abs(numOrZero(a.change_pct)) || String(a.usage_type).localeCompare(String(b.usage_type)));
  const moved = rows.filter((r) => r.distinct_rates != null && numOrZero(r.distinct_rates) > 1).length;
  return (
    <div>
      <Band text={`${fmtInt(rows.length)} rates on the sheet; ${fmtInt(moved)} changed inside the period`} />
      <Take title="The rate of every usage line" of="the contract rate, in the currency of the sheet; the app prices credits at one effective rate" />
      <CxTable ariaLabel="Rate sheet" cols={[{ label: "Usage line" }, { label: "Service" }, { label: "First rate", num: true }, { label: "Latest rate", num: true }, { label: "Change", num: true }]}
        rows={rows.map((r, i) => ({ key: `${r.usage_type}|${r.service_type}|${i}`, status: r.status, cells: [String(r.usage_type || "").replace(/_/g, " ").toLowerCase(), String(r.service_type || "") || <Gap>not recorded</Gap>,
          r.first_rate == null ? <Dash /> : `${numOrZero(r.first_rate).toFixed(2)} ${r.currency || ""}`, r.latest_rate == null ? <Dash /> : `${numOrZero(r.latest_rate).toFixed(2)} ${r.currency || ""}`,
          r.change_pct == null ? <Dash /> : `${numOrZero(r.change_pct) >= 0 ? "+" : "−"}${Math.abs(numOrZero(r.change_pct)).toFixed(1)}%`] }))} n={25} noun="rates" />
      <CutNote s={s} />
    </div>
  );
}

function Budgets(p: ScreenProps) {
  const b = useSrc("sf_acct_budgets", p.filters, p.findingsById), q = useSrc("sf_acct_parameters_posture", p.filters, p.findingsById);
  if (b.loading || q.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  const prm = q.rows ? q.rows.filter((r) => String(r.area).toLowerCase() === "cost" || r.status === "CRITICAL" || r.status === "WARN") : null;
  return (
    <div>
      <Band text={b.rows ? `${fmtInt(b.rows.length)} budget rows in this account` : "Budgets are not shown"} />
      <Take title="Budgets" of="a budget notifies; it does not stop spend" />
      {!b.rows ? <Gone title="No budgets to list" why={b.why} /> : (
        <CxTable ariaLabel="Budgets" cols={[{ label: "Budget" }, { label: "Kind" }, { label: "Owner" }, { label: "Serverless spend", num: true }]}
          rows={b.rows.map((r, i) => ({ key: `${r.budget_name}|${i}`, status: r.status, cells: [String(r.budget_name || "account budget"), String(r.row_type || ""), r.budget_owner ? String(r.budget_owner) : <Gap>not recorded</Gap>, money(r.est_serverless_usd_list == null ? null : numOrZero(r.est_serverless_usd_list) * (1 - b.disc), "not priced")] }))} n={20} noun="budgets" />
      )}
      <Take level={3} title="Account settings that bear on cost" of="the verdict is the check's own" />
      {!prm ? <Gone title="No settings to list" why={q.why} /> : (
        <CxTable ariaLabel="Parameters" cols={[{ label: "Setting" }, { label: "Now" }, { label: "Recommended" }, { label: "What it means" }]}
          rows={prm.map((r) => ({ key: String(r.parameter), status: r.status, cells: [<span key="p" className="k-mono">{String(r.parameter)}</span>, String(r.value ?? ""), String(r.recommended ?? ""), String(r.verdict || "")] }))} n={20} noun="settings" empty="No cost setting is flagged." />
      )}
    </div>
  );
}

export const screen: Screen = {
  topic: "cost-contract",
  parts: [
    { key: "main", label: "Overview", View: Main },
    { key: "stop", label: "Nothing stops it", View: Stop },
    { key: "limits", label: "Limits", View: Limits },
    { key: "inv", label: "Invoice", View: Invoice },
    { key: "rates", label: "Rates", View: Rates },
    { key: "bud", label: "Budgets", View: Budgets },
    { key: "checks", label: "Checks", View: (p) => <ChecksPart ids={CHECKS} p={p} /> },
  ],
  replaces: { "cost.contract": "main", "cost.budgets": "bud" },
};
