// web/src/screens/obj-lineage.screen.tsx -- Objects > Lineage: what breaks when an object changes, the explorer, sensitive copies and every
// link. Declared links come from views, copied links from what queries really wrote.
import { fmtInt } from "../format";
import { CxBars } from "../components/cx";
import { openProfile } from "../components/profile";
import { Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { useSrc } from "./totals";
import { B, GoPart, MainTab, checksPart, idsOf, n1, say, shortName, tab } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { LineageLook } from "./lin_look";
import { num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const TOPIC = "obj-lineage";
const T: Col = { k: "table_fqn", label: "Table", link: "table", width: "minmax(180px, 2fr)" };
const bad = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";
const BREAKS: Block[] = [
  { id: "sf_lin_blast_radius", noun: ["object", "objects"], sort: "total_dependents", cols: [{ k: "source_fqn", label: "Object", link: "table", width: "minmax(180px, 2fr)" }, { k: "source_type", label: "Kind" }, { k: "source_owner", label: "Owner", link: "role" }, { k: "direct_dependents", label: "Built right on it" }, { k: "total_dependents", label: "In all" }, { k: "max_depth", label: "Steps down" }, { k: "dependent_databases", label: "Databases" }, { k: "dependent_kinds", label: "Kinds" }, { k: "reasons", label: "To know" }],
    title: (rows) => { const w = [...rows].sort((a, b) => (num(b.total_dependents) ?? 0) - (num(a.total_dependents) ?? 0))[0]; return `${shortName(w.source_fqn)} is the one most is built on: ${fmtInt(num(w.total_dependents) ?? 0)} objects`; } },
  { id: "sf_lin_table_flows", noun: ["table", "tables"], sort: "feeds_tables", cols: [T, { k: "feeds_tables", label: "Feeds" }, { k: "fed_by_tables", label: "Fed by" }, { k: "writers", label: "Writers" }, { k: "sample_targets", label: "Into, for example", width: "minmax(160px, 1.6fr)" }, { k: "last_written", label: "Last filled" }, { k: "reasons", label: "To know" }] },
  { id: "sf_obj_broken_views", noun: ["view", "views"], sort: "dependents", cols: [{ k: "object_fqn", label: "View", link: "table", width: "minmax(180px, 2fr)" }, { k: "missing_refs", label: "Points at", width: "minmax(160px, 1.6fr)" }, { k: "missing_count", label: "Missing" }, { k: "unseen_count", label: "Not visible" }, { k: "dependents", label: "Built on it" }, { k: "reasons", label: "To know" }] },
];
const SENS: Block[] = [
  { id: "sf_acc_sensitive_reach", noun: ["table", "tables"], sort: "readers", cols: [T, { k: "sensitive_columns", label: "Sensitive columns" }, { k: "masked_columns", label: "Masked" }, { k: "readers", label: "Can read it" }, { k: "people_readers", label: "People" }, { k: "reasons", label: "To know" }] },
];
const LINKS: Block[] = [
  { id: "sf_lin_copied_links", noun: ["link", "links"], sort: "queries", n: 40, keyCol: "source_fqn", cols: [{ k: "source_fqn", label: "From", link: "table", width: "minmax(180px, 2fr)" }, { k: "target_fqn", label: "Into", link: "table", width: "minmax(180px, 2fr)" }, { k: "columns", label: "Columns" }, { k: "queries", label: "Queries" }, { k: "writers", label: "Writers" }, { k: "last_written", label: "Last filled" }], title: (rows, s) => `${fmtInt(s.total || rows.length)} links queries really made` },
  { id: "sf_lin_declared_links", noun: ["link", "links"], n: 40, keyCol: "source_fqn", cols: [{ k: "source_fqn", label: "From", link: "table", width: "minmax(180px, 2fr)" }, { k: "source_kind", label: "Kind" }, { k: "target_fqn", label: "Into", link: "table", width: "minmax(180px, 2fr)" }, { k: "target_kind", label: "Kind" }], title: (rows, s) => `${fmtInt(s.total || rows.length)} links a view or a dynamic table declares` },
  { id: "sf_use_related_tables", noun: ["pair", "pairs"], sort: "shared_queries", n: 20, cols: [T, { k: "related_fqn", label: "Read together with", link: "table" }, { k: "shared_queries", label: "Queries" }, { k: "users", label: "Users" }, { k: "last_at", label: "Last" }] },
];
const VIEWS: Block[] = [{ id: "sf_lin_unused_views", noun: ["view", "views"], sort: "age_days", cols: [{ k: "view_fqn", label: "View", link: "table", width: "minmax(180px, 2fr)" }, { k: "view_owner", label: "Owner", link: "role" }, { k: "is_secure", label: "Secure" }, { k: "age_days", label: "Age, days" }, { k: "reasons", label: "Why" }] }, { id: "access_views_inventory", noun: ["view", "views"], keyCol: "view_name", cols: ["view_catalog", "view_schema", "view_name", "is_materialized", "definition_chars", "references_mask_or_filter"] }];
const IDS = idsOf(BREAKS, LINKS, VIEWS).concat("sf_acc_sensitive_reach");

function Main(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, br = useSrc("sf_lin_blast_radius", f, by), fl = useSrc("sf_lin_table_flows", f, by), bv = useSrc("sf_obj_broken_views", f, by), cp = useSrc("sf_lin_copied_links", f, by, 5000);
  const m = new Map<string, { built: number; feeds: number }>();
  (br.rows || []).forEach((r) => m.set(String(r.source_fqn), { built: num(r.total_dependents) ?? 0, feeds: 0 }));
  (fl.rows || []).forEach((r) => { const k = String(r.table_fqn), g = m.get(k) || { built: 0, feeds: 0 }; g.feeds = num(r.feeds_tables) ?? 0; m.set(k, g); });
  const top = [...m].filter(([, g]) => g.built + g.feeds > 0).sort((a, b) => b[1].built + b[1].feeds - a[1].built - a[1].feeds || a[0].localeCompare(b[0])), broken = (bv.rows || []).filter(bad), t = top[0];
  const h = !br.rows && !fl.rows ? missing("What depends on what", br.why || fl.why) : t ? say("Change table ", B(shortName(t[0])), ": ", ...(t[1].built ? [B(fmtInt(t[1].built)), ` ${t[1].built === 1 ? "object is" : "objects are"} built on it`] : []), ...(t[1].built && t[1].feeds ? [" and "] : []), ...(t[1].feeds ? ["it feeds ", B(n1(t[1].feeds, "table"))] : []), ...(broken.length ? ["; ", B(n1(broken.length, "view")), ` ${broken.length === 1 ? "is" : "are"} broken now`] : []), ".") : say("No object is known to depend on another.");
  return (
    <MainTab p={p} topic={TOPIC} ids={IDS} loading={br.loading || fl.loading || bv.loading} h={h}
      facts={<>
        <Fact k="Views that point at nothing" v={bv.rows ? fmtInt(broken.length) : money(null, bv.why)} n={bv.rows ? `of ${n1(bv.rows.length, "view")} checked` : undefined} onClick={() => p.goTo({ tab: TOPIC, subtab: "breaks" })} />
        <Fact k="Links queries made" v={cp.rows ? fmtInt(cp.total || cp.rows.length) : money(null, cp.why)} n="from what was really written" onClick={() => p.goTo({ tab: TOPIC, subtab: "links" })} />
        <Fact k="Tables that feed others" v={fl.rows ? fmtInt(fl.rows.filter((r) => (num(r.feeds_tables) ?? 0) > 0).length) : money(null, fl.why)} n={fl.rows ? `of ${n1(fl.rows.length, "table")} with a link` : undefined} />
      </>}
      title={t ? `${n1(top.length, "object")} carry others; these the most` : "What depends on what"} of="Built on it: views and dynamic tables, all steps down. Copied from it: tables queries fill from it, one step."
      go={<GoPart p={p} topic={TOPIC} part="explorer">Open the explorer</GoPart>}
      picture={top.length ? <CxBars ariaLabel="Objects others depend on" layout="grid" labelWidth={300} items={top.slice(0, 9).map(([k, g]) => ({ key: k, label: shortName(k), title: k, value: g.built + g.feeds, valueText: fmtInt(g.built + g.feeds), share: `${fmtInt(g.built)} built on it, ${fmtInt(g.feeds)} copied from it`, onClick: () => openProfile(p.goTo, "table", k) }))} /> : <Gone title="Dependencies are not shown" why={br.why || fl.why || "no link is recorded"} />} />
  );
}

export const screen: Screen = {
  topic: TOPIC,
  parts: [{ key: "main", label: "Overview", View: Main }, { key: "explorer", label: "Look at one object", View: LineageLook }, tab("breaks", "What breaks", BREAKS), tab("sens", "Who can read sensitive tables", SENS), tab("links", "All links", LINKS), tab("how", "Views", VIEWS), checksPart(TOPIC, IDS)],
  replaces: { "lineage.summary": "main", "lineage.explorer": "explorer", "lineage.dependencies": "breaks" },
};
