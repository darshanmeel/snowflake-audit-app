// web/src/components/check_inline.tsx -- what opens under a row of a checks list: the check in short, its
// worst flagged objects (small ones folded into one line, never dropped), the fix cheapest first, how to
// read it, and All rows / Run in Snowflake / CSV. One open at a time; it replaces the side panel there.
import React from "react";
import { fmtInt, fmtMoney } from "../format";
import { useFindingData } from "./hooks";
import { planColumns } from "./columns";
import { buildEntitySummary, findDayColumn, metricValueText, RowsCsvButton, sortEntityGroups, statusColorVar } from "./finding_detail";
import type { FindingData } from "./finding_detail";
import { NameId } from "./blocks_2";
import { RunInSnowflakeButton } from "./run_in_snowflake";
import { fixesOf } from "./profile";
import { MarkDone } from "./fixes";
import type { FetchState, Filters, Finding } from "../types";

// Under this a flagged object's $ is folded into one "N more" line: still counted, just not listed.
const SMALL_USD = 50;
const firstSentence = (t: unknown) => { const s = String(t || "").trim(); const m = /^(.+?[.!?])(\s|$)/.exec(s); return m ? m[1] : s; };

export function CheckInline({ finding, filters, title }: { finding: Finding; filters: Filters; title: string }) {
  const id = finding.query_id;
  const state = useFindingData(id, filters.window, filters.accountIds, 2000) as FetchState<FindingData>;
  const data = state.phase === "ready" ? state.data : null;
  const ok = !!data && data.outcome === "ok_rows";
  const rows = ok ? (data!.rows || []) : [];
  const cols = ok ? (data!.columns || []) : [];
  const plan = React.useMemo(() => planColumns(cols, rows, data && data.discount_pct, data && data.order_by, id, data && data.header && data.header.entity_columns),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data]);
  const hasStatus = cols.some((c) => c.name === "status");
  const summary = React.useMemo(() => (ok ? buildEntitySummary(rows, plan, hasStatus, findDayColumn(cols)) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plan, ok]);
  const h: Record<string, any> = (data && data.header) || {};
  const groups = summary ? sortEntityGroups(summary.list, plan.keyMetric, hasStatus) : [];
  const flagged = groups.filter((g) => g.worstStatus === "CRITICAL" || g.worstStatus === "WARN");
  const list = flagged.length ? flagged : groups;
  // The key metric is the money column when it is $: small objects fold into one line.
  const isUsd = !!(plan.keyMetric && finding.money && plan.keyMetric.name === finding.money.column && finding.money.unit !== "currency");
  const big = isUsd ? list.filter((g) => Number(g.agg) >= SMALL_USD) : list;
  const small = isUsd ? list.filter((g) => !(Number(g.agg) >= SMALL_USD)) : [];
  const shown = (big.length ? big : list).slice(0, 5);
  // the rows are capped; the check's own summary counts them all
  const rest = Math.max(list.length - shown.length, finding.affected ? Number(finding.affected.flagged) - (flagged.length - (list.length - shown.length)) : 0);
  const smallUsd = small.reduce((s, g) => s + (Number(g.agg) || 0), 0);
  const fixes = fixesOf(Array.isArray(h.actions) ? h.actions : h.actions ? [h.actions] : []).slice(0, 3);
  const noun = (plan.entityNoun && plan.entityNoun.p) || "rows";
  return (
    <div className="ci" role="region" aria-label={`${title}: detail`}>
      {state.phase === "loading" && <div className="muted">…</div>}
      {state.phase === "error" && <div className="muted">{`Could not load this check: ${state.error}`}</div>}
      {data && (
        <div className="ci-cols">
          <div>
            {h.read_this && <p className="ci-short">{firstSentence(h.read_this)}</p>}
            {ok && list.length > 0 && (
              <>
                <div className="pf-eyebrow">{flagged.length ? `Worst flagged ${noun}` : `Largest ${noun} (nothing flagged)`}</div>
                <div className="ci-rows" role="list">
                  {shown.map((g) => (
                    <div key={g.mapKey} className="ci-row" role="listitem">
                      {hasStatus && <span className="dr-dot" style={{ background: statusColorVar(g.worstStatus) }} aria-hidden="true" />}
                      <span className="ci-name">{summary!.refKind && !g.noEntity ? <NameId name={g.name || String(g.id)} id={g.id} /> : <span>{g.name || String(g.id)}</span>}</span>
                      <span className="ci-val">{metricValueText(plan.keyMetric, g.agg) || `${fmtInt(g.count)} rows`}</span>
                    </div>
                  ))}
                </div>
                {rest > 0 && <div className="ci-more">{small.length && big.length ? `${fmtInt(rest)} more, ${fmtInt(small.length)} of them under $${SMALL_USD} each (${fmtMoney(smallUsd, 0)} together)` : `${fmtInt(rest)} more`}</div>}
              </>
            )}
            {data.outcome !== "ok_rows" && <div className="muted">{data.outcome === "ok_empty_window" ? "No rows in this window." : data.outcome === "ok_empty_filters" ? "No rows match the filters." : "This check did not run in this export."}</div>}
          </div>
          <div>
            {fixes.length > 0 && (
              <>
                <div className="pf-eyebrow">Fix, cheapest first</div>
                <ol className="pf-fixes">{fixes.map((x, i) => <li key={i}>{x.tag && <span className={`pf-tag t-${x.tag.toLowerCase()}`}>{x.tag}</span>}{x.text}</li>)}</ol>
              </>
            )}
            {(h.healthy || h.investigate_if || h.caveats) && (
              <div className="ci-read">
                <div className="pf-eyebrow">How to read this</div>
                {h.healthy && <div><b>Healthy:</b> {firstSentence(h.healthy)}</div>}
                {h.investigate_if && <div><b>Look closer:</b> {firstSentence(h.investigate_if)}</div>}
                {h.caveats && <div><b>Caveat:</b> {firstSentence(h.caveats)}</div>}
              </div>
            )}
          </div>
        </div>
      )}
      <div className="ci-bar">
        {ok && <span className="ci-rows-note">{`All ${fmtInt(data!.rows_total)} rows below`}</span>}
        <RunInSnowflakeButton ids={[id]} pageDays={filters.window} title={title} />
        {ok && <RowsCsvButton queryId={id} windowDays={filters.window} accountIds={filters.accountIds} className="dr-link" label="CSV" />}
        {flagged.length > 0 && <MarkDone finding={finding} />}
        <span className="ci-id">{id}</span>
      </div>
    </div>
  );
}
