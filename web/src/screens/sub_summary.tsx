// web/src/screens/sub_summary.tsx -- the part of every Overview that sums up its page: one card per sub-tab with the most important thing its
// checks found, how many are flagged and the two things it names first. A sub-tab with nothing flagged is named in one line.
import React from "react";
import { fmtInt, fmtMoneyOf } from "../format";
import { DrawerBus } from "../components/drawer";
import { flaggedNames, rankForCard } from "./topic_kit";
import { nounFor } from "../components/finding_page";
import { getCheckLabel } from "../components/labels";
import { useMultiFindingData } from "../components/hooks";
import { kindColour } from "../components/pics";
import { SCREENS } from "./registry";
import type { ScreenProps } from "./registry";
import type { Finding, Row } from "../types";
import "./waste.css";

/** The checks of a sub-tab drawn by its own code; a sub-tab made of check tables names them itself. */
const OWN: Record<string, Record<string, string[]>> = {
  "cost-change": { why: ["cost_period_over_period"], day: ["cost_daily_spikes", "sf_cost_anomalies_vs_spikes"], wh: ["cost_chargeback_by_warehouse"], month: ["sf_cost_month_end_forecast"] },
  "cost-who": { user: ["sf_chg_idle_allocation", "sf_cost_query_attribution_by_user"], role: ["sf_chg_by_role"], wh: ["sf_chg_tag_based_allocation"], untag: ["sf_chg_tag_coverage"], qt: ["sf_cost_query_attribution_by_query_tag"] },
  "cost-contract": { stop: ["sf_cost_resource_monitor_coverage"], limits: ["sf_cost_resource_monitor_projection"], inv: ["sf_cost_invoice_vs_metered"], rates: ["sf_cost_rate_sheet"], bud: ["sf_acct_budgets", "sf_acct_parameters_posture"] },
  "compute-warehouses": { load: ["query_warehouse_pressure", "query_queuing_waits"], all: ["sf_wh_config_posture"] },
  "compute-queries": { trend: ["query_failed_queries_daily"] },
  "compute-waiting": { hour: ["query_queuing_waits"], history: ["query_warehouse_pressure"] },
  "compute-serverless": { rise: ["sf_cost_serverless_features"] },
  "compute-ai": { who: ["sf_ai_spend_by_user_service", "sf_ai_functions_spend_by_user"] },
  "compute-containers": { all: ["sf_ai_snowpark_container_services", "sf_ai_spcs_pool_no_live_service"] },
  "pipe-tasks": { rise: ["sf_task_duration_regression"] },
  "pipe-broken": { chain: ["sf_task_failures", "sf_load_copy_errors"] },
  "pipe-loading": { chain: ["sf_load_copy_errors"] },
  "pipe-dynamic": { chain: ["sf_stream_stale"] },
  "obj-activity": { people: ["sf_use_access_hours"] },
  "obj-cost": { chain: ["sf_obj_cost_per_table"] },
  "audit-changes": { days: ["sf_sec_privileged_grant_changes"] },
};
const crit = (f: Finding) => Number((f.status_counts && f.status_counts.CRITICAL) || 0), warn = (f: Finding) => Number((f.status_counts && f.status_counts.WARN) || 0);

export function SubSummary({ p, topic }: { p: ScreenProps; topic: string }) {
  const s = SCREENS[topic];
  const parts = (s ? s.parts : []).filter((x) => x.key !== "main" && x.key !== "checks").map((x) => {
    const ids = [...new Set([...(x.ids || []), ...((OWN[topic] || {})[x.key] || []), ...(x.was || []).flatMap((k) => (OWN[topic] || {})[k] || [])])];
    const list = ids.map((id) => p.findingsById[id]).filter(Boolean), bad = list.filter((f) => crit(f) + warn(f) > 0);
    return { key: x.key, label: x.label, all: list, bad: rankForCard(bad), top: rankForCard(bad)[0] || null };
  }).filter((x) => x.all.length);
  // A check is the first thing of one card only.
  const used = new Set<string>();
  parts.forEach((x) => { x.top = x.bad.find((f) => !used.has(f.query_id)) || x.top; if (x.top) used.add(x.top.query_id); });
  const cards = parts.filter((x) => x.top), clean = parts.filter((x) => !x.top);
  const st = useMultiFindingData([...new Set(cards.map((x) => x.top!.query_id))], p.filters.window, p.filters.accountIds, 20, ["CRITICAL", "WARN"]);
  if (!parts.length) return null;
  const every = [...new Map(parts.flatMap((x) => x.all).map((f) => [f.query_id, f])).values()], tot = every.filter((f) => crit(f) + warn(f) > 0);
  return (
    <section className="k-sec">
      <div className="k-take"><div><h2>{`On this page: ${fmtInt(tot.length)} of ${fmtInt(every.length)} checks flagged, ${fmtInt(tot.filter((f) => crit(f) > 0).length)} critical`}</h2></div></div>
      <div className="k-wcards">{cards.map((x, at) => {
        const f = x.top!, a = f.affected, m = f.money, d = st.byId && st.byId[f.query_id] && st.byId[f.query_id].data, val = (r: Row) => Number((m && m.column ? r[`${m.column}_disc`] ?? r[m.column] : 0) ?? 0) || 0, named = d && d.rows ? flaggedNames(f, d.rows) : [];
        const usd = m && !m.mixed_currency ? (m.basis === "all" ? m.usd_flagged : m.usd) : null, n = (a && a.flagged) || 0, of = a && a.total && !a.listed_only ? Number(a.total) : 0;
        const who = (named.some((y) => val(y.row) > 0) ? [...named].sort((y, z) => val(z.row) - val(y.row)) : named).slice(0, 2), max = who.length ? val(who[0].row) : 0;
        const count = `${fmtInt(n)}${of ? ` of ${fmtInt(of)}` : ""} ${nounFor(of || n, String((a && a.noun) || "rows"))}`, priced = usd != null && Number(usd) > 0;
        const c = x.bad.filter((y) => crit(y) > 0).length, w = x.bad.length - c;
        return (
          <article className="k-wcard" key={x.key} style={{ borderTopColor: c ? "var(--crit)" : kindColour(at) }}>
            <button type="button" className="k-wt" onClick={() => p.goTo({ tab: topic, subtab: x.key })}>{x.label} →</button>
            <div className="k-wv"><b>{priced ? String(fmtMoneyOf(m!, usd, 0)) : fmtInt(n)}</b><small>{priced ? count : `${of ? `of ${fmtInt(of)} ` : ""}${nounFor(of || n, String((a && a.noun) || "rows"))}`}</small></div>
            <span className="k-wsplit" role="img" aria-label={`${c} critical, ${w} warning, ${x.all.length - x.bad.length} OK`}>{c > 0 && <i style={{ flex: c, background: "var(--crit)" }} />}{w > 0 && <i style={{ flex: w, background: "var(--warn-mark)" }} />}{x.all.length > x.bad.length && <i style={{ flex: x.all.length - x.bad.length, background: "var(--ok)" }} />}</span>
            <ul>{who.map((y, i) => priced && max > 0 && val(y.row) > 0 ? <li key={i}><span className="k-wn">{y.name}</span><b>{String(fmtMoneyOf(m!, val(y.row), 0))}</b><i style={{ width: `${Math.max(2, (100 * val(y.row)) / max)}%`, background: kindColour(at) }} /></li> : <li key={i} className="k-wl"><b>{y.name}</b>{y.why ? <span className="k-mut">{y.why.length > 70 ? `${y.why.slice(0, 69)}…` : y.why}</span> : null}</li>)}
            </ul>
            <ul className="k-wchecks">{x.bad.slice(0, 3).map((y) => { const ya = y.affected; return <li key={y.query_id}><button type="button" className="k-wc" onClick={() => DrawerBus.open({ id: y.query_id } as any)}><i className={crit(y) ? "k-dotc" : "k-dotw"} aria-hidden="true" />{getCheckLabel(y.query_id, y.title).title}</button><small>{ya ? `${fmtInt(ya.flagged)}${ya.total && !ya.listed_only ? ` of ${fmtInt(ya.total)}` : ""}` : ""}</small></li>; })}
              {x.bad.length > 3 && <li><button type="button" className="k-wc" onClick={() => p.goTo({ tab: topic, subtab: x.key })}>{`${fmtInt(x.bad.length - 3)} more`}</button></li>}</ul>
          </article>
        );
      })}</div>
      {clean.length > 0 && <p className="k-sm k-mut k-none">Nothing flagged: {clean.map((x, i) => <React.Fragment key={x.key}>{i ? ", " : ""}<button type="button" className="k-textlink" onClick={() => p.goTo({ tab: topic, subtab: x.key })}>{x.label}</button></React.Fragment>)}</p>}
    </section>
  );
}
