// web/src/components/area_summary.tsx -- an area's Summary sub-tab: one card per sub-tab with how many
// of its checks are flagged and its worst three, each a link to that check on its own sub-tab. Built
// from the registry alone, so every area with checks on two or more sub-tabs gets one.
import React from "react";
import { fmtInt } from "../format";
import { AREA_REGISTRY, FAILURE_SOURCES, countsForIds, homeForQuery, visibleSubtabs } from "./tab_registry";
import { PatternCard } from "./primitives";
import { moneyKindOf } from "./waste_total";
import { getCheckLabel } from "./labels";
import { IMPACT_WORD, LIST_RANK, SevCell, foundWithFact, moneyText, rowOf } from "./checks_list";
import type { CkRow } from "./checks_list";
import type { Filters, Finding, GoToFn, Row } from "../types";
import { numOrZero, taskName, useFindingData } from "./hooks";
import { errorCode } from "../format";

const TOP = 3;

interface Props {
  area: string;
  filters?: Filters;
  dims?: any;
  allFindingsIndex?: Record<string, Finding> | null;
  goTo?: GoToFn | null;
  canDrill?: boolean;
  setVerdict?: (v: React.ReactNode) => void;
}

// Critical first, then the biggest $ impact, then warnings.
const worst = (x: CkRow, y: CkRow) => (LIST_RANK[x.band] ?? 5) - (LIST_RANK[y.band] ?? 5)
  || Math.abs(y.impact ?? 0) - Math.abs(x.impact ?? 0);

const MONEY_WORD: Record<string, string> = {
  spend: "Spend", context: "Spend", waste: "Possible waste", saving: "Possible saving",
  saving_month: "Possible saving / month", spend_month: "Storage / month", change: "Change",
};

// 1-3 key facts for a sub-tab, from findings already loaded: the lead check's money and count, then the
// biggest money of another kind. Different kinds are never added; a check that did not run gives none.
function keyFacts(rows: CkRow[], lead?: string): string[] {
  const ran = rows.filter((r) => !["NOT_ASSESSED", "ERROR"].includes(r.band));
  if (!ran.length) return [];
  const money = (r: CkRow) => r.impact ?? r.scope;
  const kindOf = (r: CkRow) => String(moneyKindOf(r.f) || "");
  const abs = (r: CkRow) => Math.abs(money(r) ?? 0);
  const pick = (ran.find((r) => r.f.query_id === lead)
    || [...ran].filter((r) => money(r) != null).sort((a, b) => abs(b) - abs(a))[0]
    || [...ran].sort((a, b) => (b.f.row_count ?? 0) - (a.f.row_count ?? 0))[0]) as CkRow;
  const out: string[] = [];
  const m = money(pick);
  const word = MONEY_WORD[kindOf(pick)];
  if (m != null && word) out.push(`${word} ${moneyText(pick.f.money, m)}${["spend", "context"].includes(kindOf(pick)) ? " in the window" : ""}`);
  const a = pick.f.affected;
  if (a && numOrZero(a.total) > 0) out.push(`${fmtInt(a.total)} ${a.noun} · ${fmtInt(a.flagged)} flagged`);
  else if (pick.f.row_count) out.push(`${fmtInt(pick.f.row_count)} rows`);
  const other = ran.filter((r) => r !== pick && money(r) != null && MONEY_WORD[kindOf(r)] && MONEY_WORD[kindOf(r)] !== MONEY_WORD[kindOf(pick)])
    .sort((a2, b2) => abs(b2) - abs(a2))[0];
  if (other) out.push(`${MONEY_WORD[kindOf(other)]} ${moneyText(other.f.money, money(other)!)}`);
  return out.slice(0, 3);
}

export function AreaSummary({ area, allFindingsIndex, goTo, canDrill = true, setVerdict }: Props) {
  const index = allFindingsIndex || null;
  const findings = index ? Object.values(index) : null;
  const subs = visibleSubtabs(area, findings).filter((s) => s.key !== "summary" && s.ids.length);
  const cards = subs.map((s) => {
    const owned = s.ids.map((id) => index && index[id]).filter(Boolean) as Finding[];
    const refs = new Set(s.refIds);
    const rows = owned.map((f) => rowOf(f, refs));
    const flagged = rows.filter((r) => r.band === "CRITICAL" || r.band === "WARN").sort(worst);
    const ran = rows.filter((r) => r.band !== "NOT_ASSESSED" && r.band !== "ERROR").length;
    // Ran but found nothing in the window: "no data", never "nothing flagged".
    const withData = rows.filter((r) => !["NOT_ASSESSED", "ERROR", "EMPTY_WINDOW", "EMPTY_FILTERS"].includes(r.band)).length;
    return { s, rows, flagged, ran, withData, facts: keyFacts(rows, s.lead), counts: countsForIds(owned, s.ids) };
  });

  const totalFlagged = cards.reduce((n, c) => n + c.flagged.length, 0);
  const totalChecks = cards.reduce((n, c) => n + c.s.ids.length, 0);
  const critical = cards.reduce((n, c) => n + c.counts.critical, 0);
  const anyRan = cards.some((c) => c.ran > 0);
  const verdict = index && !anyRan ? `None of this area's ${fmtInt(totalChecks)} checks ran in this export.`
    : index
    ? `${fmtInt(totalFlagged)} of ${fmtInt(totalChecks)} checks flagged across ${fmtInt(cards.length)} sub-tabs: `
      + `${fmtInt(critical)} critical, ${fmtInt(totalFlagged - critical)} warning.`
    : null;
  React.useEffect(() => { if (setVerdict) setVerdict(verdict); }, [verdict]);

  const open = (subtab: string, focusQueryId?: string) => {
    if (goTo) goTo({ tab: area, subtab, focusQueryId: focusQueryId || null });
  };

  return (
    <div className="cj-charts-2 as-grid">
      {cards.map(({ s, flagged, ran, withData, facts, counts }) => {
        // Critical and warning apart, so the card agrees with the sub-tab's badge (critical only).
        const split = [counts.critical ? `${fmtInt(counts.critical)} critical` : null, counts.warn ? `${fmtInt(counts.warn)} warning` : null]
          .filter(Boolean).join(" · ");
        const sub = !index ? "…"
          : !ran ? `– none of its ${fmtInt(s.ids.length)} checks ran in this export`
          : `${split || "none flagged"} of ${fmtInt(s.ids.length)} checks`
            + (ran < s.ids.length ? ` · ${fmtInt(s.ids.length - ran)} did not run` : "");
        return (
          <PatternCard key={s.key} title={s.label} sub={sub}
            link={canDrill ? `Open ${s.label} →` : null} onLink={() => open(s.key)}>
            {index && facts.length > 0 && <div className="as-facts">{facts.map((t) => <span key={t}>{t}</span>)}</div>}
            {index && ran > 0 && (flagged.length ? (
              <ul className="as-list">
                {flagged.slice(0, TOP).map((r) => {
                  const title = getCheckLabel(r.f.query_id, r.f.title).title;
                  const kind = String(moneyKindOf(r.f) || "");
                  const body = (
                    <React.Fragment>
                      <SevCell sev={r.sev} />
                      <span className="as-name">{title}</span>
                      <span className="as-found">
                        {foundWithFact(r.f, r.band)}
                        {r.impact != null && ` · ${moneyText(r.f.money, r.impact)} ${IMPACT_WORD[kind] || ""}`}
                      </span>
                    </React.Fragment>
                  );
                  return (
                    <li key={r.f.query_id}>
                      {canDrill
                        ? <button type="button" className="as-row" onClick={() => open(s.key, r.f.query_id)}>{body}</button>
                        : <div className="as-row">{body}</div>}
                    </li>
                  );
                })}
                {flagged.length > TOP && <li className="as-more">{`+ ${fmtInt(flagged.length - TOP)} more flagged`}</li>}
              </ul>
            ) : <div className="as-clean">{withData
              ? `Nothing flagged in ${fmtInt(withData)} of ${fmtInt(s.ids.length)} checks`
              : `No data in this window · ${fmtInt(ran)} check${ran === 1 ? "" : "s"} ran and found nothing`}</div>)}
          </PatternCard>
        );
      })}
    </div>
  );
}

// Every area whose checks sit on two or more sub-tabs opens on its Summary.
export function summaryAreas(): string[] {
  return Object.keys(AREA_REGISTRY).filter((k) => AREA_REGISTRY[k].subtabs.some((s) => s.key === "summary"));
}


// ─────────── Failures: every source of failure on one page. The checks keep their own homes; each
// card lists a source's checks worst first and links to the check on its sub-tab. ───────────

export function FailuresPage({ allFindingsIndex, goTo, setVerdict, filters, dims }: Props) {
  const index = allFindingsIndex || null;
  // The things to fix, not just the checks: tasks failing now and the errors behind failed queries.
  const win = filters ? filters.window : 30, acct = filters ? filters.accountIds : null;
  const tf = useFindingData(index && index.sf_task_failures ? "sf_task_failures" : null, win, acct, 2000);
  const qe = useFindingData(index && index.sf_query_failed_by_error ? "sf_query_failed_by_error" : null, win, acct, 2000);
  const tRows: Row[] = tf.phase === "ready" && tf.data && tf.data.rows ? tf.data.rows : [];
  const failingNow = tRows.filter((r) => numOrZero(r.consecutive_failures) > 0).sort((a, b) => numOrZero(b.consecutive_failures) - numOrZero(a.consecutive_failures));
  const qRows: Row[] = qe.phase === "ready" && qe.data && qe.data.rows ? qe.data.rows : [];
  const byCode = new Map<string, number>();
  qRows.forEach((r) => { const k = r.error_code == null ? "?" : errorCode(r.error_code); byCode.set(k, (byCode.get(k) || 0) + numOrZero(r.failures)); });
  const qTotal = [...byCode.values()].reduce((a, v) => a + v, 0);
  const topCodes = [...byCode.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const detail: Record<string, React.ReactNode> = {
    "Task runs": failingNow.length ? <div className="as-detail">{`Failing now: ${failingNow.slice(0, 3).map((r) => `${String(taskName(dims, r.task_full_name || r.task_name)).split(".").pop()} (${fmtInt(r.consecutive_failures)} in a row${r.last_error_code ? `, error ${errorCode(r.last_error_code)}` : ""})`).join("; ")}${failingNow.length > 3 ? `; ${fmtInt(failingNow.length - 3)} more` : ""}.`}</div> : null,
    Queries: qTotal > 0 ? <div className="as-detail">{`${fmtInt(qTotal)} failed statements; top errors: ${topCodes.map(([c, n]) => `${c} ${Math.round((100 * n) / qTotal)}%`).join(", ")}.`}</div> : null,
  };
  const cards = FAILURE_SOURCES.map((src) => {
    const owned = src.ids.map((id) => index && index[id]).filter(Boolean) as Finding[];
    const rows = owned.map((f) => rowOf(f, new Set<string>()));
    const ran = rows.filter((r) => r.band !== "NOT_ASSESSED" && r.band !== "ERROR");
    const withData = ran.filter((r) => r.band !== "EMPTY_WINDOW" && r.band !== "EMPTY_FILTERS");
    return { src, rows: [...rows].sort(worst), ran: ran.length, withData: withData.length, counts: countsForIds(owned, src.ids) };
  });
  const crit = cards.reduce((n, c) => n + c.counts.critical, 0), warn = cards.reduce((n, c) => n + c.counts.warn, 0);
  const failing = cards.filter((c) => c.counts.critical + c.counts.warn > 0).map((c) => c.src.title.toLowerCase());
  const verdict = !index ? null : failing.length
    ? `Failures flagged in ${failing.length > 1 ? `${failing.slice(0, -1).join(", ")} and ${failing[failing.length - 1]}` : failing[0]}: ${fmtInt(crit)} critical and ${fmtInt(warn)} warning checks.`
    : "No failure check is flagged in this window.";
  React.useEffect(() => { if (setVerdict) setVerdict(verdict); }, [verdict]);
  const open = (id: string) => { const h = homeForQuery({ query_id: id }); if (goTo) goTo({ tab: h.tab, subtab: h.subtab, focusQueryId: id }); };
  return (
    <div className="cj-charts-2 as-grid">
      {cards.map(({ src, rows, ran, withData, counts }) => {
        const split = [counts.critical ? `${fmtInt(counts.critical)} critical` : null, counts.warn ? `${fmtInt(counts.warn)} warning` : null].filter(Boolean).join(" · ");
        const sub = !index ? "…" : !ran ? "– none of its checks ran in this export"
          : !withData ? "No data in this window" : split ? `${split} of ${fmtInt(src.ids.length)} checks` : "Nothing flagged";
        const home = homeForQuery({ query_id: src.ids[0] });
        const homeLabel = AREA_REGISTRY[home.tab] ? `${AREA_REGISTRY[home.tab].label}${home.subtab ? ` › ${(AREA_REGISTRY[home.tab].subtabs.find((x) => x.key === home.subtab) || { label: "" }).label}` : ""}` : "";
        return (
          <PatternCard key={src.title} title={src.title} sub={sub} link={homeLabel ? `${homeLabel} →` : null}
            onLink={() => goTo && goTo({ tab: home.tab, subtab: home.subtab })}>
            {detail[src.title]}
            {index && withData > 0 && (
              <ul className="as-list">
                {rows.filter((r) => !["NOT_ASSESSED", "ERROR", "EMPTY_WINDOW", "EMPTY_FILTERS"].includes(r.band)).map((r) => {
                  const kind = String(moneyKindOf(r.f) || "");
                  return (
                    <li key={r.f.query_id}>
                      <button type="button" className="as-row" onClick={() => open(r.f.query_id)}>
                        <SevCell sev={r.sev} />
                        <span className="as-name">{getCheckLabel(r.f.query_id, r.f.title).title}</span>
                        <span className="as-found">{foundWithFact(r.f, r.band)}{r.impact != null && ` · ${moneyText(r.f.money, r.impact)} ${IMPACT_WORD[kind] || ""}`}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </PatternCard>
        );
      })}
    </div>
  );
}
