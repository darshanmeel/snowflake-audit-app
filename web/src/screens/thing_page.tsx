// web/src/screens/thing_page.tsx -- one thing (a warehouse, a query pattern, later a task, user, role, database): a headline, three facts, one
// picture, its fixes, and tabs of the checks that name it, each narrowed to it. Which checks those are comes from the server, so a
// new check with a row for it shows with no change here.
import { moneyText } from "../components/checks_list";
import React from "react";
import { fmtInt } from "../format";
import { getJson } from "../api";
import { ActionList, LoadingRows, kindOfMoney } from "../components/kit";
import type { Action } from "../components/kit";
import { CxTable } from "../components/cx";
import { DrawerBus } from "../components/drawer";
import { useNames } from "../components/names";
import { actionsOf } from "../components/finding_page";
import { useFindingData, useMultiFindingData } from "../components/hooks";
import { getCheckLabel } from "../components/labels";
import { Band, BasisFoot, Gone } from "./cost_kit";
import { datesOf, srcOf } from "./totals";
import type { Src } from "./totals";
import type { Headline } from "./headline";
import { BlockBody, Section, blockTitle, cash } from "./topic_kit";
import type { Block } from "./topic_kit";
import type { ScreenProps } from "./registry";
import type { Row } from "../types";

export interface Named { query_id: string; title: string; match_col: string | null; rows_total: number; status_counts: Record<string, number> | null; money: Row | null }
export interface ThingCtx { p: ScreenProps; id: string; named: Named[]; /** The rows of one check about this thing only. */ src: Record<string, Src> }
export interface ThingTab { key: string; label: string; blocks: Block[]; /** A picture over the checks. */ top?: (c: ThingCtx) => React.ReactNode }
export interface Thing {
  /** "Warehouse": the word before the name. */
  word: string;
  match: (id: string) => string[];
  /** The id the checks know, when a link carries another one. */
  resolve?: (id: string) => string;
  name?: (id: string, p: ScreenProps) => string;
  /** Where it lives, said under the headline: "Database X · schema Y". */
  where?: (id: string) => string | null;
  /** The checks the headline, the facts and the picture read. */
  reads: string[];
  headline: (c: ThingCtx) => Headline;
  facts: (c: ThingCtx) => React.ReactNode;
  picture: (c: ThingCtx) => { title: React.ReactNode; body: React.ReactNode } | null;
  tabs: ThingTab[];
  back: { tab: string; label: string };
}

/** Every check with rows for the thing, flagged first. */
function useNamed(match: string[], windowDays: number): { list: Named[] | null; error: string | null } {
  const [st, setSt] = React.useState<{ key: string; list: Named[] | null; error: string | null }>({ key: "", list: null, error: null });
  const key = `${windowDays}|${match.join("|")}`;
  React.useEffect(() => {
    let gone = false;
    getJson("/api/profile/checks", { match, window: windowDays, limit: 1 })
      .then((d: Row) => { if (!gone) setSt({ key, list: d.checks || [], error: null }); })
      .catch((e: Error) => { if (!gone) setSt({ key, list: null, error: e.message || String(e) }); });
    return () => { gone = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return st.key === key ? st : { list: null, error: null };
}
const valueOf = (match: string[], col: string | null) => { const m = match.find((x) => x.startsWith(`${col}:`)); return m ? m.slice(m.indexOf(":") + 1) : ""; };
/** The check's rows of this thing. A check that has none is empty, not missing; one that did not run says why. */
function useThingSrc(id: string, named: Named[], match: string[], p: ScreenProps): Src {
  const n = named.find((x) => x.query_id === id), f = p.findingsById[id];
  const st = useFindingData(n && n.match_col ? id : null, p.filters.window, p.filters.accountIds, 2000, null, false, n && n.match_col ? [`${n.match_col}:${valueOf(match, n.match_col)}`] : null);
  if (n) return srcOf(id, st, true);
  const none: Src = { id, loading: false, rows: null, data: null, disc: 0, why: "not in this export", shown: 0, total: 0, cut: false, empty: false, truncatedAt: null };
  if (!f) return none;
  if (f.outcome === "not_assessed" || f.outcome === "error" || f.not_assessed?.code === "all_rows_not_assessed") return { ...none, why: (f.not_assessed && f.not_assessed.label) || "the check did not run" };
  return { ...none, rows: [], why: null, empty: true };
}
const flags = (n: Named) => Number((n.status_counts && n.status_counts.CRITICAL) || 0) * 1000 + Number((n.status_counts && n.status_counts.WARN) || 0);

function useThingFixes(c: ThingCtx, match: string[], name: string): { loading: boolean; acts: Action[] } {
  const p = c.p, list = c.named.filter((n) => flags(n) > 0 && p.findingsById[n.query_id] && n.match_col).sort((a, b) => Math.sign(Number(flags(b) >= 1000) - Number(flags(a) >= 1000)) || Number((b.money && b.money.usd) || 0) - Number((a.money && a.money.usd) || 0)).slice(0, 5);
  // Headers (the fix text) are the same for every row; the amount and the reason come from the thing's own summary.
  const st = useMultiFindingData(list.map((n) => n.query_id), p.filters.window, p.filters.accountIds, 1, ["CRITICAL", "WARN"]);
  if (st.phase !== "ready") return { loading: list.length > 0, acts: [] };
  return { loading: false, acts: list.flatMap((n): Action[] => {
    const d = st.byId[n.query_id] && st.byId[n.query_id].data, f = p.findingsById[n.query_id];
    const a = d && d.header ? actionsOf(f, { ...d, header: { ...d.header, fix_sql: null } }, null)[0] : null;
    if (!a) return [];
    const m = n.money, kind = kindOfMoney(m && m.kind), usd = m && m.usd != null && !m.mixed_currency ? Number(m.usd) : null;
    return [{ ...a, key: n.query_id, kind: usd != null && kind ? kind : "risk", amount: usd != null && usd > 0 ? cash(usd) : "–", basis: usd != null && usd > 0 ? `this ${c.p.filters.window === 1 ? "day" : "period"}` : undefined, proof: a.proof, sql: null,
      why: `${getCheckLabel(n.query_id, n.title).title}: ${fmtInt(Number((n.status_counts || {}).CRITICAL || 0) + Number((n.status_counts || {}).WARN || 0))} of ${fmtInt(n.rows_total)} rows flagged`,
      acts: <button type="button" className="k-btn" onClick={() => DrawerBus.open({ id: n.query_id, col: n.match_col!, val: valueOf(match, n.match_col), label: name } as any)}>Open its rows</button> }];
  }) };
}

function Tab({ t, c, match }: { t: ThingTab; c: ThingCtx; match: string[] }) {
  return <>{t.top && t.top(c)}{t.blocks.map((b, i) => <OneBlock key={b.id + i} b={b} c={c} match={match} />)}</>;
}
function OneBlock({ b, c, match }: { b: Block; c: ThingCtx; match: string[] }) {
  const s = useThingSrc(b.id, c.named, match, c.p), n = c.named.find((x) => x.query_id === b.id);
  const own = { ...b, title: b.title || ((rows: Row[]) => (rows.length ? `${getCheckLabel(b.id).title}${rows.length > 1 ? `: ${fmtInt(rows.length)} ${b.noun ? b.noun[1] : "rows"}` : ""}` : null)) };
  // A block named for this object keeps that name when it is empty or missing too.
  let label = getCheckLabel(b.id).title;
  try { label = (b.title && b.title([], s)) || label; } catch (e) { /* a title that needs rows */ }
  if (s.rows && !s.rows.length) return <p className="k-sm k-mut k-none">{`${label}: nothing found`}</p>;
  return <Section title={blockTitle(own, s, label)} go={n && n.match_col ? <button type="button" className="k-textlink" onClick={() => DrawerBus.open({ id: b.id, col: n.match_col!, val: valueOf(match, n.match_col), label: c.id } as any)}>Open the check</button> : undefined}>{b.about && <p className="k-sm k-mut k-mb">{b.about}</p>}<BlockBody p={c.p} b={{ ...b, about: undefined, empty: "The check ran and has no row for it." }} s={s} /></Section>;
}
const KIND_WORD: Record<string, string> = { spend: "spend", spend_month: "spend a month", waste: "waste", saving_month: "saving a month", change: "change", context: "of the idle spend", balance: "balance" };
/** Its $ with what kind of money it is; "–" when no row of it could be judged, never $0. */
function amountOf(n: Named): string {
  const m = n.money, c = n.status_counts || {};
  const judged = Object.entries(c).some(([k, v]) => k !== "NOT_ASSESSED" && Number(v) > 0);
  if (!m || m.usd == null || m.mixed_currency || !judged) return "–";
  return `${moneyText(m as any, Number(m.usd))}${KIND_WORD[String(m.kind)] ? ` ${KIND_WORD[String(m.kind)]}` : ""}`;
}
function ThingChecks({ c, match, name }: { c: ThingCtx; match: string[]; name: string }) {
  const list = [...c.named].sort((a, b) => flags(b) - flags(a) || a.title.localeCompare(b.title));
  return <CxTable ariaLabel="Checks that name it" noun="checks" n={40} cols={[{ label: "Check", width: "minmax(260px, 3fr)" }, { label: "Its rows", num: true }, { label: "Flagged", num: true }, { label: "Amount", num: true }]}
    rows={list.map((n) => ({ key: n.query_id, status: flags(n) >= 1000 ? "critical" : flags(n) ? "warn" : undefined, onOpen: () => DrawerBus.open({ id: n.query_id, ...(n.match_col ? { col: n.match_col, val: valueOf(match, n.match_col), label: name } : {}) } as any),
      cells: [getCheckLabel(n.query_id, n.title).title, fmtInt(n.rows_total), fmtInt((flags(n) % 1000) + Math.floor(flags(n) / 1000)), amountOf(n)] }))} empty="No check names it." />;
}

export const thingTabs = (t: Thing): [string, string][] => [["main", "Overview"], ...t.tabs.map((x): [string, string] => [x.key, x.label]), ["checks", "Checks"]];
function Body({ thing, id, p, named, match, tab }: { thing: Thing; id: string; p: ScreenProps; named: Named[]; match: string[]; tab: string }) {
  const src: Record<string, Src> = {};
  thing.reads.forEach((q) => { src[q] = useThingSrc(q, named, match, p); }); // eslint-disable-line react-hooks/rules-of-hooks
  const c: ThingCtx = { p, id, named, src }, name = thing.name ? thing.name(id, p) : id;
  const fixes = useThingFixes(c, match, name), loading = Object.values(src).some((s) => s.loading);
  const h = loading ? null : thing.headline(c), pic = loading ? null : thing.picture(c), cur = thing.tabs.find((t) => t.key === tab), d = datesOf(p.meta, p.filters.window);
  return (
    <div className="k k-page">
      {loading ? <Band text="…" /> : <Band h={h} sub={thing.where ? thing.where(id) : null} facts={tab === "main" ? thing.facts(c) : undefined} />}
      {tab === "main" && (
        <div className="k-mainp">
          {loading ? <LoadingRows rows={5} /> : pic && <Section title={pic.title}>{pic.body}</Section>}
          <section className="k-sec">{fixes.loading ? <LoadingRows rows={3} /> : <ActionList actions={fixes.acts} dataTo={d.asOf} rule="critical first, then the largest amount. Not added up: the same money can be in two rows." empty="No check that names it flags it." />}</section>
        </div>
      )}
      {cur && <Tab key={cur.key} t={cur} c={c} match={match} />}
      {tab === "checks" && <Section title={`${fmtInt(named.length)} checks name it, ${fmtInt(named.filter((n) => flags(n) > 0).length)} flag it`}><ThingChecks c={c} match={match} name={name} /></Section>}
      <BasisFoot basis={d.basis} partial={null} />
    </div>
  );
}

export function ThingPage({ thing, id: given, p, tab }: { thing: Thing; id: string; p: ScreenProps; tab: string }) {
  useNames();
  const id = thing.resolve ? thing.resolve(given) : given;
  const match = thing.match(id), n = useNamed(match, p.filters.window);
  if (n.error) return <div className="k k-page"><Band text={`${thing.word} ${id}`} /><Gone title="Could not be loaded" why={n.error} /></div>;
  if (!n.list) return <div className="k k-page"><Band text="…" /><LoadingRows rows={6} /></div>;
  if (!n.list.length) return <div className="k k-page"><Band text={`${thing.word} ${thing.name ? thing.name(id, p) : id}: no check in this export names it`} /><p className="k-sm"><button type="button" className="k-textlink" onClick={() => p.goTo({ tab: thing.back.tab })}>{`Back to ${thing.back.label}`}</button></p></div>;
  return <Body key={`${thing.word}|${id}|${p.filters.window}|${n.list.length}`} thing={thing} id={id} p={p} named={n.list} match={match} tab={tab} />;
}
