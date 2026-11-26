// web/src/screens/compute-containers.screen.tsx -- Compute > Containers: one row per compute pool (spend before and now, hours up, what runs on
// it), then notebooks, models, apps, what is open to the internet and the functions. Parts of a pool's spend are "within" it, never added.
import { fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { DrawerBus } from "../components/drawer";
import { LoadingRows } from "../components/kit";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { coveredDays } from "../range_store";
import { datesOf, useSrc } from "./totals";
import { B, GoPart, MainTab, SubTab, cash, changeParts, checksPart, desc, idsOf, n1, say, sumOf, tab, totalOf, usd } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { isOn, num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "compute-containers";
const P: Col = { k: "compute_pool_name", label: "Compute pool" };
const NOW: Col = { k: "est_current_usd_list", label: "Spend" }, WAS: Col = { k: "est_previous_usd_list", label: "Before" }, WITHIN: Col = { k: "est_within_usd_list", label: "Within its pool" }, WHY: Col = { k: "reasons", label: "To know" };
const top = (rows: Row[], k: string) => [...rows].sort(desc(k))[0];

const NB: Block[] = [{ id: "sf_ai_notebook_runtime_by_notebook", noun: ["notebook and user", "notebooks and users"], sort: "billed_hours", keyCol: "notebook_name", cols: [{ k: "notebook_name", label: "Notebook" }, { k: "user_name", label: "Who", link: "user" }, P, { k: "billed_hours", label: "Billed" }, { k: "execution_hours", label: "Ran code" }, { k: "active_days", label: "Days" }, WITHIN, WHY],
  title: (rows) => { const w = top(rows, "billed_hours"), b = num(w.billed_hours), e = num(w.execution_hours); return b ? `Notebook ${w.notebook_name} was billed ${fmtInt(Math.round(b))} h${e != null ? ` and ran code for ${fmtInt(Math.round(e))} h` : ""}` : null; } }];
const MODELS: Block[] = [{ id: "sf_ai_model_serving_spend", noun: ["model version", "model versions"], sort: "est_within_usd_list", keyCol: "model_name", cols: [{ k: "model_name", label: "Model" }, { k: "model_version_name", label: "Version" }, P, { k: "invocation_type", label: "Call" }, { k: "active_hours", label: "Up", kind: "hours" }, { k: "invocations", label: "Calls" }, { k: "users", label: "Users" }, WITHIN, WHY] }];
const APPS: Block[] = [
  { id: "sf_cost_native_app_inventory", noun: ["native app", "native apps"], sort: "est_within_usd_list", cols: [{ k: "app_name", label: "Native app" }, { k: "owner", label: "Owner", link: "role" }, { k: "is_disabled", label: "Disabled" }, { k: "upgrade_state", label: "Upgrade" }, { k: "age_days", label: "Age, days" }, { k: "active_days", label: "Days used" }, { k: "est_within_usd_list", label: "Compute" }, { k: "est_storage_usd_month", label: "Storage a month" }, WHY] },
  { id: "sf_cost_native_app_spend", noun: ["app and service", "apps and services"], sort: "est_current_usd_list", cols: [{ k: "app_name", label: "Native app" }, { k: "service_type", label: "Service" }, NOW, WAS, { k: "active_days_pct", label: "Days active" }, { k: "est_storage_usd_month", label: "Storage a month" }] },
  { id: "sf_obj_streamlit_notebooks", noun: ["app", "apps"], cols: [{ k: "app_fqn", label: "Streamlit app or notebook", link: "object", width: "minmax(180px, 2fr)" }, { k: "app_type", label: "Kind" }, { k: "app_owner", label: "Owner", link: "role" }, { k: "query_warehouse", label: "Warehouse", link: "warehouse" }, { k: "granted_roles", label: "Who may open it" }, { k: "public_access", label: "Open to everyone" }, WHY] },
];
const NET: Block[] = [{ id: "sf_ai_spcs_public_endpoints", noun: ["service", "services"], cols: [{ k: "service_full_name", label: "Service", link: "object", width: "minmax(180px, 2fr)" }, { k: "row_kind", label: "Row" }, { k: "service_owner", label: "Owner", link: "role" }, P, { k: "is_running", label: "Running" }, { k: "reachable", label: "Reachable" }, { k: "owner_can_bind", label: "May open to the internet" }, { k: "bind_via", label: "Through" }, { k: "public_granted_on", label: "Public since" }] }];
const FUN: Block[] = [{ id: "sf_obj_udfs_procedures", noun: ["function or procedure", "functions and procedures"], sort: "calls", n: 20, keyCol: "object_fqn", cols: [{ k: "object_fqn", label: "Function or procedure", link: "object", width: "minmax(200px, 2fr)" }, { k: "object_type", label: "Kind" }, { k: "language", label: "Language" }, { k: "runtime_version", label: "Runtime" }, { k: "external_access", label: "Reaches outside" }, { k: "admin_owner", label: "Admin owns it" }, { k: "calls", label: "Calls" }, { k: "last_call", label: "Last call" }, WHY] }];
const GAPS: Block[] = [{ id: "sf_ai_spcs_costs_outside_pools", noun: ["row", "rows"], keyCol: "row_label", cols: [{ k: "row_label", label: "What" }, { k: "row_kind", label: "Row" }, P, { k: "block_storage_gb_avg", label: "Disk" }, { k: "snapshot_gb_avg", label: "Snapshots" }, { k: "internal_transfer_compute_pool_gb", label: "Moved inside" }, WHY] }];
const POOL = "sf_ai_snowpark_container_services", EMPTY = "sf_ai_spcs_pool_no_live_service", CONF = "sf_ai_compute_pools_config";
const IDS = [POOL, EMPTY, CONF, ...idsOf(NB, MODELS, APPS, NET, FUN, GAPS)];

interface Pool { name: string; now: number | null; was: number | null; up: number | null; always: number | null; empty: number | null; emptyH: number | null; live: number | null; status: unknown; stop: number | null; nodes: string | null; kind: string | null; family: string | null; owner: string | null; why: string | null }
function usePools(p: ScreenProps) {
  const s = useSrc(POOL, p.filters, p.findingsById), e = useSrc(EMPTY, p.filters, p.findingsById), c = useSrc(CONF, p.filters, p.findingsById);
  const em = new Map((e.rows || []).map((r) => [String(r.compute_pool_name), r])), cm = new Map((c.rows || []).map((r) => [String(r.compute_pool_name), r]));
  const list = (s.rows || []).map((r): Pool => {
    const k = String(r.compute_pool_name), x = em.get(k), f = cm.get(k);
    return { name: k, now: usd(r, "est_current_usd_list"), was: usd(r, "est_previous_usd_list"), up: num(r.active_hours), always: num(r.always_on_pct), empty: x ? usd(x, "est_wasted_usd_list") : null, emptyH: x ? num(x.idle_hours) : null, live: x ? num(x.live_services) : null, status: r.status,
      stop: f ? num(f.auto_suspend_secs) : null, nodes: f && f.min_nodes != null ? `${f.min_nodes} to ${f.max_nodes}` : null, kind: f ? String(f.pool_kind || "") : null, family: f ? f.instance_family || null : null, owner: f ? f.owner || null : null, why: f ? f.reasons || null : null };
  }).sort((a, b) => (b.now ?? -1) - (a.now ?? -1));
  return { s, e, c, list, loading: s.loading || e.loading || c.loading };
}
const openPool = (name: string) => DrawerBus.open({ id: POOL, col: "compute_pool_name", val: name } as any);
const Up = ({ h, of }: { h: number | null; of: number }) => (h == null ? <>–</> : <><span className="k-tk-up"><i style={{ width: `${Math.min(100, (100 * h) / of)}%` }} /></span> <span className="k-num">{fmtInt(Math.round(h))}</span></>);
const diff = (x: Pool) => (x.now != null && x.was != null ? x.now - x.was : null);
const sign = (v: number) => `${v >= 0 ? "+" : "−"}${cash(Math.abs(v))}`;

function Main(p: ScreenProps) {
  const w = usePools(p), hours = coveredDays(p.filters.window) * 24;
  const now = totalOf(w.s, (r) => usd(r, "est_current_usd_list")), was = totalOf(w.s, (r) => usd(r, "est_previous_usd_list"));
  const fresh = w.list.filter((x) => (x.was ?? 0) === 0 && (x.now ?? 0) > 0), old = w.list.filter((x) => !fresh.includes(x));
  const freshUsd = fresh.reduce((a, x) => a + (x.now ?? 0), 0), empty = totalOf(w.e, (r) => usd(r, "est_wasted_usd_list")), always = w.list.filter((x) => (x.always ?? 0) >= 99);
  // A pool is new only when there is an earlier period at all to have run in.
  const known = was != null && was > 0 && fresh.length > 0;
  const worst = w.list.filter((x) => x.empty).sort((a, b) => b.empty! - a.empty!)[0];
  const h = now == null ? missing("The cost of containers", w.s.why || "the list is cut") : !w.list.length ? say("No compute pool ran in this period.") : say("Containers cost ", B(cash(now)), changeParts(now, was), ...(known ? ["; ", B(n1(fresh.length, "new pool")), ` ${fresh.length === 1 ? "is" : "are"} `, B(cash(freshUsd)), " of it"] : []), ".");
  const max = Math.max(1, ...w.list.map((x) => Math.max(x.now ?? 0, x.was ?? 0)));
  const rows = (l: Pool[], n: number, hot: boolean) => l.slice(0, n).map((x) => ({ key: x.name, onOpen: () => openPool(x.name), cells: [
    x.name,
    <span className="k-tk-segbar" title={`before ${x.was == null ? "–" : cash(x.was)}, now ${x.now == null ? "–" : cash(x.now)}`}><i className="k-light" style={{ width: `${(78 * Math.min(x.was ?? 0, x.now ?? 0)) / max}%`, minWidth: 0 }} /><i style={{ width: `${(78 * Math.max(0, (x.now ?? 0) - (x.was ?? 0))) / max}%`, minWidth: 0, background: hot ? "var(--accent)" : undefined }} /></span>,
    x.now == null ? "–" : cash(x.now), diff(x) == null ? "–" : sign(diff(x)!), x.live == null ? "not recorded" : x.live > 0 ? n1(x.live, "service") : "no service", <Up h={x.up} of={hours} />] }));
  const group = (title: string, l: Pool[], n: number, hot: boolean) => ({ key: title, head: title, total: cash(l.reduce((a, x) => a + (x.now ?? 0), 0)), rows: rows(l, n, hot) });
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={w.loading} h={h}
      facts={<>
        <Fact k={`Change on the ${datesOf(p.meta, p.filters.window).days} days before`} v={now != null && was != null ? sign(now - was) : money(null, w.s.why)} n={was != null ? `from ${cash(was)}` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "all" })} />
        <Fact k="Ran with nothing on it" v={w.e.rows ? (w.e.cut ? money(null, "the list is cut") : money(empty ?? 0)) : money(null, w.e.why)} n={worst ? `most on pool ${worst.name}` : "possible waste"} onClick={() => p.goTo({ tab: TOPIC, subtab: "all" })} />
        <Fact k="Up every hour" v={w.s.rows ? n1(always.length, "pool") : money(null, w.s.why)} n={always.length ? `${cash(always.reduce((a, x) => a + (x.now ?? 0), 0))} spend` : undefined} />
      </>}
      title={known && now != null && was != null && now > was ? `${n1(fresh.length, "new pool")} make${fresh.length === 1 ? "s" : ""} ${cash(freshUsd)} of the spend` : w.list.length ? `${w.list[0].name} is the costliest pool: ${cash(w.list[0].now ?? 0)}` : "No compute pool ran"}
      go={<GoPart p={p} topic={TOPIC} part="all">{`All ${fmtInt(w.list.length)}`}</GoPart>}
      picture={!w.s.rows ? <Gone title="Compute pools are not shown" why={w.s.why} /> : w.list.length ? (
        <CxTable ariaLabel="Compute pools, before and now" noun="pools" minWidth={900} cols={[{ label: "Compute pool" }, { label: "Spend: before (light) and the rise", width: "minmax(260px, 2.2fr)" }, { label: "Now", num: true }, { label: "Change", num: true }, { label: "Runs on it" }, { label: `Up, of ${fmtInt(hours)} h`, width: "190px" }]}
          groups={known ? [group(`${n1(fresh.length, "new pool")}`, fresh, 5, true), ...(old.length ? [group(`${n1(old.length, "older pool")}`, old, 4, false)] : [])] : [group("All pools", w.list, 9, false)]} />) : <p className="k-sm k-mut k-none">The check ran and found no pool.</p>} />
  );
}
function All(p: ScreenProps) {
  const w = usePools(p), hours = coveredDays(p.filters.window) * 24, empty = sumOf(w.e.rows, (r) => usd(r, "est_wasted_usd_list"));
  return (
    <SubTab p={p} title={w.loading ? "…" : !w.s.rows ? "Compute pools are not shown" : `${n1(w.list.length, "compute pool")}${empty ? `; ${cash(empty)} ran with nothing on it` : ""}`}>
      <section className="k-sec">{w.loading ? <LoadingRows rows={6} /> : !w.s.rows ? <Gone title="Not shown" why={w.s.why} /> : (
        <CxTable ariaLabel="All compute pools" noun="pools" n={60} minWidth={1200} cols={[{ label: "Compute pool" }, { label: "Kind" }, { label: "Machine" }, { label: "Nodes" }, { label: "Stops after", num: true }, { label: "Spend", num: true }, { label: "Before", num: true }, { label: "Ran empty", num: true }, { label: `Up, of ${fmtInt(hours)} h`, width: "180px" }, { label: "Owner" }, { label: "To know", width: "minmax(160px, 2fr)" }]}
          rows={w.list.map((x) => ({ key: x.name, status: x.status, onOpen: () => openPool(x.name), cells: [x.name, x.kind ? x.kind.replace(/_/g, " ") : "–", x.family || "–", x.nodes || "–", x.stop == null ? "–" : x.stop === 0 ? "never" : `${fmtInt(x.stop)} s`, x.now == null ? "–" : cash(x.now), x.was == null ? "–" : cash(x.was), x.empty == null ? "–" : cash(x.empty), <Up h={x.up} of={hours} />, x.owner || "–", x.why || "–"] }))} foot="– is not recorded: the role cannot see that pool's settings, or the check has no row for it." />)}
      </section>
    </SubTab>
  );
}
const isOpen = (r: Row) => isOn(r.reachable) || isOn(r.owner_can_bind);
NET[0].title = (rows) => { const o = rows.filter(isOpen); return o.length ? `${n1(o.length, "service or role", "services or roles")} can be open to the internet` : null; };

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "all", label: "All pools", View: All }, tab("nb", "Notebooks", NB), tab("models", "Models", MODELS), tab("apps", "Apps", APPS), tab("net", "Internet", NET), tab("fn", "Functions", FUN), tab("gaps", "Storage & gaps", GAPS), checksPart(TOPIC, IDS)],
  replaces: { "ai.apps": "apps", "ai.serving": "models" },
};
