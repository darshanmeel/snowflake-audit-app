// web/src/screens/compute-ai.screen.tsx -- Compute > AI: what AI services cost, on which days, for which feature, person and model.
// The bill and the per-feature meters are two bases: both are named and the part no feature explains is shown.
import { fmtDayShort, fmtInt } from "../format";
import { CxBars, CxTable } from "../components/cx";
import { DrawerBus } from "../components/drawer";
import { ChangeBars } from "../components/pics";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { aiChange, aiOf, datesOf, useChange, useSpend, useSrc } from "./totals";
import { B, GoPart, MainTab, Section, SubTab, cash, changeParts, checksPart, desc, idsOf, n1, pct, say, sumOf, tab, usd } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { isOn, num } from "./today_data";
import { serviceWords } from "../tabs/tab_cost";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "compute-ai";
const U: Col = { k: "user_name", label: "Who", link: "user" };
const NOW: Col = { k: "est_current_usd_list", label: "Spend" }, WAS: Col = { k: "est_previous_usd_list", label: "Before" };
const top = (rows: Row[], k = "est_current_usd_list") => [...rows].sort(desc(k))[0];
const FN = "sf_ai_functions_spend_by_user", FEAT = "sf_ai_spend_by_feature_reconciled", ALLAI = "sf_ai_spend_by_user_service";

const ROWS: Block[] = [{ id: FN, noun: ["row", "rows"], sort: "est_current_usd_list", n: 25, cols: [U, { k: "function_name", label: "Function" }, { k: "model_name", label: "Model" }, { k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "current_queries", label: "Queries" }, NOW, WAS, { k: "share_of_ai_functions_pct", label: "Share" }, { k: "est_max_query_usd_list", label: "Largest query" }, { k: "costliest_query_tag", label: "Its tag" }] }];
const FEATURE: Block[] = [
  { id: FEAT, noun: ["feature", "features"], sort: "est_current_usd_list", cols: [{ k: "feature", label: "Feature" }, { k: "row_kind", label: "Row" }, NOW, WAS, { k: "share_of_billed_pct", label: "Of the bill" }, { k: "unexplained_pct", label: "Not explained" }],
    title: (rows) => { const t = rows.find((r) => isOn(r.is_total_row)), x = t && num(t.unexplained_pct); return x != null ? `${pct(x)} of the AI bill has no feature that explains it` : null; },
    pic: (rows) => <CxBars ariaLabel="Spend by AI feature" layout="grid" items={rows.filter((r) => !isOn(r.is_total_row) && (usd(r, "est_current_usd_list") ?? 0) > 0).sort(desc("est_current_usd_list")).map((r) => ({ key: String(r.feature), label: String(r.feature), value: usd(r, "est_current_usd_list")!, valueText: cash(usd(r, "est_current_usd_list")!) }))} /> },
  { id: "sf_ai_services_spend_trend", noun: ["service", "services"], sort: "est_current_usd_list", cols: [{ k: "service_type", label: "Service" }, NOW, WAS, { k: "change_pct", label: "Change" }, { k: "share_of_bill_pct", label: "Of the whole bill" }] },
];
/** Every AI billing line, today in it: what the checks below, which leave out the last days, cannot show yet. */
const featureTab = tab("feature", "By feature", FEATURE);
function Feature(p: ScreenProps) {
  const sp = useSpend(p.filters, p.meta, p.findingsById), change = useChange(p.filters, p.findingsById, p.meta), ai = aiOf(sp), d = datesOf(p.meta, p.filters.window);
  return (
    <>
      {ai && ai.lines.length > 0 && <Section title={`AI is billed on ${n1(ai.lines.length, "line")}: ${cash(ai.now)}, ${cash(ai.lines[0].v)} of it ${serviceWords(ai.lines[0].k)}`}>
        <CxTable ariaLabel="AI spend by billing line" noun="lines" cols={[{ label: "Billing line" }, { label: "Spend", num: true }, { label: d.partialDay ? "Of it today" : "Last day", num: true }, { label: "Full days", num: true }, { label: "Full days before", num: true }]}
          rows={ai.lines.map((x) => { const m = change.movers && change.movers.all.find((y) => y.svc === x.k), t = x.days.get(d.partialDay || d.dataThrough || "") || 0; return { key: x.k, cells: [serviceWords(x.k), cash(x.v), cash(t), m ? cash(m.cur) : "–", m ? cash(m.prev) : "–"] }; })} />
        <p className="k-xs k-mut">The two lists below leave out the last 2 days, which are still filling in, so they can read lower.</p>
      </Section>}
      <featureTab.View {...p} />
    </>
  );
}
const ANALYST: Block[] = [
  { id: "sf_ai_cortex_analyst_spend", noun: ["user", "users"], sort: "est_current_usd_list", cols: [U, { k: "current_requests", label: "Questions" }, NOW, WAS, { k: "share_of_analyst_pct", label: "Share" }, { k: "credits_per_request", label: "Credits each" }],
    title: (rows) => { const w = top(rows), s = num(w.share_of_analyst_pct); return s != null ? `${w.user_name} asks ${pct(s)} of what Cortex Analyst costs` : null; } },
  { id: "sf_ai_agent_spend", noun: ["agent and user", "agents and users"], sort: "est_current_usd_list", keyCol: "agent_name", cols: [{ k: "agent_name", label: "Agent" }, U, { k: "current_requests", label: "Questions" }, NOW, WAS, { k: "share_of_agent_pct", label: "Of the agent" }, { k: "credits_per_request", label: "Credits each" }] },
  { id: "sf_ai_access_open_to_all", noun: ["access", "accesses"], keyCol: "access_path", cols: [{ k: "access_label", label: "What" }, { k: "open_to_public", label: "Open to everyone" }, { k: "public_granted_on", label: "Since" }, { k: "setting_value", label: "Setting" }, { k: "other_roles", label: "Other roles" }, { k: "ai_users", label: "Users today" }] },
];
const SEARCH: Block[] = [
  { id: "sf_ai_cortex_search_stale_index_serving", noun: ["search service", "search services"], sort: "days_without_new_rows", cols: [{ k: "service_full_name", label: "Search service", link: "object", width: "minmax(180px, 2fr)" }, { k: "days_without_new_rows", label: "Days without new rows" }, { k: "serving_days", label: "Days served" }, { k: "last_embed_day", label: "Last new rows" }, { k: "est_serving_usd_list", label: "Serving spend" }] },
  { id: "sf_ai_cortex_search_spend", noun: ["search service", "search services"], sort: "est_current_usd_list", cols: [{ k: "service_name", label: "Search service" }, NOW, WAS, { k: "serving_share_pct", label: "For serving" }, { k: "change_pct", label: "Change" }] },
  { id: "sf_ai_provisioned_throughput_use", noun: ["reserved model", "reserved models"], sort: "est_idle_usd_list", cols: [{ k: "throughput_name", label: "Reserved" }, { k: "model_name", label: "Model" }, { k: "ptu_count", label: "Units" }, { k: "term_end_date", label: "Ends" }, { k: "paid_days", label: "Days paid" }, { k: "idle_days", label: "Days not used" }, NOW, { k: "est_idle_usd_list", label: "Paid, not used" }] },
];
const CODE: Block[] = [
  { id: "sf_ai_cortex_code_spend", noun: ["row", "rows"], sort: "est_current_usd_list", cols: [{ k: "surface", label: "Where" }, U, { k: "current_requests", label: "Requests" }, { k: "active_days", label: "Days" }, { k: "last_used", label: "Last used" }, NOW, WAS, { k: "share_of_surface_pct", label: "Share" }] },
  { id: "sf_ai_cowork_spend", noun: ["row", "rows"], sort: "est_current_usd_list", cols: [{ k: "snowflake_cowork_name", label: "CoWork" }, U, { k: "requests", label: "Requests" }, NOW, WAS, { k: "share_of_cowork_pct", label: "Share" }] },
];
const GAPS: Block[] = [
  { id: "sf_ai_credits_on_failed_queries", noun: ["row", "rows"], sort: "est_wasted_usd_list", cols: [U, { k: "function_name", label: "Function" }, { k: "model_name", label: "Model" }, { k: "ai_queries", label: "Queries" }, { k: "failed_queries", label: "Failed" }, { k: "failed_pct", label: "Share" }, { k: "top_error_code", label: "Error", kind: "text" }, { k: "est_wasted_usd_list", label: "Paid for failed" }, { k: "est_canceled_usd_list", label: "Paid for cancelled" }],
    title: (rows) => { const m = sumOf(rows, (r) => usd(r, "est_wasted_usd_list")); return m ? `${cash(m)} paid for AI queries that failed` : null; } },
];
const IDS = idsOf(FEATURE, ROWS, ANALYST, SEARCH, CODE, GAPS).concat(ALLAI);

/** Days whose spend is far above the typical (median) day: at least twice and at least $100 more. */
export function spikes(days: { day: string; value: number }[], partial: string | null): { typical: number; list: { day: string; value: number }[] } {
  const full = days.filter((d) => d.day !== partial), v = full.map((d) => d.value).sort((a, b) => a - b);
  const typical = v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : 0;
  return { typical, list: full.filter((d) => d.value >= 2 * typical && d.value >= typical + 100).sort((a, b) => b.value - a.value) };
}

function Days({ days, hot, typical, partial }: { days: { day: string; value: number }[]; hot: Set<string>; typical: number; partial: string | null }) {
  const W = 1312, X = 60, Bt = 170, max = Math.max(1, ...days.map((d) => d.value)), st = (W - X) / Math.max(1, days.length), y = (v: number) => Bt - (140 * v) / max;
  return (
    <svg viewBox={`0 0 ${W} 196`} width="100%" role="img" aria-label={`AI spend a day, typical ${cash(typical)}`}>
      {[0.5, 1].map((t) => <g key={t}><line x1={X} x2={W} y1={y(max * t)} y2={y(max * t)} className="k-s-line" /><text x={X - 8} y={y(max * t) + 4} className="k-t12 k-end">{cash(max * t)}</text></g>)}
      {days.map((d, i) => <rect key={d.day} x={X + i * st + 1} y={y(d.value)} width={Math.max(2, st - 3)} height={Bt - y(d.value)} className={d.day === partial ? "k-f-d3" : hot.has(d.day) ? "k-f-acc" : "k-f-d1"}><title>{`${fmtDayShort(d.day)}: ${cash(d.value)}${d.day === partial ? ", partial" : ""}`}</title></rect>)}
      {days.map((d, i) => hot.has(d.day) && [...hot].indexOf(d.day) < 3 ? <text key={d.day} x={Math.min(W - 70, Math.max(X + 60, X + (i + 0.5) * st))} y={Math.max(12, y(d.value) - 7)} className="k-tw k-mid2">{`${fmtDayShort(d.day)}: ${cash(d.value)}`}</text> : null)}
      <line x1={X} x2={W} y1={y(typical)} y2={y(typical)} className="k-s-ink k-dash" /><text x={X + 4} y={y(typical) - 5} className="k-t12">{`typical day ${cash(typical)}`}</text>
      <line x1={X} x2={W} y1={Bt} y2={Bt} className="k-s-ink" />
      {days.length > 0 && <><text x={X} y={Bt + 18} className="k-t12">{fmtDayShort(days[0].day)}</text><text x={W} y={Bt + 18} className="k-t12 k-end">{fmtDayShort(days[days.length - 1].day)}</text></>}
    </svg>
  );
}
const byUser = (rows: Row[] | null) => {
  const m = new Map<string, { now: number; was: number; max: number }>();
  (rows || []).forEach((r) => { const k = String(r.user_name ?? "not recorded"), g = m.get(k) || { now: 0, was: 0, max: 0 }; g.now += usd(r, "est_current_usd_list") ?? 0; g.was += usd(r, "est_previous_usd_list") ?? 0; g.max = Math.max(g.max, usd(r, "est_max_query_usd_list") ?? 0); m.set(k, g); });
  return [...m].map(([name, g]) => ({ name, ...g }));
};

function Main(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, change = useChange(f, by, p.meta), sp = useSpend(f, p.meta, by), fn = useSrc(FN, f, by), feat = useSrc(FEAT, f, by);
  const svc = aiChange(change), ai = aiOf(sp), lead = ai && ai.lines.length > 1 ? ai.lines[0] : null;
  const days = ai && ai.lines.length && sp.days ? sp.days.map((d) => ({ day: d.day, value: ai.on(d.day) })) : [];
  const s = spikes(days, sp.partialDay), hotUsd = s.list.reduce((a, d) => a + d.value, 0), now = ai ? ai.now : svc ? svc.cur : null;
  const riser = byUser(fn.cut ? null : fn.rows).sort((a, b) => b.now - b.was - a.now + a.was)[0], tot = (feat.rows || []).find((r) => isOn(r.is_total_row)), un = tot ? num(tot.unexplained_pct) : null;
  const few = s.list.slice(0, 2), fewUsd = few.reduce((a, d) => a + d.value, 0);
  const h = now == null ? missing("The cost of AI", change.why || sp.total.why) : now === 0 ? say("No AI spend in this period.") : say("AI costs ", B(cash(now)), ...(lead ? [", ", B(cash(lead.v)), ` of it ${serviceWords(lead.k)}`] : []), svc && !(ai && ai.today >= 1) ? changeParts(svc.cur, svc.prev) : [], ...(ai && ai.today >= 100 && ai.today >= ai.now / 4 ? ["; ", B(cash(ai.today)), " of it today"] : []), ...(few.length ? ["; ", ...few.sort((a, b) => a.day.localeCompare(b.day)).flatMap((d, i) => [...(i ? [" and "] : []), B(fmtDayShort(d.day))]), " took ", B(cash(fewUsd))] : []), ".");
  const total = days.reduce((a, d) => a + d.value, 0);
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={change.loading || sp.loading || fn.loading || feat.loading} h={h}
      facts={<>
        <Fact k={`Change on the ${datesOf(p.meta, f.window).days} days before`} v={svc ? `${svc.delta >= 0 ? "+" : "−"}${cash(Math.abs(svc.delta))}` : money(null, change.why)} n={svc ? `from ${cash(svc.prev)}, full days only${ai && ai.today >= 1 ? `; today so far, ${cash(ai.today)}, is left out` : ""}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "feature" })} />
        <Fact k="Largest rise of one user, AI functions" v={riser && riser.now > riser.was ? `+${cash(riser.now - riser.was)}` : fn.rows ? "none" : money(null, fn.why)} n={riser && riser.now > riser.was ? `${riser.name}, from ${cash(riser.was)} to ${cash(riser.now)}; one query ${cash(riser.max)}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "who" })} />
        <Fact k="Not known what for" v={un != null ? pct(un) : money(null, feat.why || "not recorded")} n="of the billed AI credits has no feature" onClick={() => p.goTo({ tab: TOPIC, subtab: "feature" })} />
      </>}
      title={s.list.length ? `${n1(s.list.length, "day")} took ${pct((100 * hotUsd) / (total || 1))} of the period; who ran them is not recorded by day` : ai && ai.today >= 100 && ai.today >= 2 * s.typical ? `Today so far took ${cash(ai.today)}, against ${cash(s.typical)} on a typical day` : days.length ? "No full day stands out" : "AI spend by day"} of="A day stands out at twice the typical (median) day and $100 above it; billed, all AI services"
      go={<GoPart p={p} topic={TOPIC} part="feature">By feature</GoPart>}
      picture={days.length ? <Days days={days} hot={new Set(s.list.map((d) => d.day))} typical={s.typical} partial={sp.partialDay} /> : <Gone title="AI spend by day is not shown" why={sp.total.why || "the bill has no AI service in this period"} />} />
  );
}
// Snowflake's names for the AI services a user is billed for, in plain words.
const SERVICE: Record<string, string> = { AI_FUNCTIONS: "AI functions", CORTEX_AGENTS: "Agents", SNOWFLAKE_COWORK: "Snowflake Intelligence", SNOWFLAKE_COCO: "Cortex Code", SNOWFLAKE_COCO_CLI: "Cortex Code", SNOWFLAKE_COCO_SNOWSIGHT: "Cortex Code", SNOWFLAKE_COCO_DESKTOP: "Cortex Code", AI_INFERENCE: "AI Gateway", CORTEX_TOOLS: "AI Gateway tools" };
const serviceOf = (r: Row) => SERVICE[String(r.service_type)] || String(r.service_type || "other");
function Who(p: ScreenProps) {
  const s = useSrc(FN, p.filters, p.findingsById), all = useSrc(ALLAI, p.filters, p.findingsById);
  // Every AI service when the export has it; AI functions alone otherwise.
  if (all.rows && all.rows.length) {
    const m = new Map<string, { now: number; was: number }>(), sv = new Map<string, number>();
    all.rows.forEach((r) => { const k = String(r.user_name), o = m.get(k) || { now: 0, was: 0 }; o.now += usd(r, "est_spend_usd") ?? 0; o.was += usd(r, "est_previous_usd") ?? 0; m.set(k, o); sv.set(serviceOf(r), (sv.get(serviceOf(r)) || 0) + (usd(r, "est_spend_usd") ?? 0)); });
    const l = [...m.entries()].map(([name, o]) => ({ name, ...o })).sort((a, b) => b.now - a.now), t = l.reduce((a, x) => a + x.now, 0);
    return (
      <SubTab p={p} title={l.length ? `${l[0].name} spends ${cash(l[0].now)} of the ${cash(t)} on AI` : "Nobody used AI"}>
        <section className="k-sec"><ChangeBars rows={l.slice(0, 25).map((x, i) => ({ key: x.name, name: x.name, before: x.was, now: x.now, hot: i === 0 }))} fmt={cash} words={["before", "now"]} label="AI spend by user, every service" /></section>
        <Section title="By service" of="functions, agents, Snowflake Intelligence, Cortex Code and the AI Gateway"><CxBars ariaLabel="AI spend by service" layout="grid" emptyText="No AI use." items={[...sv.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ key: k, label: k, value: v, valueText: cash(v), share: t ? pct((100 * v) / t) : "" }))} /></Section>
      </SubTab>
    );
  }
  const l = byUser(s.rows).sort((a, b) => b.now - a.now), t = l.reduce((a, x) => a + x.now, 0);
  return (
    <SubTab p={p} title={s.loading || all.loading ? "…" : !s.rows ? "AI spend by user is not shown" : l.length ? `${l[0].name} spends ${cash(l[0].now)} of the ${cash(t)} on AI functions` : "Nobody used an AI function"}>
      <section className="k-sec">{s.rows ? <ChangeBars rows={l.slice(0, 25).map((x, i) => ({ key: x.name, name: x.name, before: x.was, now: x.now, hot: i === 0 }))} fmt={cash} words={["before", "now"]} label="AI functions by user" /> : !s.loading && <Gone title="Not shown" why={s.why} />}</section>
    </SubTab>
  );
}
function Model(p: ScreenProps) {
  const s = useSrc(FN, p.filters, p.findingsById), m = new Map<string, { now: number; q: number; max: number }>();
  (s.rows || []).forEach((r) => { const k = String(r.model_name ?? "not recorded"), g = m.get(k) || { now: 0, q: 0, max: 0 }; g.now += usd(r, "est_current_usd_list") ?? 0; g.q += num(r.current_queries) ?? 0; g.max = Math.max(g.max, usd(r, "est_max_query_usd_list") ?? 0); m.set(k, g); });
  const l = [...m].sort((a, b) => b[1].now - a[1].now), t = l.reduce((a, [, g]) => a + g.now, 0);
  return (
    <SubTab p={p} title={s.loading ? "…" : l.length ? `Model ${l[0][0]} is ${pct((100 * l[0][1].now) / (t || 1))} of the spend on AI functions` : "AI spend by model"}>
      <section className="k-sec">{s.rows ? <CxBars ariaLabel="Spend by model" layout="grid" emptyText="No AI function ran." items={l.map(([k, g]) => ({ key: k, label: k, value: g.now, valueText: cash(g.now), share: `${fmtInt(g.q)} queries${g.q ? `, ${cash(g.now / g.q)} each` : ""}, largest ${cash(g.max)}`, onClick: () => DrawerBus.open({ id: FN, col: "model_name", val: k, label: k } as any) }))} /> : !s.loading && <Gone title="Not shown" why={s.why} />}</section>
    </SubTab>
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { ...featureTab, View: Feature }, { key: "who", label: "Who", View: Who }, { key: "model", label: "Which model", View: Model }, tab("rows", "All rows", ROWS), tab("analyst", "Analyst & agents", ANALYST), tab("search", "Search & reserved", SEARCH), tab("code", "Code & CoWork", CODE), tab("gaps", "Failed & gaps", GAPS), checksPart(TOPIC, IDS)],
  replaces: { "ai.summary": "main", "ai.cortex": "feature" },
};
