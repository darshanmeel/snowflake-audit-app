// web/src/screens/cost-who.screen.tsx -- Cost > Who pays. Main tab: how much spend reaches a cost center, one picture of
// spend per cost center and the tags to set first. Sub-tabs: by user, by role, by warehouse, untagged, query tags.
import { fmtDayShort, fmtInt, fmtMoney, plainText } from "../format";
import { ActionList, Gap, LoadingBars, LoadingRows, ObjectLink, Take, UserName } from "../components/kit";
import type { Action } from "../components/kit";
import { CxBars, CxTable } from "../components/cx";
import { useCostCenterAllocation } from "../components/tag_rollup";
import { numOrZero, useDims, warehouseName } from "../components/hooks";
import { DrawerBus } from "../components/drawer";
import { BasisFoot, Band, ChecksPart, CutNote, Dash, Fact, Gone, PicTake, money, share } from "./cost_kit";
import { whoHeadline } from "./headline";
import { datesOf, kindCounts, useSrc, useUserTypes } from "./totals";
import type { Src } from "./totals";
import { SubSummary } from "./sub_summary";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const CHECKS = ["sf_chg_tag_based_allocation", "sf_chg_tag_coverage", "sf_cost_query_attribution_by_query_tag", "sf_chg_by_database_schema", "sf_chg_allocation_reconciliation",
  "sf_chg_idle_allocation", "sf_gov_tag_hygiene", "cost_chargeback_by_warehouse", "cost_chargeback_by_account", "sf_cost_query_attribution_by_user", "sf_chg_by_role",
  "sf_chg_by_warehouse_and_user_daily", "sf_chg_bi_dashboards", "sf_chg_dbt_models"];
const open = (id: string, col?: string, val?: string) => () => DrawerBus.open({ id, col, val } as any);
const isTrue = (v: unknown) => v === true || v === "true" || v === 1;
const usdOf = (r: Row, s: Src, col: string) => (r[col] == null ? null : numOrZero(r[col]) * (1 - s.disc));

/** The split by cost center, from the rollup the old pages read, so the figure is the same everywhere. */
export function useSplit(p: ScreenProps) {
  const cc = useCostCenterAllocation(p.filters);
  const d: Row | null = cc.phase === "ready" ? cc.data : null;
  const ok = !!d && d.outcome === "ok_rows";
  const by: Row[] = ok ? d!.by_value || [] : [];
  const total = ok ? numOrZero(d!.total && d!.total.usd) : null;
  const none = by.filter((e) => e.value === "__untagged__").reduce((a, e) => a + numOrZero(e.metrics && e.metrics.usd), 0);
  const centers = by.filter((e) => e.value !== "__untagged__" && numOrZero(e.metrics && e.metrics.usd) > 0).map((e) => ({ name: String(e.value), usd: numOrZero(e.metrics.usd) })).sort((a, b) => b.usd - a.usd || a.name.localeCompare(b.name));
  const why = cc.phase === "error" ? cc.error : d && !ok ? String(d.not_assessed_reason || (d.outcome === "ok_empty_window" ? "no spend carries a cost-center tag in this period" : "no cost-center split in this export")) : null;
  return { loading: cc.phase === "loading", ok, total, none, centers, why, pct: ok && total ? (100 * none) / total : null, cut: ok && d!.cut_sources && d!.cut_sources.length ? d!.cut_sources.join(", ") : null };
}

function Main(p: ScreenProps) {
  const { filters, meta, findingsById: by } = p;
  const sp = useSplit(p), cov = useSrc("sf_chg_tag_coverage", filters, by), rec = useSrc("sf_chg_allocation_reconciliation", filters, by);
  const usr = useSrc("sf_cost_query_attribution_by_user", filters, by), role = useSrc("sf_chg_by_role", filters, by), qt = useSrc("sf_cost_query_attribution_by_query_tag", filters, by);
  const dates = datesOf(meta, filters.window);
  const loading = sp.loading || cov.loading;
  // First to tag: the untagged warehouse with the most spend.
  const whs = (cov.rows || []).filter((r) => String(r.object_type).toUpperCase() === "WAREHOUSE" && !isTrue(r.is_tagged) && usdOf(r, cov, "est_usd_list") != null && usdOf(r, cov, "est_usd_list")! > 0)
    .sort((a, b) => numOrZero(b.est_usd_list) - numOrZero(a.est_usd_list) || String(a.object_name).localeCompare(String(b.object_name)));
  const whUntaggedTotal = whs.reduce((a, r) => a + usdOf(r, cov, "est_usd_list")!, 0);
  // Query cost run as the SYSTEM user (tasks and refreshes), of the cost of all users.
  const urows = (usr.cut ? [] : usr.rows || []).filter((r) => r.row_kind === "user");
  const sysRow = urows.find((r) => String(r.user_name).toUpperCase() === "SYSTEM");
  const userTotal = urows.reduce((a, r) => a + numOrZero(r.est_attributed_usd_list), 0);
  const tot = (rec.rows || []).find((r) => isTrue(r.is_total_row));
  const traced = tot && tot.unallocated_pct != null ? 100 - numOrZero(tot.unallocated_pct) : null;
  const keep = 1 - rec.disc;
  const h = loading ? null : whoHeadline({ untaggedPct: sp.pct, untagged: sp.ok ? sp.none : null, total: sp.total, why: sp.why });

  const acts: Action[] = [];
  const kw = (r: Row, kind: string) => String(r.object_name || kind);
  whs.slice(0, 3).forEach((r, i) => acts.push({
    key: `wh${i}`, group: "Warehouses without a cost center", do: <>Tag warehouse <ObjectLink kind="warehouse" name={kw(r, "")} id={null} /> with a cost center</>, kind: "ask", amount: fmtMoney(usdOf(r, cov, "est_usd_list")!, 0),
    basis: `billed spend, ${dates.days} days`, effort: "10 min", why: `${share((100 * usdOf(r, cov, "est_usd_list")!) / whUntaggedTotal)} of the spend of untagged warehouses`,
    steps: ["Ask for the owner and the cost center.", `Set your cost-center tag on the warehouse: ALTER WAREHOUSE ${kw(r, "")} SET TAG <your cost-center tag> = '<cost center>'.`],
    acts: <button type="button" className="k-btn" onClick={open("sf_chg_tag_coverage", "object_name", kw(r, ""))}>Open the row</button>,
  }));
  const noOwner = (role.rows || []).filter((r) => !r.cost_tag_value && numOrZero(r.est_attributed_usd_list) > 0).sort((a, b) => numOrZero(b.est_attributed_usd_list) - numOrZero(a.est_attributed_usd_list))[0];
  const untagQ = (qt.rows || []).find((r) => r.row_kind === "untagged");
  if (untagQ && usdOf(untagQ, qt, "est_attributed_usd_list")) acts.push({
    key: "qt", group: "The same money, seen by query and by role", do: `Set a query tag in the ${fmtInt(untagQ.queries)} queries that send none`, kind: "ask", amount: fmtMoney(usdOf(untagQ, qt, "est_attributed_usd_list")!, 0), basis: `spend of queries, ${dates.days} days`, effort: "1 h",
    why: `${fmtInt(untagQ.users)} users, ${fmtInt(untagQ.warehouses_used)} warehouses`, steps: ["Set a query tag in the jobs that send none, starting with the service users.", "ALTER USER <service user> SET QUERY_TAG = 'team=<team>;cost_center=<cost center>';"],
  });
  if (noOwner) acts.push({
    key: "role", group: "The same money, seen by query and by role", do: <>Name a cost owner for role <ObjectLink kind="role" name={String(noOwner.role_name)} id={null} /></>, kind: "ask", amount: fmtMoney(usdOf(noOwner, role, "est_attributed_usd_list")!, 0), basis: `spend of its queries, ${dates.days} days`, effort: "30 min",
    why: `${fmtInt(noOwner.queries)} queries; first of the roles without a cost tag`, steps: ["Give the role a cost owner, or move its users to team roles."],
  });

  const items = sp.ok ? [{ key: "none", label: "No cost center", value: sp.none, valueText: fmtMoney(sp.none, 0), share: sp.total ? share((100 * sp.none) / sp.total) : undefined, tone: "hatch" as const },
    ...sp.centers.slice(0, 8).map((c) => ({ key: c.name, label: c.name, value: c.usd, valueText: fmtMoney(c.usd, 0), share: sp.total ? share((100 * c.usd) / sp.total) : undefined, tone: "c1" as const })),
    ...(sp.centers.length > 8 ? [{ key: "rest", label: `${fmtInt(sp.centers.length - 8)} other cost centers`, value: sp.centers.slice(8).reduce((a, c) => a + c.usd, 0), valueText: fmtMoney(sp.centers.slice(8).reduce((a, c) => a + c.usd, 0), 0), tone: "other" as const }] : [])] : [];
  const biggest = items.length ? [...items].sort((a, b) => b.value - a.value)[0] : null;
  return (
    <div className="k-mainp">
      <Band h={h} text={loading ? "…" : undefined} sub={`${dates.days} days, billed spend; storage and transfer are not split`}
        facts={<>
          <Fact k={whs[0] ? `First to tag: warehouse ${whs[0].object_name}` : "First to tag"} v={whs[0] ? fmtMoney(usdOf(whs[0], cov, "est_usd_list")!, 0) : cov.loading ? "…" : <Dash why={cov.why || "every spending warehouse has a tag"} />} n={whs[0] ? `billed spend, ${dates.days} days, no cost center` : undefined} />
          <Fact k="Run as SYSTEM, no person" v={sysRow && userTotal ? share((100 * numOrZero(sysRow.est_attributed_usd_list)) / userTotal) : usr.loading ? "…" : <Dash why={usr.cut ? "the list is cut by the export, no share is taken" : usr.why || "no SYSTEM row"} />} n={sysRow ? `${fmtMoney(usdOf(sysRow, usr, "est_attributed_usd_list")!, 0)} of ${fmtMoney(userTotal * (1 - usr.disc), 0)} query cost` : undefined} />
          <Fact k="Can be traced to a user or object" v={traced != null ? share(traced) : rec.loading ? "…" : <Dash why={rec.why || "no total row"} />} n={tot ? `${fmtMoney((numOrZero(tot.est_billed_usd_list) - numOrZero(tot.est_unallocated_usd_list)) * keep, 0)} of ${fmtMoney(numOrZero(tot.est_billed_usd_list) * keep, 0)} billed` : undefined} />
        </>} />
      {loading ? <LoadingBars /> : sp.ok ? (
        <section className="k-sec">
          <PicTake title={biggest && biggest.key === "none" ? `No cost center is the largest group: ${fmtMoney(sp.none, 0)} of ${fmtMoney(sp.total!, 0)}` : `${biggest ? biggest.label : "A cost center"} pays the most; ${share(sp.pct || 0)} reaches none`} of={`billed spend by cost center, ${dates.days} days; hatched: no tag on the warehouse or the query`} />
          <CxBars items={items} ariaLabel="Spend by cost center" />
          {sp.cut && <p className="k-xs k-mut k-cutnote">{`The export cut ${sp.cut} at its row limit, so tagged spend can read low.`}</p>}
        </section>
      ) : <Gone title="Spend by cost center is not shown" why={sp.why} />}
      <SubSummary p={p} topic="cost-who" />
      <section className="k-sec">
        <ActionList actions={acts} rule="largest first in each group." worth="Worth" groups={{ "Warehouses without a cost center": `spend, ${dates.days} days, billed`, "The same money, seen by query and by role": `spend of queries, ${dates.days} days` }} dataTo={dates.asOf}
          go={<button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "fix-first" })}>All fixes</button>} />
      </section>
      <BasisFoot basis={dates.basis} partial={dates.partialDay ? fmtDayShort(dates.partialDay) : null} />
    </div>
  );
}

// ─────────── By user: direct cost and the share of idle time
function ByUser(p: ScreenProps) {
  const s = useSrc("sf_chg_idle_allocation", p.filters, p.findingsById), ut = useUserTypes(p.filters, p.findingsById);
  if (s.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  if (!s.rows) return <><Band text="Cost per user is not shown" /><Gone title="No users to list" why={s.why} /></>;
  const rows = s.rows.filter((r) => r.row_kind === "user").sort((a, b) => numOrZero(b.est_loaded_usd_list) - numOrZero(a.est_loaded_usd_list) || String(a.user_name).localeCompare(String(b.user_name)));
  const top = rows[0];
  const loaded = s.cut ? null : rows.reduce((a, r) => a + numOrZero(r.est_loaded_usd_list) * (1 - s.disc), 0);
  return (
    <div>
      <Band text={top ? `${top.user_name} carries the most: ${fmtMoney(numOrZero(top.est_loaded_usd_list) * (1 - s.disc), 0)} with its share of idle time` : "No user has a cost"} sub={kindCounts(rows.map((r) => String(r.user_name)), ut.types) || "User kinds are not in this export: people and services are not told apart"} />
      <Take title="Cost per user, on its queries and with its share of idle time" of="direct: its own queries; with idle share: plus idle time and cloud services" />
      <CxTable ariaLabel="Cost per user" chart="With idle share" cols={[{ label: "User" }, { label: "Direct", num: true }, { label: "With idle share", num: true }, { label: "Main warehouse" }]}
        rows={rows.map((r) => ({ key: String(r.user_name), onOpen: open("sf_chg_idle_allocation", "user_name", String(r.user_name)),
          cells: [<UserName key="u" name={String(r.user_name)} type={ut.types ? ut.types.get(String(r.user_name)) : null} />, money(usdOf(r, s, "est_direct_usd_list")), money(usdOf(r, s, "est_loaded_usd_list")), r.main_warehouse_name ? <ObjectLink key="w" kind="warehouse" name={String(r.main_warehouse_name)} goTo={p.goTo} /> : <Gap>not recorded</Gap>] }))}
        n={20} noun="users" foot={<span>{s.cut ? `${fmtInt(rows.length)} users listed` : `${fmtInt(rows.length)} users · ${fmtMoney(loaded!, 0)} with idle share`}</span>} />
      <CutNote s={s} />
    </div>
  );
}

// ─────────── By role
function ByRole(p: ScreenProps) {
  const s = useSrc("sf_chg_by_role", p.filters, p.findingsById);
  if (s.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  if (!s.rows) return <><Band text="Cost per role is not shown" /><Gone title="No roles to list" why={s.why} /></>;
  const rows = [...s.rows].sort((a, b) => numOrZero(b.est_attributed_usd_list) - numOrZero(a.est_attributed_usd_list) || String(a.role_name).localeCompare(String(b.role_name)));
  const none = rows.filter((r) => !r.cost_tag_value);
  const noneUsd = none.reduce((a, r) => a + numOrZero(r.est_attributed_usd_list) * (1 - s.disc), 0);
  return (
    <div>
      <Band text={s.cut ? "The export cut the roles, so no count or total is taken from the list" : `${fmtInt(none.length)} of ${fmtInt(rows.length)} roles have no cost owner: ${fmtMoney(noneUsd, 0)} of query cost`} />
      <Take title="Query cost per role"  />
      <CxTable ariaLabel="Cost per role" chart="Query cost" cols={[{ label: "Role" }, { label: "Cost owner" }, { label: "Queries", num: true }, { label: "Query cost", num: true }]}
        rows={rows.map((r) => ({ key: String(r.role_name), onOpen: open("sf_chg_by_role", "role_name", String(r.role_name)),
          cells: [<ObjectLink key="r" kind="role" name={String(r.role_name)} id={null} />, r.cost_tag_value ? String(r.cost_tag_value) : <Gap>none</Gap>, fmtInt(r.queries), money(usdOf(r, s, "est_attributed_usd_list"))] }))}
        n={20} noun="roles" />
      <CutNote s={s} />
    </div>
  );
}

// ─────────── By warehouse: spend and the cost center it carries
function ByWarehouse(p: ScreenProps) {
  const s = useSrc("cost_chargeback_by_warehouse", p.filters, p.findingsById), cov = useSrc("sf_chg_tag_coverage", p.filters, p.findingsById), dims = useDims();
  if (s.loading || cov.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  if (!s.rows) return <><Band text="Spend per warehouse is not shown" /><Gone title="No warehouses to list" why={s.why} /></>;
  const tag = new Map<string, string | null>();
  (cov.rows || []).filter((r) => String(r.object_type).toUpperCase() === "WAREHOUSE").forEach((r) => tag.set(String(r.object_name), r.cost_tag_value ? String(r.cost_tag_value) : null));
  const rows = [...s.rows].sort((a, b) => numOrZero(b.usd_list) - numOrZero(a.usd_list));
  const named = rows.map((r) => ({ r, name: r.is_other ? `${fmtInt(r.pooled_count || 0)} other warehouses` : String(r.warehouse_id) === "0" ? "cloud services, no warehouse" : String(warehouseName(dims, r.warehouse_id)) }));
  const total = rows.reduce((a, r) => a + numOrZero(r.usd_list) * (1 - s.disc), 0);
  return (
    <div>
      <Band text={total == null ? "The export cut the warehouses, so no total is taken from the list" : `${fmtMoney(total, 0)} billed over ${fmtInt(rows.length)} warehouse rows`} />
      <Take title="Billed spend per warehouse and the cost center it carries" of="billed spend includes idle time; a warehouse with no tag is shown as none" />
      <CxTable ariaLabel="Spend per warehouse" chart="Billed" cols={[{ label: "Warehouse" }, { label: "Cost center" }, { label: "Billed", num: true }, { label: "Change", num: true }, { label: "Before", num: true }, { label: "Share", num: true }]}
        rows={named.map(({ r, name }) => ({ key: `${r.warehouse_id}|${name}`, onOpen: r.is_other ? null : open("cost_chargeback_by_warehouse", "warehouse_id", String(r.warehouse_id)),
          cells: [<span key="n">{name}{String(r.warehouse_id) !== "0" && !r.is_other && <span className="k-xs k-mut">{` (${r.warehouse_id})`}</span>}</span>,
            r.is_other || String(r.warehouse_id) === "0" ? "" : tag.get(name) ? tag.get(name) : tag.has(name) ? <Gap>none</Gap> : <Gap>not recorded</Gap>, money(usdOf(r, s, "usd_list")), r.change_usd_list == null ? <Dash why="no period before" /> : `${numOrZero(r.change_usd_list) >= 0 ? "+" : "−"}${fmtMoney(Math.abs(usdOf(r, s, "change_usd_list") ?? 0), 0)}${r.change_pct != null && Math.abs(numOrZero(r.change_pct)) < 1000 ? ` (${numOrZero(r.change_pct) >= 0 ? "+" : "−"}${Math.round(Math.abs(numOrZero(r.change_pct)))}%)` : ""}`, r.prev_usd_list == null ? <Dash why="no period before" /> : money(usdOf(r, s, "prev_usd_list")), r.share_of_total_pct != null ? share(numOrZero(r.share_of_total_pct)) : <Dash />] }))}
        n={20} noun="warehouses" foot={<span>{total == null ? `${fmtInt(rows.length)} rows listed` : `${fmtInt(rows.length)} rows · ${fmtMoney(total, 0)}`}</span>} />
      <CutNote s={s} />
    </div>
  );
}

// ─────────── Untagged: what has no cost tag, by kind of object
function Untagged(p: ScreenProps) {
  const s = useSrc("sf_chg_tag_coverage", p.filters, p.findingsById);
  if (s.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  if (!s.rows) return <><Band text="Tag coverage is not shown" /><Gone title="No objects to list" why={s.why} /></>;
  const kinds = new Map<string, { n: number; nu: number; usd: number; uusd: number }>();
  s.rows.forEach((r) => {
    const k = String(r.basis || r.object_type || "").toUpperCase(), v = usdOf(r, s, "est_usd_list") ?? 0, g = kinds.get(k) || { n: 0, nu: 0, usd: 0, uusd: 0 };
    g.n += 1; g.usd += v; if (!isTrue(r.is_tagged)) { g.nu += 1; g.uusd += v; }
    kinds.set(k, g);
  });
  const items = [...kinds.entries()].map(([k, g]) => ({ key: k, label: `${k.toLowerCase()}s · ${fmtInt(g.nu)} of ${fmtInt(g.n)} untagged`, value: g.uusd, valueText: fmtMoney(g.uusd, 0), share: `of ${fmtMoney(g.usd, 0)}`, tone: "c1" as const }));
  return (
    <div>
      <Band text={`${fmtInt([...kinds.values()].reduce((a, g) => a + g.nu, 0))} spending objects carry no cost tag`} />
      <Take title="Each kind of object is its own split of the same spend" />
      <CxBars items={items} ariaLabel="Untagged spend by kind of object" />
      <CutNote s={s} />
    </div>
  );
}

// ─────────── Query tags
function QueryTags(p: ScreenProps) {
  const s = useSrc("sf_cost_query_attribution_by_query_tag", p.filters, p.findingsById);
  if (s.loading) return <><Band text="…" /><LoadingRows rows={6} /></>;
  if (!s.rows) return <><Band text="Spend per query tag is not shown" /><Gone title="No query tags to list" why={s.why} /></>;
  const rows = [...s.rows].sort((a, b) => numOrZero(b.est_attributed_usd_list) - numOrZero(a.est_attributed_usd_list));
  const untagged = rows.find((r) => r.row_kind === "untagged");
  return (
    <div>
      <Band text={untagged ? `${fmtInt(untagged.queries)} queries send no query tag: ${fmtMoney(numOrZero(untagged.est_attributed_usd_list) * (1 - s.disc), 0)} of query cost` : "Every query sends a query tag"} />
      <Take title="Query cost per query tag" of="query cost leaves out idle time" />
      <CxTable ariaLabel="Query cost per query tag" chart="Query cost" cols={[{ label: "Query tag" }, { label: "Queries", num: true }, { label: "Users", num: true }, { label: "Query cost", num: true }]}
        rows={rows.map((r) => ({ key: String(r.query_tag), cells: [<span key="t" className="k-mono">{plainText(r.query_tag)}</span>, fmtInt(r.queries), fmtInt(r.users), money(usdOf(r, s, "est_attributed_usd_list"))] }))} n={20} noun="query tags" />
      <CutNote s={s} />
    </div>
  );
}

export const screen: Screen = {
  topic: "cost-who",
  parts: [
    { key: "main", label: "Overview", View: Main },
    { key: "user", label: "By user", View: ByUser },
    { key: "role", label: "By role", View: ByRole },
    { key: "wh", label: "By warehouse", View: ByWarehouse },
    { key: "untag", label: "Untagged", View: Untagged },
    { key: "qt", label: "Query tags", View: QueryTags },
    { key: "checks", label: "Checks", View: (p) => <ChecksPart ids={CHECKS} p={p} /> },
  ],
  replaces: { "cost.chargeback": "main", "cost.who": "user", tags: "untag" },
};
