// web/src/screens/compute-overview.screen.tsx -- Compute > Summary and Performance > Summary: one card per page of Compute, each figure from the check that page reads, with
// the two things that take the most, what the four billed kinds cost before and now, and the fixes of every Compute check.
import React from "react";
import { fmtInt } from "../format";
import { nameOfCell } from "../components/check_picture";
import { checksOfTopic } from "../components/finding_page";
import { AREAS } from "../components/frame_nav";
import { LoadingRows, ObjectLink } from "../components/kit";
import { useNames } from "../components/names";
import { ChangeBars, kindColour } from "../components/pics";
import { openProfile } from "../components/profile";
import { DrawerBus } from "../components/drawer";
import { shapeNameOf, useShapeNames } from "../components/shapes";
import { ChecksPart, Fact, money } from "./cost_kit";
import { waitsBy } from "./compute-waiting.screen";
import { datesOf, useAgg, useChange, useSrc } from "./totals";
import { num } from "./today_data";
import { missing } from "./headline";
import { B, MainTab, Section, cash, changeParts, gb, hrs, n1, say, topicChecks, totalOf, usd } from "./topic_kit";
import type { Screen, ScreenProps } from "./registry";
import "./waste.css";

type Which = "compute" | "performance";
const TOPIC_OF: Record<Which, string> = { compute: "compute-overview", performance: "perf-overview" };
const pagesOf = (a: Which) => AREAS.find((x) => x.id === a)!.topics.filter((t) => t.id !== TOPIC_OF[a]);
/** Every check of the area, the ones a page lists in its own Checks. */
const idsOfArea = (p: ScreenProps, area: Which) => [...new Set(pagesOf(area).flatMap((t) => topicChecks(t.id, [], p.findings)))];

interface Item { key: string; name: React.ReactNode; value: number; text: string }
interface Card { topic: string; part?: string; label?: string; value: string; note: string; why: string | null; items: Item[] }

function Summary({ p, area }: { p: ScreenProps; area: Which }) {
  const TOPIC = TOPIC_OF[area], PAGES = pagesOf(area), perf = area === "performance";
  useNames();
  const f = p.filters, by = p.findingsById, days = datesOf(p.meta, f.window).days;
  useShapeNames(f.window, f.accountIds);
  const change = useChange(f, by, p.meta), wh = useSrc("cost_chargeback_by_warehouse", f, by), pat = useSrc("sf_query_shape_names", f, by), kind = useSrc("sf_query_cost_by_statement_type", f, by);
  const wait = useAgg("sf_qry_daily_by_warehouse", f, by, ["warehouse_name"], "blocked_s", ["queued_overload_s", "queued_provisioning_s", "compilation_s"]);
  const spill = useSrc("sf_query_remote_spill", f, by), srv = useSrc("sf_cost_serverless_features", f, by), ai = useSrc("sf_ai_spend_by_feature_reconciled", f, by), box = useSrc("sf_ai_snowpark_container_services", f, by);
  const svc = (k: string) => (change.movers ? change.movers.all.find((x) => x.svc === k) : undefined);
  const w = svc("WAREHOUSE_METERING"), a = svc("AI_SERVICES") || svc("AI_INFERENCE");
  const sNow = totalOf(srv, (r) => usd(r, "est_current_usd_list")), sWas = totalOf(srv, (r) => usd(r, "est_previous_usd_list"));
  const bNow = totalOf(box, (r) => usd(r, "est_current_usd_list")), bWas = totalOf(box, (r) => usd(r, "est_previous_usd_list"));
  const qNow = totalOf(kind, (r) => usd(r, "est_attributed_usd_list")), gbNow = totalOf(spill, (r) => num(r.remote_spill_gb));
  const waits = waitsBy(wait.groups || []).map((x) => ({ name: x.name, h: x.lock + x.full + x.start })), hours = wait.groups ? waits.reduce((s, x) => s + x.h, 0) : null;

  const open = (id: string, col: string, val: unknown, label: string) => <button type="button" className="k-ob" onClick={() => DrawerBus.open({ id, col, val: String(val), label } as any)}>{label}</button>;
  const warehouse = (name: string) => <ObjectLink kind="warehouse" name={name} goTo={p.goTo} />;
  const pattern = (r: Record<string, any>) => { const h = String(r.query_parameterized_hash || ""); return <button type="button" className="k-ob" onClick={() => openProfile(p.goTo, "shape", h)}>{shapeNameOf(h, r, f.window).name}</button>; };
  const two = (rows: Record<string, any>[] | null, v: (r: Record<string, any>) => number | null, name: (r: Record<string, any>) => React.ReactNode, fmt: (n: number) => string): Item[] =>
    [...(rows || [])].filter((r) => (v(r) ?? 0) > 0).sort((x, y) => (v(y) ?? 0) - (v(x) ?? 0)).slice(0, 2).map((r, i) => ({ key: String(i), name: name(r), value: v(r)!, text: fmt(v(r)!) }));
  const whName = (r: Record<string, any>) => nameOfCell("warehouse_id", "id", r.warehouse_id).replace(/ \(\d+\)$/, "");
  const up = (now: number | null | undefined, was: number | null | undefined) => (now == null || was == null ? "" : `, ${now >= was ? "+" : "−"}${cash(Math.abs(now - was))} on the period before`);
  // Objects are named once: a feature check lists one row per object and feature.
  const cards: Card[] = [
    { topic: "compute-warehouses", value: w ? cash(w.cur) : "–", note: `spend${up(w && w.cur, w && w.prev)}`, why: w ? null : change.why || "not in this export", items: two((wh.rows || []).filter((r) => r.is_other !== true && r.warehouse_id != null), (r) => usd(r, "usd_list"), (r) => warehouse(whName(r)), cash) },
    { topic: "compute-warehouses", part: "load", label: "Warehouse performance", value: hours != null ? hrs(hours) : "–", note: "queries stood still, by warehouse; with spill and cache", why: hours != null ? null : wait.why, items: waits.filter((x) => x.h > 0).slice(0, 2).map((x) => ({ key: x.name, name: warehouse(x.name), value: x.h, text: hrs(x.h) })) },
    { topic: "compute-queries", value: qNow != null ? cash(qNow) : "–", note: "spend of all queries, idle time not in it", why: qNow != null ? null : kind.why || "the list is cut", items: two(pat.rows, (r) => usd(r, "est_usd_list"), pattern, cash) },
    { topic: "compute-waiting", value: hours != null ? hrs(hours) : "–", note: "queries stood still: locks, no free slot, start", why: hours != null ? null : wait.why, items: waits.filter((x) => x.h > 0).slice(0, 2).map((x) => ({ key: x.name, name: warehouse(x.name), value: x.h, text: hrs(x.h) })) },
    { topic: "compute-slow", value: gbNow != null ? gb(gbNow) : "–", note: "written to slow disk", why: gbNow != null ? null : spill.why || "the list is cut", items: two(spill.rows, (r) => num(r.remote_spill_gb), pattern, gb) },
    { topic: "compute-serverless", value: sNow != null ? cash(sNow) : "–", note: `spend${up(sNow, sWas)}`, why: sNow != null ? null : srv.why || "the list is cut", items: two(srv.rows, (r) => usd(r, "est_current_usd_list"), (r) => open("sf_cost_serverless_features", "object_name", r.object_name, String(r.object_name || r.feature)), cash) },
    { topic: "compute-ai", value: a ? cash(a.cur) : "–", note: `spend${up(a && a.cur, a && a.prev)}`, why: a ? null : change.why || "no AI service was billed", items: two((ai.rows || []).filter((r) => !r.is_total_row), (r) => usd(r, "est_current_usd_list"), (r) => open("sf_ai_spend_by_feature_reconciled", "feature", r.feature, String(r.feature)), cash) },
    { topic: "compute-containers", value: bNow != null ? cash(bNow) : "–", note: `spend${up(bNow, bWas)}`, why: bNow != null ? null : box.why || "the list is cut", items: two(box.rows, (r) => usd(r, "est_current_usd_list"), (r) => open("sf_ai_snowpark_container_services", "compute_pool_name", r.compute_pool_name, String(r.compute_pool_name)), cash) },
  ];
  const flags = new Map(PAGES.map((t) => { const l = checksOfTopic(t.parts, "", p.findings), n = (k: string) => l.filter((x) => Number((x.status_counts || {})[k] || 0) > 0); const crit = n("CRITICAL").length; return [t.id, { crit, warn: n("WARN").filter((x) => !Number((x.status_counts || {}).CRITICAL || 0)).length }]; }));
  const bars = [{ key: "w", name: "Warehouses", before: w ? w.prev : null, now: w ? w.cur : null }, { key: "s", name: "Serverless", before: sWas, now: sNow }, { key: "b", name: "Containers", before: bWas, now: bNow }, { key: "a", name: "AI", before: a ? a.prev : null, now: a ? a.cur : null }].filter((x) => x.now != null);
  const rest = [["serverless", sNow], ["containers", bNow], ["AI", a ? a.cur : null]].filter(([, v]) => v != null) as [string, number][];
  const loading = [change, wh, pat, kind, wait, spill, srv, ai, box].some((x) => x.loading);
  const top0 = [...(pat.rows || [])].sort((x, y) => (usd(y, "est_usd_list") ?? 0) - (usd(x, "est_usd_list") ?? 0))[0];
  const h = perf ? (qNow != null || hours != null ? say("Queries cost ", B(qNow != null ? cash(qNow) : "–"), ", stood still ", B(hours != null ? hrs(hours) : "–"), " and wrote ", B(gbNow != null ? gb(gbNow) : "–"), " to slow disk.") : missing("How queries run", kind.why || "not in this export")) : w ? say("Warehouses cost ", B(cash(w.cur)), changeParts(w.cur, w.prev), ...rest.flatMap(([n, v], i) => [i ? ", " : "; ", `${n} `, B(cash(v))]), ".") : missing("The cost of compute", change.why || "not in this export");
  const idleF = p.findingsById.sf_wh_idle_minutes;
  const total = [...flags.values()].reduce((s, x) => s + x.crit, 0);
  return (
    <MainTab p={p} topic={TOPIC} ids={idsOfArea(p, area)} loading={loading} h={h}
      facts={<>
        {perf && <Fact k="The costliest pattern" v={top0 ? cash(usd(top0, "est_usd_list") ?? 0) : money(null, pat.why)} n={top0 ? shapeNameOf(String(top0.query_parameterized_hash || ""), top0, f.window).name : undefined} onClick={() => p.goTo({ tab: "compute-queries" })} />}
        <Fact k={`Queries stood still, ${days} days`} v={hours != null ? hrs(hours) : money(null, wait.why)} n={waits[0] && waits[0].h > 0 ? `most on ${waits[0].name}` : undefined} onClick={() => p.goTo({ tab: "compute-waiting" })} />
        {!perf && <Fact k="Idle compute" v={idleF && idleF.money && idleF.money.usd != null ? cash(Number(idleF.money.usd)) : money(null, "not priced or not in this export")} n="paid while no query ran" onClick={() => p.goTo({ tab: "compute-warehouses" })} />}
        {perf && <Fact k="Written to slow disk" v={gbNow != null ? gb(gbNow) : money(null, spill.why)} n={spill.rows ? n1(spill.rows.length, "query pattern") : undefined} onClick={() => p.goTo({ tab: "compute-slow" })} />}
        {!perf && <Fact k="Checks with something critical" v={fmtInt(total)} n={`on the ${fmtInt(PAGES.length)} pages`} onClick={() => p.goTo({ tab: TOPIC, subtab: "checks" })} />}
      </>}
      title={perf ? "Each page of Performance, and what takes the most on it" : "Each page of Compute, and what takes the most on it"}
      picture={<>
        <div className="k-wcards">{cards.filter((c) => PAGES.some((x) => x.id === c.topic) && !(perf && c.part)).map((c, at) => {
          const t = PAGES.find((x) => x.id === c.topic)!, fl = flags.get(c.topic)!, max = Math.max(...c.items.map((x) => x.value), 0);
          return (
            <article className="k-wcard" key={c.topic + (c.part || "")} style={{ borderTopColor: kindColour(at) }}>
              <button type="button" className="k-wt" onClick={() => p.goTo({ tab: c.topic, subtab: c.part })}>{c.label || t.label} →</button>
              <div className="k-wv"><b>{c.value}</b><small>{c.why || c.note}</small></div>
              <ul>{c.items.map((x, k) => <li key={x.key}><span className="k-wn">{x.name}</span><b>{x.text}</b><i style={{ width: `${Math.max(2, (100 * x.value) / max)}%`, background: kindColour(at + k * 3) }} /></li>)}
                <li className="k-xs k-mut">{fl.crit || fl.warn ? `${fmtInt(fl.crit)} critical, ${n1(fl.warn, "warning")}` : "nothing flagged"}</li></ul>
            </article>
          );
        })}</div>
        {!perf && bars.length > 0 && <Section title="What each kind cost, before and now">{<ChangeBars rows={bars} fmt={cash} words={["before", "now"]} label="Spend of each kind of compute, before and now" />}</Section>}
      </>} />
  );
}

const checks = (area: Which) => (p: ScreenProps) => (p.findings.length ? <ChecksPart ids={idsOfArea(p, area)} p={p} /> : <LoadingRows rows={4} />);
const summary = (area: Which): Screen => ({ topic: TOPIC_OF[area], parts: [{ key: "main", label: "Overview", View: (p) => <Summary p={p} area={area} /> }, { key: "checks", label: "Checks", View: checks(area) }] });
export const screens: Screen[] = [summary("compute"), summary("performance")];
