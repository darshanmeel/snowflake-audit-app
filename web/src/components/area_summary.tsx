// web/src/components/area_summary.tsx -- an area's Summary sub-tab: one card per sub-tab with its key
// numbers, its top objects as bars and its checks as one status bar: a summary to read, not links.
// Built from the registry alone, so every area with checks on two or more sub-tabs gets one.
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
import { errorCode, fmtMoney } from "../format";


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

// Checks whose money is not the window's (whole months): never a Summary card's "in the window" figure.
const NOT_WINDOW = new Set(["cost_monthly_actuals", "sf_cost_month_end_forecast"]);

// 1-3 key facts for a sub-tab, from findings already loaded: the worst flagged check (else the lead) with its
// money and count, then the biggest money of another kind. Kinds are never added; a check that did not run gives none.
function keyFacts(rows: CkRow[], lead?: string): { facts: string[]; lead: string | null } {
  const ran = rows.filter((r) => !["NOT_ASSESSED", "ERROR"].includes(r.band) && !NOT_WINDOW.has(r.f.query_id));
  if (!ran.length) return { facts: [], lead: null };
  const flaggedWorst = ran.filter((r) => r.band === "CRITICAL" || r.band === "WARN").sort(worst)[0];
  const money = (r: CkRow) => r.impact ?? r.scope;
  const kindOf = (r: CkRow) => String(moneyKindOf(r.f) || "");
  const abs = (r: CkRow) => Math.abs(money(r) ?? 0);
  const pick = (flaggedWorst || ran.find((r) => r.f.query_id === lead)
    || [...ran].filter((r) => money(r) != null).sort((a, b) => abs(b) - abs(a))[0]
    || [...ran].sort((a, b) => (b.f.row_count ?? 0) - (a.f.row_count ?? 0))[0]) as CkRow;
  const out: string[] = [];
  const m = money(pick);
  const word = MONEY_WORD[kindOf(pick)];
  if (m != null && word) out.push(`${word} ${moneyText(pick.f.money, m)}${["spend", "context"].includes(kindOf(pick)) ? " in the window" : ""}`);
  const a = pick.f.affected;
  if (a && numOrZero(a.total) > 0) out.push(numOrZero(a.flagged) > 0 ? `${fmtInt(a.flagged)} of ${fmtInt(a.total)} ${a.noun} flagged` : `${fmtInt(a.total)} ${a.noun}, none flagged`);
  const other = ran.filter((r) => r !== pick && money(r) != null && MONEY_WORD[kindOf(r)] && MONEY_WORD[kindOf(r)] !== MONEY_WORD[kindOf(pick)])
    .sort((a2, b2) => abs(b2) - abs(a2))[0];
  if (other) out.push(`${MONEY_WORD[kindOf(other)]} ${moneyText(other.f.money, money(other)!)}`);
  return { facts: out.slice(0, 3), lead: pick.f.query_id };
}

// Name columns a check's rows can carry, most specific first.
const NAME_COLS = ["task_name", "pipe_name", "table_fqn", "object_fqn", "warehouse_name", "user_name", "role_name",
  "service_type", "query_tag", "policy_name", "share_name", "account_name", "name"];
const rowName = (r: Row): string | null => {
  for (const c of NAME_COLS) if (r[c] != null && r[c] !== "") return String(r[c]);
  if (r.database_name != null) return [r.database_name, r.schema_name, r.table_name].filter((x) => x != null && x !== "").join(".");
  const k = Object.keys(r).find((c) => c.endsWith("_name") && typeof r[c] === "string" && r[c]);
  return k ? String(r[k]) : null;
};

// A count column to rank by when the check has no money column, most telling first.
const COUNT_COLS = ["failed_runs", "failures", "failed_queries", "errors", "flagged_rows", "runs", "queries", "read_queries",
  "credits", "minutes", "hours", "files", "rows_changed", "row_count"];
const TOP_BARS = 5;

/** The lead check's top objects as bars: summed per name by its money (else a count column, else rows). */
function TopBars({ id, f, filters }: { id: string; f: Finding; filters?: Filters }) {
  // A flagged check lists its flagged objects only; the server filters, so the cap never hides one.
  const flaggedOnly = !!f.affected && numOrZero(f.affected.flagged) > 0;
  const st = useFindingData(id, filters ? filters.window : 30, filters ? filters.accountIds : undefined, 5000, flaggedOnly ? ["CRITICAL", "WARN"] : null) as any;
  const disc = st.phase === "ready" && st.data ? numOrZero(st.data.discount_pct) : 0;
  const rows: Row[] = st.phase === "ready" && st.data && st.data.rows ? st.data.rows.filter((r: Row) => !r.is_total_row) : [];
  if (st.phase === "loading") return <div className="as-bars-wait">…</div>;
  const money = f.money && f.money.column && f.money.unit !== "currency" ? f.money.column : null;
  const cnt = money ? null : COUNT_COLS.find((c) => rows.some((r) => r[c] != null && Number.isFinite(Number(r[c]))));
  const by = new Map<string, number>();
  rows.forEach((r) => {
    const n = rowName(r);
    if (!n) return;
    const v = money ? numOrZero(r[money]) * (1 - disc) : cnt ? numOrZero(r[cnt]) : 1;
    by.set(n, (by.get(n) || 0) + v);
  });
  const top = [...by.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, TOP_BARS);
  if (!top.length) return null;
  // Nothing to size them by (one row each): a list of names, not equal bars.
  if (!money && !cnt) {
    return flaggedOnly && top.every(([, v]) => v === 1)
      ? <ul className="as-names">{top.map(([n]) => <li key={n}>{n}</li>)}{by.size > top.length && <li className="muted">{`and ${fmtInt(by.size - top.length)} more`}</li>}</ul> : null;
  }
  const max = top[0][1] || 1;
  const unit = money ? "" : cnt ? ` ${cnt.replace(/_/g, " ")}` : " rows";
  const fmt = (v: number) => (money ? fmtMoney(v, v < 10 ? 2 : 0) : `${fmtInt(Math.round(v))}${unit}`);
  return (
    <div className="as-bars" role="img" aria-label={top.map(([n, v]) => `${n}: ${fmt(v)}`).join("; ")}>
      {top.map(([n, v]) => (
        <div key={n} className="as-bar">
          <span className="as-bar-name" title={n}>{n}</span>
          <span className="as-bar-track"><span className="as-bar-fill" style={{ width: `${Math.max(2, (100 * v) / max)}%` }} /></span>
          <span className="as-bar-val">{fmt(v)}</span>
        </div>
      ))}
    </div>
  );
}

/** The card's checks as one stacked bar: critical, warning, OK, no data, did not run. */
function StatusBar({ rows }: { rows: CkRow[] }) {
  const n = (f: (r: CkRow) => boolean) => rows.filter(f).length;
  const parts = [
    { k: "crit", label: "critical", v: n((r) => r.band === "CRITICAL") },
    { k: "warn", label: "warning", v: n((r) => r.band === "WARN") },
    { k: "ok", label: "OK", v: n((r) => !["CRITICAL", "WARN", "NOT_ASSESSED", "ERROR", "EMPTY_WINDOW", "EMPTY_FILTERS"].includes(r.band)) },
    { k: "empty", label: "no data", v: n((r) => r.band === "EMPTY_WINDOW" || r.band === "EMPTY_FILTERS") },
    { k: "na", label: "did not run", v: n((r) => r.band === "NOT_ASSESSED" || r.band === "ERROR") },
  ].filter((x) => x.v > 0);
  const total = rows.length || 1;
  return (
    <div className="as-status">
      <div className="as-status-bar" role="img" aria-label={parts.map((x) => `${x.v} ${x.label}`).join(", ")}>
        {parts.map((x) => <span key={x.k} className={`as-seg s-${x.k}`} style={{ width: `${(100 * x.v) / total}%` }} />)}
      </div>
      <div className="as-status-legend">{parts.map((x) => <span key={x.k}><i className={`as-dot s-${x.k}`} />{`${fmtInt(x.v)} ${x.label}`}</span>)}</div>
    </div>
  );
}

export function AreaSummary({ area, allFindingsIndex, filters, goTo, setVerdict }: Props) {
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
    const k = keyFacts(rows, s.lead);
    return { s, rows, flagged, ran, withData, facts: k.facts, lead: k.lead, counts: countsForIds(owned, s.ids) };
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

  return (
    <div className="cj-charts-2 as-grid">
      {cards.map(({ s, rows, flagged, ran, withData, facts, lead, counts }) => {
        // Critical and warning apart, so the card agrees with the sub-tab's badge (critical only).
        const split = [counts.critical ? `${fmtInt(counts.critical)} critical` : null, counts.warn ? `${fmtInt(counts.warn)} warning` : null]
          .filter(Boolean).join(" · ");
        const sub = !index ? "…"
          : !ran ? `– none of its ${fmtInt(s.ids.length)} checks ran in this export`
          : `${split || "none flagged"} of ${fmtInt(s.ids.length)} checks`
            + (ran < s.ids.length ? ` · ${fmtInt(s.ids.length - ran)} did not run` : "");
        return (
          <PatternCard key={s.key} title={s.label} sub={sub}>
            {index && facts.length > 0 && <div className="as-facts">{facts.map((t) => <span key={t}>{t}</span>)}</div>}
            {index && lead && index[lead] && <TopBars id={lead} f={index[lead]} filters={filters} />}
            {index && <StatusBar rows={rows} />}
            {index && ran > 0 && flagged.length > 0 && (
              <ul className="as-finds" aria-label="What it found, worst first">
                {flagged.slice(0, 3).map((x) => (
                  <li key={x.f.query_id}>
                    <i className={`as-dot s-${x.band === "CRITICAL" ? "crit" : "warn"}`} />
                    <button type="button" className="pf-link" onClick={() => goTo && goTo({ tab: area, subtab: s.key, focusQueryId: x.f.query_id })}>{getCheckLabel(x.f.query_id, x.f.title).title}</button>
                    <span className="muted">{foundWithFact(x.f, x.band)}</span>
                  </li>
                ))}
                {flagged.length > 3 && <li className="muted">{`and ${fmtInt(flagged.length - 3)} more flagged`}</li>}
              </ul>
            )}
            {index && ran > 0 && !flagged.length && withData > 0 && <div className="as-clean">{`${fmtInt(withData)} check${withData === 1 ? "" : "s"} with data, none flagged.`}</div>}
            {index && ran > 0 && !flagged.length && !withData && <div className="as-clean">{`No data in this window · ${fmtInt(ran)} check${ran === 1 ? "" : "s"} ran and found nothing`}</div>}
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
