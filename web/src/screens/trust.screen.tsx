// web/src/screens/trust.screen.tsx -- Trust: what the audit saw of the account: the checks that finished, the rows it could judge, the warehouses its role
// sees, whether the figures tie to the bill and how fresh each source is. The counts come from the findings themselves, however many there are.
import { fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { DrawerBus } from "../components/drawer";
import { ActionList, Btn } from "../components/kit";
import type { Action } from "../components/kit";
import { getCheckLabel } from "../components/labels";
import { CoverageCouldntPanel, CoverageLimitsPanel, CoverageSourcesPanel } from "../tabs/tab_coverage";
import { Band, BasisFoot, Fact, Gone, money } from "./cost_kit";
import { missing } from "./headline";
import { datesOf, useSrc } from "./totals";
import { B, GoPart, Section, SubTab, cash, checksPart, n1, say, sumOf, tab, totalOf, usd } from "./topic_kit";
import type { Block } from "./topic_kit";
import { num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Finding, Row } from "../types";

const COVER = "sf_cost_resource_monitor_coverage", FRESH = "sf_cost_source_freshness", SELF = "cost_audit_self_usage", BILL = "sf_cost_invoice_vs_metered";
const FR: Block[] = [{ id: FRESH, noun: ["source", "sources"], sort: "lag_hours", n: 30, keyCol: "source_view", cols: [{ k: "source_view", label: "Source" }, { k: "source_schema", label: "In" }, { k: "feed_kind", label: "Kind" }, { k: "newest_time", label: "Newest row", kind: "text" }, { k: "lag_hours", label: "Behind" }, { k: "expected_latency_hours", label: "Allowed" }, { k: "reasons", label: "To know", width: "minmax(180px, 2fr)" }], title: (rows) => { const ok = rows.filter((r) => r.status === "OK"); return `${fmtInt(ok.length)} of ${n1(rows.length, "source")} are on time`; } }];
const SELF_B: Block[] = [{ id: SELF, noun: ["warehouse", "warehouses"], sort: "est_audit_usd_list", cols: [{ k: "warehouse_name", label: "Warehouse", link: "warehouse" }, { k: "matched_client_application", label: "Found by" }, { k: "matched_statement_count", label: "Statements" }, { k: "matched_duration_secs", label: "Run time" }, { k: "matched_share_pct", label: "Of the warehouse" }, { k: "est_audit_usd_list", label: "Spend" }, { k: "last_query_time", label: "Last", kind: "day" }], title: (rows) => { const m = sumOf(rows, (r) => usd(r, "est_audit_usd_list")); return m != null ? `The audit itself cost ${cash(m)}` : null; } }];
const hiddenRow = (r: Row) => r.not_assessed_reason === "not_in_show_warehouses";
const HID: Block[] = [{ id: COVER, noun: ["warehouse", "warehouses"], sort: "est_window_usd_list", n: 60, keyCol: "warehouse_name", keep: hiddenRow, cols: [{ k: "warehouse_name", label: "Hidden warehouse", link: "warehouse" }, { k: "warehouse_id", label: "Id", kind: "text" }, { k: "window_credits", label: "Credits" }, { k: "est_window_usd_list", label: "Spend" }], title: (rows, s) => `${fmtInt(rows.length)} of ${n1(s.rows!.length, "warehouse")} bill, but the role cannot see their settings`, empty: "The role sees every warehouse." }];

// A check whose every row could not be judged did not run, whatever its outcome says.
export const ranOk = (f: Finding) => f.outcome !== "not_assessed" && f.outcome !== "error" && f.outcome != null && f.not_assessed?.code !== "all_rows_not_assessed";
/** Rows no check could judge, and all rows, over the checks that ran. */
export function judged(list: Finding[]): { rows: number; not: number; checks: number } {
  let rows = 0, not = 0, checks = 0;
  list.filter(ranOk).forEach((f) => { const c = f.status_counts || {}, n = Number(c.NOT_ASSESSED || 0); rows += Number(f.row_count || 0); not += n; if (n) checks += 1; });
  return { rows, not, checks };
}
function Lines({ lines }: { lines: { k: string; ok: number; of: number; note?: string; go?: () => void }[] }) {
  return (
    <div className="k-tk-trust">
      {lines.map((l) => [
        <span key={l.k}>{l.go ? <button type="button" className="k-textlink" onClick={l.go}>{l.k}</button> : l.k}</span>,
        <span key={`${l.k}b`} className="k-tk-upw" role="img" aria-label={`${l.k}: ${fmtInt(l.ok)} of ${fmtInt(l.of)}`}><i style={{ width: `${l.of ? (100 * l.ok) / l.of : 0}%` }} /></span>,
        <b key={`${l.k}n`} className="k-num">{`${fmtInt(l.ok)} of ${fmtInt(l.of)}`}</b>, <span key={`${l.k}t`} className="k-sm k-mut">{l.note}</span>])}
    </div>
  );
}
function Main(p: ScreenProps) {
  const cov = useSrc(COVER, p.filters, p.findingsById), fr = useSrc(FRESH, p.filters, p.findingsById), bill = useSrc(BILL, p.filters, p.findingsById), d = datesOf(p.meta, p.filters.window);
  const all = p.findings, ok = all.filter(ranOk), j = judged(all), hid = (cov.rows || []).filter(hiddenRow), hUsd = totalOf(cov, (r) => usd(r, "est_window_usd_list"), hiddenRow), onTime = (fr.rows || []).filter((r) => r.status === "OK").length, go = (part: string) => () => p.goTo({ tab: "trust", subtab: part });
  const billTotal = (bill.rows || []).find((r) => r.is_total_row === true || r.usage_type === "ALL CREDITS"), gapPct = billTotal && billTotal.credit_gap_pct != null ? num(billTotal.credit_gap_pct) : null;
  const h = !all.length ? missing("What the audit saw", "no check in this export") : hid.length && cov.rows ? say("Not all of it: ", B(fmtInt(hid.length)), ` of ${n1(cov.rows.length, "warehouse")} ${hid.length === 1 ? "is" : "are"} hidden`, ...(hUsd != null ? [", ", B(cash(hUsd))] : []), ".") : ok.length < all.length ? say("Not all of it: ", B(n1(all.length - ok.length, "check")), ` of ${fmtInt(all.length)} did not finish.`) : say("Yes: all ", B(fmtInt(all.length)), " checks finished and nothing is known to be hidden.");
  const bad = all.filter((f) => !ranOk(f)), why = new Map<string, Finding[]>();
  bad.forEach((f) => { const k = (f.not_assessed && f.not_assessed.label) || (f.outcome === "error" ? "failed in the export" : "did not run"); why.set(k, [...(why.get(k) || []), f]); });
  const acts: Action[] = [
    ...(hid.length ? [{ key: "hidden", do: "Let the audit role see the hidden warehouses", why: `${n1(hid.length, "warehouse")} are missing from the size, load and limit checks`, kind: "risk" as const, amount: `${fmtInt(hid.length)} of ${fmtInt(cov.rows!.length)}`, basis: hUsd != null ? `${cash(hUsd)} of spend not judged` : undefined, effort: "10 min", steps: ["Grant the audit role MONITOR on these warehouses, or MANAGE WAREHOUSES on the account.", "Export again: the settings, size and limit checks then judge them."], acts: <Btn onClick={go("hidden")}>Their names</Btn> }] : []),
    ...[...why].sort((a, b) => b[1].length - a[1].length).slice(0, 4).map(([k, l]): Action => ({ key: k, do: `Look at what ${n1(l.length, "check")} could not read: ${getCheckLabel(l[0].query_id, l[0].title).title}`, why: k, kind: "risk", amount: n1(l.length, "check"), basis: `of ${fmtInt(all.length)}`, effort: null, steps: [String((l[0].not_assessed && l[0].not_assessed.requires) || "See what each of these checks needs, then export again.")], acts: <Btn onClick={go("judged")}>What did not run</Btn> })),
  ];
  return (
    <div className="k-mainp">
      {cov.loading || fr.loading ? <Band text="…" /> : <Band h={h} facts={<>
        <Fact k="Checks that finished" v={`${fmtInt(ok.length)} of ${fmtInt(all.length)}`} n={bad.length ? "the others are never read as clean" : "every one"} onClick={go("judged")} />
        <Fact k="Invoice against our total" v={gapPct != null ? `${gapPct >= 0 ? "+" : "−"}${Math.abs(gapPct).toFixed(1)}%` : money(null, bill.why || "not recorded")} n="see Ties to the bill" onClick={go("bill")} />
        <Fact k="Rows that could not be judged" v={`${fmtInt(j.not)} of ${fmtInt(j.rows)}`} n={`in ${n1(j.checks, "check")}`} onClick={go("judged")} />
      </>} />}
      <Section title={hid.length && cov.rows ? `The warehouses have the widest gap: ${fmtInt(hid.length)} of ${fmtInt(cov.rows.length)} are hidden` : "What was seen, of what there is"} go={hid.length ? <GoPart p={p} topic="trust" part="hidden">Their names</GoPart> : undefined}>
        <Lines lines={[...(cov.rows ? [{ k: "Warehouses the role sees", ok: cov.rows.length - hid.length, of: cov.rows.length, note: hid.length ? `${fmtInt(hid.length)} bill, but are hidden` : "all of them", go: go("hidden") }] : []), { k: "Checks that finished", ok: ok.length, of: all.length, note: bad.length ? [...why.keys()][0] : "all of them", go: go("judged") }, { k: "Rows that could be judged", ok: j.rows - j.not, of: j.rows, note: j.not ? `${fmtInt(j.not)} not judged` : "all of them" }, ...(fr.rows ? [{ k: "Sources on time", ok: onTime, of: fr.rows.length, note: onTime === fr.rows.length ? "all of them" : `${fmtInt(fr.rows.length - onTime)} behind`, go: go("fresh") }] : [])]} />
        {!cov.rows && !cov.loading && <Gone title="Hidden warehouses are not counted" why={cov.why} />}
      </Section>
      <section className="k-sec"><ActionList actions={acts} rule="what a grant repairs first, then what the checks could not read, the most checks first." dataTo={d.asOf} empty="Nothing is missing that this export knows of." /></section>
      <BasisFoot basis={d.basis} />
    </div>
  );
}
const dims = {} as any;
const Old = (title: string, V: (props: any) => any) => (p: ScreenProps) => <div><Band text={title} /><div className="k-oldblock"><V goTo={p.goTo} filters={p.filters} meta={p.meta || {}} allFindingsIndex={p.findingsById} dims={dims} /></div></div>;
function Bill(p: ScreenProps) {
  const ids = p.findings.map((f) => f.query_id).filter((id) => /reconcil|chargeback_by_service|monthly_actuals|invoice/.test(id));
  return <SubTab p={p} title="Where our total meets the bill"><Section title={`${n1(ids.length, "check")} compare figures with what Snowflake bills`}><CxTable ariaLabel="Checks that tie to the bill" noun="checks" cols={[{ label: "Check", width: "minmax(260px, 3fr)" }, { label: "Rows", num: true }, { label: "Result" }]} empty="No check in this export compares with the bill." rows={ids.map((id) => { const f = p.findingsById[id]; return { key: id, onOpen: () => DrawerBus.open({ id } as any), cells: [getCheckLabel(id, f.title).title, fmtInt(Number(f.row_count || 0)), ranOk(f) ? "ran" : (f.not_assessed && f.not_assessed.label) || "did not run"] }; })} /></Section></SubTab>;
}

export const screen: Screen = {
  topic: "trust",
  parts: [{ key: "main", label: "Overview", View: Main }, tab("hidden", "Hidden warehouses", HID), { key: "judged", label: "Not judged", View: Old("What did not run, and how to get access", CoverageCouldntPanel) }, { key: "bill", label: "Ties to the bill", View: Bill }, tab("fresh", "How fresh", FR), { key: "limits", label: "Cannot see", View: Old("What no export of Snowflake can show", CoverageLimitsPanel) }, { key: "sources", label: "Sources", View: Old("Every source the audit reads, and whether this role could", CoverageSourcesPanel) }, tab("cost", "Cost of the audit", SELF_B), checksPart("trust", [FRESH, SELF, COVER])],
  replaces: { "coverage.sources": "sources", "coverage.couldnt": "judged", "coverage.limits": "limits" },
};
