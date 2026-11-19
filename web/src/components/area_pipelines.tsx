// web/src/components/area_pipelines.tsx -- the lead of the Tasks & pipelines, Data loading and
// Serverless features sub-tabs: issue tiles (a % or the flagged $), then the chart that shows the
// driver, each bar opening its task or check. One fetch per check feeds both the tiles and charts.
// A check that did not run reads "-" and why; a figure still loading reads "…".
import React from "react";
import "../styles/css/p_area_pipelines.css";
import { fmtBytes, fmtCredits, fmtDayShort, fmtInt, fmtMoney, errorCode } from "../format";
import { FLAGGED_STATUSES, aggTotal, numOrZero, taskName, useFindingAgg, useFindingData, useMultiFindingData } from "./hooks";
import type { DimMaps } from "./hooks";
import { ChartCard, KindChip } from "./primitives";
import { COST_MONEY_COL } from "./tab_registry";
import { DrillTable } from "./drill_table";
import { CellBar, CxTable, FqnText, SevWord, ShowRows } from "./cx_b";
import { DrawerBus } from "./drawer";
import { notAssessedText } from "./scope";
import { scrollToAnchor, windowShortLabel } from "./overview_tile";
import { TaskFocus } from "./names";
import { CauseSplitBar, IssueTile, StackedShareBar, StatusBars, fmtShare, pctOf } from "./blocks";
import type { IssueTileProps, StatusBarItem } from "./blocks";
import { Scatter } from "./charts_more";
import { CxBarRows, CxCellBar, CxChip, CxDotLegend, CxDumbbell, CxEyebrow, CxMissing, CxObjName, CxRanked, CxStat, CxStrip, CxSwatches, CxTable as CxTableE, CxTrackRows, rankTally, scheduleText } from "./cx_e";
import type { CxBarRow, CxRankItem } from "./cx_e";
import { TaskRunGrid, useTaskRunDays } from "./run_blocks";
import { CsvButton } from "./csv";
import type { CsvColumn } from "./csv";
import { warehouseNameId, withoutTotalRows } from "../tabs/tab_area";
import type { ApPageProps } from "./area_pages";
import type { Dims, FetchState, Finding, Row } from "../types";
import { coveredDays } from "../range_store";

// ═══════════════════════ shared plumbing ═══════════════════════

/** One check's rows as this page reads them: rows, or a one-line note why there are none. */
interface PlCheck {
  id: string;
  f: Finding | null;
  loading: boolean;
  rows: Row[];
  note: string | null;
  disc: number;
  priced: boolean;
}
type PlData = Record<string, PlCheck>;

function readCheck(id: string, f: Finding | null, st: FetchState | undefined, p: ApPageProps): PlCheck {
  const base: PlCheck = { id, f, loading: false, rows: [], note: null, disc: 0, priced: true };
  if (!f) return { ...base, note: "– Not in this export yet: run the export again." };
  if (!st || st.phase === "loading") return { ...base, loading: true };
  if (st.phase === "error") return { ...base, note: `– ${st.error || "Could not load"}` };
  const d = st.data || {};
  const oc = st.outcome;
  if (oc === "not_assessed") return { ...base, note: `– ${notAssessedText(d)}` };
  if (oc === "error") return { ...base, note: `– ${d.error || "The check failed."}` };
  if (oc === "ok_empty_window") {
    const w = windowShortLabel(p.meta && p.meta.as_of_date, p.filters.window, p.meta && p.meta.snapshot_days);
    return { ...base, note: `No data for this in ${w || `the last ${coveredDays(p.filters.window)} days`}` };
  }
  if (oc === "ok_empty_filters") {
    return { ...base, note: d.scope && d.scope.none_flagged ? "Nothing flagged in this window." : "Rows exist, but the current filters exclude all of them." };
  }
  if (oc !== "ok_rows") return { ...base, note: "–" };
  const rows = withoutTotalRows(d.rows).filter((r) => r.status !== "NOT_ASSESSED");
  const priced = f.money_reason !== "unpriced" && (rows.length === 0 || rows.some((r) => r.price_basis === undefined || r.price_basis !== "unpriced"));
  return { ...base, rows, disc: numOrZero(d.discount_pct), priced };
}

/** Fetches every check the page reads once, for both its tiles and its charts. */
function usePlData(p: ApPageProps, ids: string[]): PlData {
  const present = ids.filter((id) => (p.findings || []).some((f) => f.query_id === id));
  const multi = useMultiFindingData(present, p.filters.window, p.filters.accountIds as any, 5000);
  const out: PlData = {};
  ids.forEach((id) => {
    const f = (p.findings || []).find((x) => x.query_id === id) || null;
    const st = multi.phase === "loading" ? undefined : multi.byId[id];
    out[id] = readCheck(id, f, st, p);
  });
  return out;
}

const isFlagged = (r: Row) => FLAGGED_STATUSES.includes(String(r.status || "").toUpperCase());
const num = (v: any): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const sum = (rows: Row[], col: string) => rows.reduce((s, r) => s + numOrZero(r[col]), 0);
const usd = (c: PlCheck, r: Row, col: string) => numOrZero(r[col]) * (1 - c.disc);
const usdSum = (c: PlCheck, rows: Row[], col: string) => rows.reduce((s, r) => s + usd(c, r, col), 0);

/** "name (id)" unless the name already carries its id. */
function nameId(name: any, id: any): string {
  const n = name === null || name === undefined || name === "" ? "(no name in this export)" : String(name);
  if (id === null || id === undefined || id === "" || n.includes(`(${id})`)) return n;
  return `${n} (${id})`;
}
function taskLabel(r: Row, dims: Dims): string {
  return nameId(taskName(dims as DimMaps, r.task_full_name || r.task_name), r.task_id);
}
function openTask(r: Row) { TaskFocus.open(r.account_id ?? null, r.task_full_name || r.task_name); }

/** A duration in two units at most: "45 s", "48 m 9 s", "25 h 9 m", "1 h". */
function dur(s: any): string {
  const v = num(s);
  if (v === null) return "–";
  const t = Math.round(v);
  if (t < 60) return `${t} s`;
  if (t < 3600) { const m = Math.floor(t / 60), x = t % 60; return x ? `${m} m ${x} s` : `${m} m`; }
  const h = Math.floor(t / 3600), m = Math.round((t % 3600) / 60);
  return m === 60 ? `${h + 1} h` : m ? `${h} h ${m} m` : `${h} h`;
}
const usd0 = (v: number) => fmtMoney(v, 0);
/** A $ rate: "$0.45", "$12.5", "$140". */
const usdRate = (v: number) => fmtMoney(v, v >= 100 ? 0 : v >= 1 ? 1 : 2);
const pctText = (v: any) => fmtShare(num(v));
const signedPct = (v: number | null) => (v === null ? "" : `${v >= 0 ? "+" : "−"}${fmtShare(Math.abs(v))}`);
function rowStatus(r: Row): string { return String(r.status || "OK").toUpperCase(); }

/** The tile status word from a check's band of flagged rows. */
function tileStatus(rows: Row[]): IssueTileProps["status"] {
  if (rows.some((r) => rowStatus(r) === "CRITICAL")) return "critical";
  if (rows.some((r) => rowStatus(r) === "WARN")) return "warn";
  return "ok";
}

const STATUS_ORDER = ["critical", "warn", "ok"];
/** The worse of two tile statuses. */
function worseStatus(a: IssueTileProps["status"], b: IssueTileProps["status"]): IssueTileProps["status"] {
  return STATUS_ORDER.indexOf(String(a)) <= STATUS_ORDER.indexOf(String(b)) ? a : b;
}

/** The flagged count and its base as the check summary has it, so counts agree with every page. */
function counts(c: PlCheck, fallbackNoun: string): { flagged: number; population: number | null; noun: string } {
  const a = c.f && c.f.affected;
  if (a && Number.isFinite(Number(a.flagged))) return { flagged: Number(a.flagged), population: num(a.total), noun: a.noun || fallbackNoun };
  return { flagged: c.rows.filter(isFlagged).length, population: c.rows.length, noun: fallbackNoun };
}

/** " of 56 tasks", or " tasks" when the base is unknown. */
const ofPop = (n: { population: number | null; noun: string }) => (n.population != null ? ` of ${fmtInt(n.population)} ${n.noun}` : ` ${n.noun}`);

/** An IssueTile for a check: loading, missing ("-" and why) or the figure `make` builds. */
function PlTile({ c, open, label, make }: { c: PlCheck; open: () => void; label: string; make: (c: PlCheck) => Partial<IssueTileProps> | null }) {
  if (c.loading) return <IssueTile label={label} headline={null} loading onOpen={open} openLabel="Open check →" />;
  // "–" notes did not run; an empty window or filter ran and found nothing.
  if (c.note) return <IssueTile label={label} headline={null} missingReason={c.note.replace(/^– /, "")} status={c.note.startsWith("–") ? "not_assessed" : "neutral"} onOpen={open} openLabel="Open check →" />;
  const t = make(c);
  if (!t) return <IssueTile label={label} headline={null} missingReason="Nothing to measure in this window." onOpen={open} openLabel="Open check →" />;
  return <IssueTile label={label} headline={null} onOpen={open} openLabel="Open check →" {...t} />;
}

/** A chart card on one check: the chart, or the note why there is none. */
function PlCard({ c, title, subtitle, open, children }: {
  c: PlCheck; title: string; subtitle?: string; open: () => void; children: (c: PlCheck) => React.ReactNode;
}) {
  let body: React.ReactNode;
  if (c.loading) body = <div className="chart-note-oneline">…</div>;
  else if (c.note) body = <div className="chart-note-oneline">{c.note}</div>;
  else body = children(c) || <div className="chart-note-oneline">Nothing flagged in this window.</div>;
  return <ChartCard title={title} subtitle={subtitle} onOpenCheck={open} takeaway={null}>{body}</ChartCard>;
}

function Tiles({ children }: { children?: React.ReactNode }) { return <div className="summary-tile-row compact pl-tiles">{children}</div>; }
function Tiles4({ children }: { children?: React.ReactNode }) { return <div className="summary-tile-row compact sx-tiles-4">{children}</div>; }
function Grid({ children }: { children?: React.ReactNode }) { return <div className="pl-grid">{children}</div>; }
function Note({ children }: { children?: React.ReactNode }) { return <div className="chart-note-oneline pl-note">{children}</div>; }

const opener = (p: ApPageProps) => (id: string) => () => p.goTo({ tab: p.area, subtab: p.subtab, focusQueryId: id });

// ═══════════════════════ Tasks & pipelines ═══════════════════════

const TASK_CAUSE: Record<string, string> = {
  auto_suspended_after_failures: "auto-suspended",
  started_but_not_running: "not running",
  suspended_stale: "stale",
  never_ran: "never ran",
  silent_failures: "no alert on failure",
  execute_as_user_gone: "runs as a gone user",
  admin_owner: "owned by an admin role",
  allow_all_overlap: "overlap allowed",
};
const taskCause = (code: string) => TASK_CAUSE[code] || code.replace(/_/g, " ").toLowerCase();
export const computeWord = (r: Row) => {
  const v = r.compute || r.warehouse_name;
  if (!v) return "(no compute)";
  return String(v).toUpperCase() === "SERVERLESS" ? "Serverless" : (warehouseNameId(r, String(v)) || String(v));
};

/** Failed runs ranked by one key; a missing key counts under `none`. */
function failedRanked(rows: Row[], keyOf: (r: Row) => string | null, none: string): CxRankItem[] {
  const m = new Map<string, number>();
  let total = 0;
  rows.forEach((r) => {
    const v = numOrZero(r.failed_runs);
    if (v <= 0) return;
    const k = keyOf(r) || none;
    m.set(k, (m.get(k) || 0) + v); total += v;
  });
  return rankTally([...m.entries()], total, (v) => `${fmtInt(v)} ${v === 1 ? "run" : "runs"}`);
}

export function PlTasksFailures(p: ApPageProps) {
  const d = usePlData(p, ["sf_task_failures", "sf_task_silent_failures", "sf_task_alerts", "sf_task_alerts_silenced"]);
  const open = opener(p);
  const fail = d.sf_task_failures, silent = d.sf_task_silent_failures, alerts = d.sf_task_alerts, off = d.sf_task_alerts_silenced;
  // One "broken now" for every tile and bar: failed since its last success; older exports read last_state.
  const failingNow = (r: Row) => (r.consecutive_failures !== undefined ? numOrZero(r.consecutive_failures) > 0 : String(r.last_state || "").toUpperCase() === "FAILED");

  // The figures every tile, card and the lede share.
  const runs = sum(fail.rows, "runs");
  const failed = sum(fail.rows, "failed_runs");
  const byErr = new Map<string, number>();
  fail.rows.forEach((r) => { if (r.last_error_code && numOrZero(r.failed_runs) > 0) byErr.set(errorCode(r.last_error_code), (byErr.get(errorCode(r.last_error_code)) || 0) + numOrZero(r.failed_runs)); });
  const topErr = [...byErr.entries()].sort((a, b) => b[1] - a[1])[0];
  const silentN = !silent.loading && !silent.note ? counts(silent, "root tasks") : null;
  const lede = fail.loading ? "…" : runs > 0
    ? `${fmtShare(pctOf(failed, runs))} of task runs failed.${topErr ? ` Error ${topErr[0]} is ${fmtShare(pctOf(topErr[1], failed))} of failed runs.` : ""}${silentN && silentN.flagged > 0 ? ` ${fmtInt(silentN.flagged)}${silentN.population != null ? ` of ${fmtInt(silentN.population)}` : ""} ${silentN.noun} fail without telling anyone.` : ""}`
    : null;
  React.useEffect(() => { if (p.setLede) p.setLede(lede); }, [lede]); // eslint-disable-line react-hooks/exhaustive-deps

  const drawerFor = (r: Row) => DrawerBus.open({ id: "sf_task_failures", col: "task_full_name", val: String(r.task_full_name || ""), label: taskLabel(r, p.dims) });
  // The run grid needs the per-day check; an older export without it keeps the failure-rate bars.
  const runDays = useTaskRunDays(p.filters);
  const hasRunDays = (p.findings || []).some((f) => f.query_id === "sf_task_runs_daily");
  const alertSpend = (c: PlCheck) => { const v = usdSum(c, c.rows.filter(isFlagged), "est_alert_usd_list"); return c.priced && v > 0 ? `${usd0(v)} spend` : null; };

  return (
    <div className="cx-e">
      <Tiles>
        <PlTile c={fail} open={open("sf_task_failures")} label="Task runs failed" make={(c) => {
          if (runs <= 0) return null;
          const now = c.rows.filter(failingNow).length;
          const n = counts(c, "tasks");
          // "Had a failed run" is the Overview's count; "flagged" is the check's (and Actions'): both named.
          const anyFail = c.rows.filter((r) => numOrZero(r.failed_runs) > 0).length;
          return {
            headline: fmtShare(pctOf(failed, runs)), unit: "of runs",
            base: `${fmtInt(failed)} of ${fmtInt(runs)} runs. ${fmtInt(anyFail)}${ofPop(n)} had a failed run; ${fmtInt(n.flagged)} flagged, ${fmtInt(now)} failing now.`,
            cause: topErr ? `Error ${topErr[0]} is ${fmtShare(pctOf(topErr[1], failed))} of failed runs.` : undefined,
            status: now > 0 ? "critical" : tileStatus(c.rows),
          };
        }} />
        <PlTile c={silent} open={open("sf_task_silent_failures")} label="Failing with no one told" make={(c) => {
          const n = counts(c, "root tasks");
          const flagged = c.rows.filter(isFlagged);
          const by = new Map<string, number>();
          flagged.forEach((r) => String(r.finding || "").split(/[,;|]/).map((x) => x.trim()).filter(Boolean).forEach((k) => by.set(k, (by.get(k) || 0) + 1)));
          const top = [...by.entries()].sort((a, b) => b[1] - a[1])[0];
          const pct = n.population ? pctOf(n.flagged, n.population) : null;
          return {
            headline: pct != null ? fmtShare(pct) : fmtInt(n.flagged), unit: pct != null ? `of ${n.noun}` : ofPop(n),
            base: `${fmtInt(n.flagged)}${ofPop(n)}.${top ? ` ${fmtInt(top[1])}: ${taskCause(top[0])}.` : ""}`,
            cause: "Set ERROR_INTEGRATION on the root task, or add a finalizer that alerts.",
            status: tileStatus(flagged),
          };
        }} />
        <PlTile c={off} open={open("sf_task_alerts_silenced")} label="Alerts that fail or are off" make={(c) => {
          const n = counts(c, "alerts");
          const nf = !alerts.loading && !alerts.note ? counts(alerts, "alerts") : null;
          const spent = alertSpend(alerts);
          return {
            headline: fmtInt(n.flagged), unit: `${ofPop(n).trim()} off`,
            base: `Switched off or stopped evaluating. ${nf ? `${fmtInt(nf.flagged)}${ofPop(nf)} fail when they run.` : `Failing alerts: ${alerts.note ? alerts.note.replace(/^– /, "") : "…"}`}`,
            cause: spent ? `The failing ones spent ${spent.replace(/ spend$/, "")} to fail: context, not waste.` : undefined,
            status: worseStatus(tileStatus(c.rows.filter(isFlagged)), alerts.rows.length ? tileStatus(alerts.rows.filter(isFlagged)) : "ok"),
          };
        }} />
        <PlTile c={fail} open={open("sf_task_failures")} label="Broken now" make={(c) => {
          if (!c.rows.length) return null;
          // Older exports lack the streak column: say so rather than read clean.
          if (!c.rows.some((r) => r.consecutive_failures !== undefined)) return { headline: null, missingReason: "not in this export: run the export again", status: "not_assessed" };
          // Failed since its last success in the window: still broken at export time.
          const broken = c.rows.filter(failingNow)
            .sort((a, b) => numOrZero(b.consecutive_failures) - numOrZero(a.consecutive_failures));
          const n = counts(c, "tasks");
          const pop = Math.max(n.population ?? c.rows.length, broken.length);
          const top = broken[0];
          return {
            headline: fmtInt(broken.length), unit: `of ${fmtInt(pop)} tasks`,
            base: "failed every run since their last success",
            cause: top ? `Longest: ${taskLabel(top, p.dims)}, ${fmtInt(top.consecutive_failures)} in a row.` : "Every task's latest run succeeded.",
            status: !broken.length ? "ok" : broken.some((r) => rowStatus(r) === "CRITICAL") ? "critical" : "warn",
          };
        }} />
      </Tiles>
      {hasRunDays && (
        <ChartCard title="Runs, by task and day" subtitle="tasks that failed or ran slow · bars on top = failed runs per day · click a task for its panel" onOpenCheck={open("sf_task_runs_daily")} takeaway={null}>
          <TaskRunGrid load={runDays} meta={p.meta} filters={p.filters}
            onTask={(t) => openTask({ task_full_name: t.name, task_id: t.id })} />
        </ChartCard>
      )}
      <Grid>
        {!hasRunDays && <PlCard c={fail} open={open("sf_task_failures")} title="Failure rate, by task" subtitle="failed runs of all runs · dot = the task's status · click a task for its rows">
          {(c) => {
            const items: StatusBarItem[] = c.rows.filter((r) => numOrZero(r.failed_runs) > 0).map((r) => {
              const pct = pctOf(numOrZero(r.failed_runs), numOrZero(r.runs)) ?? 0;
              return {
                key: `${r.account_id}|${r.task_full_name}`, name: taskLabel(r, p.dims), value: pct, row: r,
                status: failingNow(r) ? "CRITICAL" : isFlagged(r) ? "WARN" : "OK",
                valueText: `${fmtShare(pct)} failed · ${fmtInt(r.failed_runs)} of ${fmtInt(r.runs)}${r.last_error_code ? ` · err ${errorCode(r.last_error_code)}` : ""}`,
              };
            });
            if (!items.length) return null;
            return <StatusBars items={items} max={100} n={10} unitLabel="of runs failed" ariaLabel="Failure rate by task" onBarClick={(it) => drawerFor(it.row)} />;
          }}
        </PlCard>}
        <PlCard c={fail} open={open("sf_task_failures")} title="Why runs fail" subtitle={`${fmtInt(failed)} failed runs, by each task's last error code, then by the compute they ran on`}>
          {(c) => {
            const a = failedRanked(c.rows, (r) => (r.last_error_code ? `err ${errorCode(r.last_error_code)}` : null), "(no error code)");
            const b = failedRanked(c.rows, (r) => computeWord(r), "(no compute)");
            if (!a.length && !b.length) return null;
            return (
              <div>
                {topErr && <div className="cx-lead">{`Error ${topErr[0]} accounts for ${fmtShare(pctOf(topErr[1], failed))} of failed runs.`}</div>}
                {a.length > 0 && <div className="cx-block"><CxEyebrow>By error code</CxEyebrow><CxRanked items={a} ariaLabel="Failed runs by error code" /></div>}
                {b.length > 0 && <div className="cx-block"><CxEyebrow>By compute</CxEyebrow><CxRanked items={b} ariaLabel="Failed runs by compute" /></div>}
              </div>
            );
          }}
        </PlCard>
        <PlCard c={silent} open={open("sf_task_silent_failures")} title="Silent failures, by cause" subtitle={silentN ? `${fmtInt(silentN.flagged)}${ofPop(silentN)} fail and tell no one · why` : "root tasks that fail and tell no one · why"}>
          {(c) => {
            const rows = c.rows.filter(isFlagged);
            if (!rows.length) return <Note>Nothing flagged in this window.</Note>;
            const by = new Map<string, number>();
            rows.forEach((r) => String(r.finding || "").split(/[,;|]/).map((x) => x.trim()).filter(Boolean).forEach((k) => by.set(k, (by.get(k) || 0) + 1)));
            const ranked = [...by.entries()].sort((x, y) => y[1] - x[1]);
            const items = rankTally(ranked, rows.length, (v) => `${fmtInt(v)} ${v === 1 ? "task" : "tasks"}`, 8, taskCause)
              .map((it) => ({ ...it, strong: it.rest, rest: it.strong, onClick: () => DrawerBus.open({ id: "sf_task_silent_failures" }) }));
            return (
              <div>
                {ranked[0] && <div className="cx-lead">{`Most often, ${fmtInt(ranked[0][1])} ${ranked[0][1] === 1 ? "task" : "tasks"}: ${taskCause(ranked[0][0])}.`}</div>}
                <CxRanked items={items} layout="above" ariaLabel="Silent failures by cause" />
                <div className="cx-foot">{"The alert checks behind these tasks are in the checks list below."}</div>
              </div>
            );
          }}
        </PlCard>
      </Grid>
    </div>
  );
};
(PlTasksFailures as any).ownsLede = true;

/** PlCard, but a check with no rows reads as one dashed line instead of an empty card. */
function XCard(props: { c: PlCheck; title: string; subtitle?: string; open: () => void; children: (c: PlCheck) => React.ReactNode }) {
  if (!props.c.loading && props.c.note) return <CxMissing title={props.title} reason={props.c.note.replace(/^– /, "")} onOpen={props.open} />;
  return <PlCard {...props} />;
}

/** A task row for CxBarRows: full dotted name and id, opening the task's panel. */
function taskBar(r: Row, dims: Dims, value: number, strong: React.ReactNode, rest?: React.ReactNode): CxBarRow {
  return {
    key: `${r.account_id}|${r.task_full_name}`, name: taskName(dims as DimMaps, r.task_full_name || r.task_name), id: r.task_id,
    value, status: rowStatus(r), strong, rest, onClick: () => openTask(r),
  };
}

const START_CAUSE: Record<string, string> = { warehouse_busy: "queued behind other work", warehouse_resume: "warehouse resuming", scheduler: "scheduler late" };

export function PlTasksCost(p: ApPageProps) {
  const d = usePlData(p, ["sf_task_cost", "sf_task_noop_runs", "sf_task_skipped_overlaps", "sf_task_duration_regression", "sf_task_start_delay", "sf_task_run_times"]);
  const open = opener(p);
  const cost = d.sf_task_cost, noop = d.sf_task_noop_runs, skip = d.sf_task_skipped_overlaps, slow = d.sf_task_duration_regression;
  const late = d.sf_task_start_delay, rt = d.sf_task_run_times;
  const slower = (rows: Row[]) => rows.filter((r) => isFlagged(r) && numOrZero(r.p50_growth_pct) > 0);
  const win = `${fmtInt(coveredDays(p.filters.window))} d`;

  // The figures the tiles and the lede share.
  const judged = sum(noop.rows, "noop_runs") + sum(noop.rows, "changed_runs");
  const noopFlagged = noop.rows.filter(isFlagged);
  const sched = sum(skip.rows, "scheduled_runs");
  const slowList = slower(slow.rows).sort((a, b) => numOrZero(b.p50_growth_pct) - numOrZero(a.p50_growth_pct));
  const slowN = !slow.loading && !slow.note ? counts(slow, "tasks") : null;
  const lede = cost.loading || noop.loading || slow.loading ? "…" : [
    slowN && slowList.length ? `${fmtInt(slowList.length)}${ofPop(slowN)} got slower than in the previous ${fmtInt(coveredDays(p.filters.window))} days` : null,
    judged > 0 ? `${fmtShare(pctOf(sum(noop.rows, "noop_runs"), judged))} of judged runs changed nothing` : null,
  ].filter(Boolean).join("; ").replace(/^./, (x) => x.toUpperCase()) || null;
  React.useEffect(() => { if (p.setLede) p.setLede(lede ? (lede === "…" ? lede : `${lede}.`) : null); }, [lede]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="cx-e">
      <Tiles>
        <PlTile c={noop} open={open("sf_task_noop_runs")} label="Runs that changed nothing" make={(c) => {
          if (judged <= 0) return null;
          const n = counts(c, "tasks");
          const withWhen = noopFlagged.filter((r) => numOrZero(r.runs_with_when) > 0).length;
          const waste = c.priced ? usdSum(c, noopFlagged, "est_wasted_usd_list") : 0;
          return {
            headline: fmtShare(pctOf(sum(c.rows, "noop_runs"), judged)), unit: "of runs",
            base: `${fmtInt(n.flagged)}${ofPop(n)}${noopFlagged.length ? `; only ${fmtInt(withWhen)} of the ${fmtInt(noopFlagged.length)} have a WHEN condition` : ""}.${waste > 0 ? ` ${usd0(waste)} possible waste.` : ""}`,
            cause: "A WHEN SYSTEM$STREAM_HAS_DATA skips the run without waking the warehouse.",
            status: tileStatus(noopFlagged),
          };
        }} />
        <PlTile c={skip} open={open("sf_task_skipped_overlaps")} label="Scheduled runs skipped" make={(c) => {
          if (sched <= 0) return null;
          const n = counts(c, "tasks");
          const worst = [...c.rows].sort((a, b) => numOrZero(b.p90_duration_to_interval_pct) - numOrZero(a.p90_duration_to_interval_pct))[0];
          return {
            headline: fmtShare(pctOf(sum(c.rows, "overlap_skips") + sum(c.rows, "condition_skips"), sched)), unit: "of scheduled runs",
            base: `${fmtInt(n.flagged)}${ofPop(n)}.${worst && num(worst.p90_duration_to_interval_pct) !== null ? ` The worst runs for ${pctText(worst.p90_duration_to_interval_pct)} of its schedule.` : ""}`,
            cause: "The previous run was still going. Make the task faster, or widen the schedule.",
            status: tileStatus(c.rows.filter(isFlagged)),
          };
        }} />
        <PlTile c={slow} open={open("sf_task_duration_regression")} label="Tasks running slower" make={(c) => {
          const n = counts(c, "tasks");
          if (!slowList.length) return { headline: "0", unit: ofPop(n), cause: "No task got slower in this window.", status: "ok" };
          return {
            headline: fmtInt(slowList.length), unit: ofPop(n).trim(),
            base: `Median run vs the previous ${fmtInt(coveredDays(p.filters.window))} days. The slowest is up ${fmtShare(num(slowList[0].p50_growth_pct))}.`,
            cause: `${taskLabel(slowList[0], p.dims)}: ${dur(slowList[0].prev_p50_duration_seconds)} → ${dur(slowList[0].p50_duration_seconds)}`,
            status: tileStatus(slowList),
          };
        }} />
      </Tiles>
      <CxStrip>
        <PlTile c={cost} open={open("sf_task_cost")} label="Task spend" make={(c) => {
          if (!c.priced) return { headline: null, missingReason: "No $/credit price in this export." };
          // compare only tasks measured now: an unmeasured task would read as a 100% drop
          const measured = c.rows.filter((r) => r.est_task_usd_list != null);
          const now = usdSum(c, measured, "est_task_usd_list"), prev = usdSum(c, measured, "est_prev_usd_list");
          const m = c.f && c.f.money;
          const total = m && m.unit !== "currency" && Number.isFinite(Number(m.usd)) ? Number(m.usd) : now;
          const ch = prev > 0 ? ((now - prev) / prev) * 100 : null;
          const top = [...c.rows].sort((a, b) => numOrZero(b.est_task_usd_list) - numOrZero(a.est_task_usd_list))[0];
          const n = counts(c, "tasks");
          return {
            headline: usd0(total), unit: `last ${fmtInt(coveredDays(p.filters.window))} days · context, not waste`,
            base: [ch === null ? null : `${signedPct(ch)} vs the previous ${fmtInt(coveredDays(p.filters.window))} days`, `${fmtInt(n.population ?? c.rows.length)} ${n.noun}`].filter(Boolean).join(" · ") + ".",
            cause: top ? `Most: ${taskLabel(top, p.dims)}, ${usd0(usd(c, top, "est_task_usd_list"))}${num(top.change_pct) !== null ? `, ${signedPct(num(top.change_pct))}` : ""}.` : undefined,
            status: "neutral",
          };
        }} />
        <PlTile c={rt} open={open("sf_task_run_times")} label="Cost of failed task runs" make={(c) => failedCostTile(c, p.dims)} />
      </CxStrip>
      <Grid>
        <XCard c={slow} open={open("sf_task_duration_regression")} title="Slower tasks" subtitle={`Median run time, previous ${win} → last ${win} · ${slowN ? `${fmtInt(slowList.length)}${ofPop(slowN)}` : "flagged tasks"}`}>
          {() => {
            if (!slowList.length) return <Note>No task got slower in this window.</Note>;
            return <CxDumbbell ariaLabel="Slower tasks, median run before and now" axisLabel="median run time" tick={(v) => dur(v)}
              beforeLabel={`Previous ${fmtInt(coveredDays(p.filters.window))} days`} afterLabel={`Last ${fmtInt(coveredDays(p.filters.window))} days`}
              rows={slowList.map((r) => ({
                key: `${r.account_id}|${r.task_full_name}`, name: taskName(p.dims as DimMaps, r.task_full_name || r.task_name), id: r.task_id,
                before: numOrZero(r.prev_p50_duration_seconds), after: numOrZero(r.p50_duration_seconds), onClick: () => openTask(r),
                strong: signedPct(num(r.p50_growth_pct)), rest: `${dur(r.prev_p50_duration_seconds)} → ${dur(r.p50_duration_seconds)}`,
              }))} />;
          }}
        </XCard>
        <XCard c={cost} open={open("sf_task_cost")} title="Task cost" subtitle={`By task, with change vs the previous ${win} · spend, not waste`}>
          {(c) => {
            const col = c.priced ? "est_task_usd_list" : "credits";
            const rows = c.rows.filter((r) => numOrZero(r[col]) > 0)
              .map((r) => { const v = c.priced ? usd(c, r, col) : numOrZero(r[col]); const ch = num(r.change_pct); return taskBar(r, p.dims, v, c.priced ? usd0(v) : `${fmtInt(v)} credits`, ch !== null ? `${signedPct(ch)} vs before` : undefined); })
              .sort((x, y) => y.value - x.value);
            return rows.length ? <CxBarRows rows={rows} legend={false} ariaLabel="Task cost by task" /> : null;
          }}
        </XCard>
      </Grid>
      <Grid>
        <XCard c={noop} open={open("sf_task_noop_runs")} title="Runs that changed nothing" subtitle={`Share of each task's judged runs that changed no rows · ${fmtInt(judged)} judged runs`}>
          {(c) => {
            const rows = c.rows.filter((r) => numOrZero(r.noop_runs) > 0).map((r) => {
              const j = numOrZero(r.noop_runs) + numOrZero(r.changed_runs);
              const pct = pctOf(numOrZero(r.noop_runs), j) ?? 0;
              return taskBar(r, p.dims, pct, `${fmtShare(pct)} · ${fmtInt(r.noop_runs)} of ${fmtInt(j)} runs`, numOrZero(r.runs_with_when) > 0 ? "has a WHEN condition" : "no WHEN condition");
            }).sort((x, y) => y.value - x.value);
            return rows.length ? <CxBarRows rows={rows} max={100} ariaLabel="No-op runs by task" /> : null;
          }}
        </XCard>
        <XCard c={skip} open={open("sf_task_skipped_overlaps")} title="Skipped runs" subtitle="Share of scheduled runs skipped · p90 run time as a share of the schedule">
          {(c) => {
            const rows = c.rows.filter((r) => numOrZero(r.overlap_skips) + numOrZero(r.condition_skips) > 0).map((r) => {
              const pct = pctOf(numOrZero(r.overlap_skips) + numOrZero(r.condition_skips), numOrZero(r.scheduled_runs)) ?? numOrZero(r.skip_pct);
              const ratio = num(r.p90_duration_to_interval_pct);
              return taskBar(r, p.dims, pct, `${fmtShare(pct)} skipped`, ratio !== null ? `run time ${fmtShare(ratio)} of schedule` : undefined);
            }).sort((x, y) => y.value - x.value);
            if (!rows.length) return null;
            const top = Math.max(...rows.map((r) => r.value));
            return <div><CxBarRows rows={rows} ariaLabel="Skipped runs by task" /><div className="cx-foot">{`Bars scaled to the highest share, ${fmtShare(top)}.`}</div></div>;
          }}
        </XCard>
      </Grid>
      <XCard c={late} open={open("sf_task_start_delay")} title="Tasks that start late" subtitle="p90 wait from the scheduled time until the statement runs · what held it back">
        {(c) => {
          const rows = c.rows.filter((r) => numOrZero(r.late_runs) > 0).map((r) => taskBar(r, p.dims, numOrZero(r.p90_delay_s), `p90 ${dur(r.p90_delay_s)}`,
            [`${pctText(r.late_pct)} of runs late`, START_CAUSE[String(r.main_cause)] || null].filter(Boolean).join(" · "))).sort((x, y) => y.value - x.value);
          return rows.length ? <CxBarRows rows={rows} ariaLabel="Late task starts by task" />
            : <Note>{`No task started late in the last ${fmtInt(coveredDays(p.filters.window))} days.`}</Note>;
        }}
      </XCard>
      <XCard c={rt} open={open("sf_task_run_times")} title="Run time against runs" subtitle={`One dot per task · average run time vs completed runs in the last ${win} · top right costs most time · colour: had a failed run or not`}>
        {(c) => {
          const items = c.rows.filter((r) => numOrZero(r.runs) > 0 && r.avg_run_s != null).map((r) => ({
            // the task's own name only: the database and schema crowd the plot (the table below has them)
            name: String(r.task_name || String(r.task_full_name || "").split(".").pop() || "(no name)"), x: numOrZero(r.runs), y: numOrZero(r.avg_run_s),
            size: numOrZero(r.total_run_s), category: numOrZero(r.failed_runs) > 0 ? "had a failed run" : "no failure",
          }));
          return items.length > 1 ? <Scatter items={items} xLabel="Completed runs" yLabel="Average run time, s" valueFmt={(v) => fmtInt(v)} height={240} ariaLabel="Task run time against runs" /> : null;
        }}
      </XCard>
      <XCard c={rt} open={open("sf_task_run_times")} title="Tasks by run time" subtitle={`completed runs in the last ${win} · Snowflake's own tasks left out · click a task for its panel`}>
        {(c) => <TaskRunTimes c={c} dims={p.dims} />}
      </XCard>
    </div>
  );
};
/** Failed-run credits, a lower bound from serverless billing rows; context, never part of task spend. */
function failedCostTile(c: PlCheck, dims: Dims): Partial<IssueTileProps> | null {
  if (!c.rows.length) return null;
  const failing = c.rows.filter((r) => numOrZero(r.failed_runs) > 0);
  const n = counts(c, "tasks");
  if (!failing.length) return { headline: "0", unit: "failed runs", base: `0${ofPop(n)} had a failed run`, cause: "No task run failed in this window.", status: "ok" };
  const costed = failing.filter((r) => num(r.failed_run_credits_lower_bound) !== null);
  const notes = new Map<string, number>();
  failing.filter((r) => num(r.failed_run_credits_lower_bound) === null).forEach((r) => { const k = String(r.failed_cost_note || "no cost for this task"); notes.set(k, (notes.get(k) || 0) + 1); });
  const topNote = [...notes.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!costed.length) return { headline: null, missingReason: `${fmtInt(failing.length)} failing ${failing.length === 1 ? "task" : "tasks"} · ${topNote ? topNote[0] : "no cost"}` };
  const credits = sum(costed, "failed_run_credits_lower_bound");
  const usdV = c.priced ? usdSum(c, costed, "est_failed_usd_list") : null;
  const top = [...costed].sort((a, b) => numOrZero(b.failed_run_credits_lower_bound) - numOrZero(a.failed_run_credits_lower_bound))[0];
  const uncosted = failing.length - costed.length;
  return {
    headline: `at least ${creditsText(credits)}`, pill: <KindChip>Context</KindChip>, status: "neutral",
    base: [`${fmtInt(costed.length)} of ${fmtInt(failing.length)} failing tasks costed`, usdV !== null ? `≈ ${usd0(usdV)}${c.disc > 0 ? "" : " list"}` : "$ –: no price in this export"].join(" · "),
    cause: uncosted > 0 && topNote ? `${fmtInt(uncosted)} not costed: ${topNote[0]}.` : top ? `Most: ${taskLabel(top, dims)}.` : undefined,
  };
}
/** Credits with enough decimals for small lower bounds. */
const creditsText = (v: number) => fmtCredits(v, v >= 10 ? 0 : v >= 1 ? 1 : 3);

type RtSort = "total_run_s" | "avg_run_s" | "p95_run_s" | "max_run_s" | "runs";
const RT_SORTS: { key: RtSort; label: string }[] = [
  { key: "total_run_s", label: "Total time" }, { key: "avg_run_s", label: "Avg" }, { key: "p95_run_s", label: "p95" },
  { key: "max_run_s", label: "Max" }, { key: "runs", label: "Runs" },
];

/** Every task's run time, sortable, 20 or 50 rows; a row opens the task's panel. */
function TaskRunTimes({ c, dims }: { c: PlCheck; dims: Dims }) {
  const [sortBy, setSortBy] = React.useState<RtSort>("total_run_s");
  const [n, setN] = React.useState(20);
  const rows = [...c.rows].sort((a, b) => (num(b[sortBy]) ?? -1) - (num(a[sortBy]) ?? -1));
  const head = (key: RtSort, label: string) => (sortBy === key ? `${label} ↓` : label);
  const csvCols: CsvColumn<Row>[] = [
    { label: "task", value: (r) => taskLabel(r, dims) }, { label: "task_full_name", value: (r) => r.task_full_name },
    { label: "compute", value: (r) => computeWord(r) }, { label: "runs", value: (r) => r.runs }, { label: "succeeded_runs", value: (r) => r.succeeded_runs },
    { label: "failed_runs", value: (r) => r.failed_runs }, { label: "cancelled_runs", value: (r) => r.cancelled_runs }, { label: "runs_with_retry", value: (r) => r.runs_with_retry },
    { label: "avg_run_s", value: (r) => r.avg_run_s }, { label: "p95_run_s", value: (r) => r.p95_run_s }, { label: "max_run_s", value: (r) => r.max_run_s },
    { label: "total_run_s", value: (r) => r.total_run_s }, { label: "failed_run_s", value: (r) => r.failed_run_s },
    { label: "failed_run_credits_lower_bound", value: (r) => r.failed_run_credits_lower_bound },
    // No price: blank, never 0.
    { label: "est_failed_usd_list", value: (r) => (c.priced && num(r.est_failed_usd_list) !== null ? num(r.est_failed_usd_list) : "") },
    { label: "failed_cost_note", value: (r) => r.failed_cost_note }, { label: "last_run_time", value: (r) => r.last_run_time },
    { label: "last_state", value: (r) => r.last_state }, { label: "status", value: (r) => r.status },
  ];
  // Rows are separate grids, so widths are fixed; the sorted metric sits in column 2 so phone width keeps it.
  const NUM = "minmax(56px, 0.6fr)";
  const metric = (key: RtSort, label: string, fmt: (r: Row) => React.ReactNode) => ({ key, col: { label: head(key, label), num: true, width: NUM }, cell: fmt });
  const metrics = [
    metric("runs", "Runs", (r) => fmtInt(r.runs)), metric("avg_run_s", "Avg", (r) => dur(r.avg_run_s)), metric("p95_run_s", "p95", (r) => dur(r.p95_run_s)),
    metric("max_run_s", "Max", (r) => dur(r.max_run_s)), metric("total_run_s", "Total", (r) => dur(r.total_run_s)),
  ];
  const failedCell = (r: Row) => (numOrZero(r.failed_runs) > 0 || numOrZero(r.runs_with_retry) > 0
    ? chip(`${fmtInt(r.failed_runs)}${numOrZero(r.runs_with_retry) > 0 ? ` · ${fmtInt(r.runs_with_retry)} retried` : ""}`, "WARN") : fmtInt(r.failed_runs));
  const cols = [
    ...metrics.filter((m) => m.key === sortBy),
    { key: "failed", col: { label: "Failed", num: true, width: "minmax(120px, 0.9fr)" }, cell: failedCell },
    ...metrics.filter((m) => m.key !== sortBy),
    { key: "compute", col: { label: "Compute", width: "minmax(80px, 1fr)" }, cell: (r: Row) => computeWord(r) },
  ];
  return (
    <div>
      <div className="pl-rt-bar">
        <div className="ws-actions" role="group" aria-label="Sort tasks by">
          {RT_SORTS.map((o) => <button key={o.key} type="button" className={sortBy === o.key ? "on" : ""} aria-pressed={sortBy === o.key} onClick={() => setSortBy(o.key)}>{o.label}</button>)}
        </div>
        <div className="pl-rt-right">
          <div className="ws-actions" role="group" aria-label="Rows shown">
            {[20, 50].map((k) => <button key={k} type="button" className={n === k ? "on" : ""} aria-pressed={n === k} onClick={() => setN(k)}>{k}</button>)}
          </div>
          <CsvButton fileName="tasks_by_run_time" columns={csvCols} rows={rows} />
        </div>
      </div>
      <DrillTable aria="Tasks by run time" n={n}
        cols={[{ label: "Task" }, ...cols.map((x) => x.col)]}
        rows={rows.map((r) => ({
          key: `${r.account_id}|${r.task_full_name}`, status: rowStatus(r), onOpen: () => openTask(r),
          title: r.run_reason ? String(r.run_reason) : undefined,
          // schema on its own line and the task name under it, so names that share a prefix still differ
          cells: [<CxObjName key="n" full={taskName(dims as DimMaps, r.task_full_name || r.task_name)} id={r.task_id} />, ...cols.map((x) => x.cell(r))],
        }))} />
    </div>
  );
}

PlTasksFailures.ownsTiles = true;
PlTasksCost.ownsTiles = true;
(PlTasksCost as any).ownsLede = true;

export function PlTasksHygiene(p: ApPageProps) {
  const d = usePlData(p, ["sf_task_suspended_or_stale", "sf_task_ownership_orphans"]);
  const open = opener(p);
  const stale = d.sf_task_suspended_or_stale, orph = d.sf_task_ownership_orphans;
  // Task settings come from the Failures tab's root-task check and the Cost tab's skip check: context only.
  const roots = useOtherCheck(p, "sf_task_silent_failures");
  const skips = useOtherCheck(p, "sf_task_skipped_overlaps");
  const allTasks = orph.rows.length ? sum(orph.rows, "tasks") : null;
  const staleFlag = stale.rows.filter(isFlagged);
  const staleBase = allTasks && allTasks >= staleFlag.length ? allTasks : counts(stale, "tasks").population;
  const gone = sum(orph.rows, "tasks_owner_role_missing");
  const rootRows = roots.rows || [];
  const overlap = rootRows.filter((r) => /ALLOW/i.test(String(r.overlap_policy || "")));
  const noInt = rootRows.filter((r) => falsy(r.has_error_integration));
  const intSet = rootRows.filter((r) => truthy(r.has_error_integration)).length;
  const failingNoInt = noInt.filter((r) => numOrZero(r.failed_runs_in_graph) > 0);
  const p90Of = new Map((skips.rows || []).map((r) => [`${r.account_id}|${r.task_full_name}`, num(r.p90_duration_to_interval_pct)]));

  const lede = stale.loading ? "…" : staleBase
    ? `${fmtInt(staleFlag.length)} of ${fmtInt(staleBase)} tasks are suspended or no longer run${gone > 0 ? `, and ${fmtInt(gone)} belong to a role that no longer exists` : ""}.`
    : null;
  React.useEffect(() => { if (p.setLede) p.setLede(lede); }, [lede]); // eslint-disable-line react-hooks/exhaustive-deps

  const staleRows = [...staleFlag].sort((a, b) => (num(b.days_suspended) ?? num(b.stale_days) ?? 0) - (num(a.days_suspended) ?? num(a.stale_days) ?? 0));
  const otherTile = (label: string, src: ReturnType<typeof useOtherCheck>, make: () => Partial<IssueTileProps>, go: () => void) => {
    if (src.loading) return <IssueTile label={label} headline={null} loading />;
    if (!src.rows) return <IssueTile label={label} headline={null} status="not_assessed" missingReason={src.why || "not in this export"} onOpen={go} openLabel="Failures →" />;
    if (!src.rows.length) return <IssueTile label={label} headline={null} missingReason="No root task in this window." onOpen={go} openLabel="Failures →" />;
    return <IssueTile label={label} headline={null} pill={<KindChip>Context</KindChip>} status="neutral" onOpen={go} {...make()} />;
  };
  const toFailures = () => p.goTo({ tab: p.area, subtab: "failures" });
  return (
    <div className="sx-page cx-e">
      <Tiles4>
        <PlTile c={stale} open={scrollTo("th-why")} label="Suspended or not running" make={() => {
          const by = new Map<string, number>();
          staleFlag.forEach((r) => { const k = String(r.finding || ""); if (k) by.set(k, (by.get(k) || 0) + 1); });
          const top = [...by.entries()].sort((a, b) => b[1] - a[1])[0];
          return {
            headline: staleBase ? fmtShare(pctOf(staleFlag.length, staleBase)) : fmtInt(staleFlag.length), unit: staleBase ? "of tasks" : "tasks",
            flagged: staleFlag.length, population: staleBase, noun: "tasks",
            cause: top ? `"${taskCause(top[0]).replace(/^./, (x) => x.toUpperCase())}" leads, with ${fmtInt(top[1])} ${top[1] === 1 ? "task" : "tasks"}.` : undefined,
            status: tileStatus(staleFlag), openLabel: "By cause ↓",
          };
        }} />
        <PlTile c={orph} open={open("sf_task_ownership_orphans")} label="Owner role dropped" make={(c) => {
          const tasks = sum(c.rows, "tasks");
          if (tasks <= 0) return null;
          return {
            headline: fmtShare(pctOf(gone, tasks)), unit: "of tasks", flagged: gone, population: tasks, noun: "tasks",
            cause: "Nobody can ALTER or RESUME them until ownership moves.", status: gone > 0 ? tileStatus(c.rows) : "ok",
          };
        }} />
        {otherTile("Overlapping runs allowed", roots, () => ({
          headline: fmtInt(overlap.length), unit: `of ${fmtInt(rootRows.length)} root tasks`,
          base: "Root tasks set to allow overlapping execution.", cause: overlap.length ? "Two runs can write the same table at once." : "No root task allows overlap.",
          openLabel: "Which ↓",
        }), scrollTo("th-settings"))}
        {otherTile("No error integration", roots, () => ({
          headline: fmtInt(noInt.length), unit: `of ${fmtInt(rootRows.length)} root tasks`,
          base: `${fmtInt(intSet)} have ERROR_INTEGRATION set; ${fmtInt(failingNoInt.length)} are failing without one.`,
          cause: "A failure lands in TASK_HISTORY and nowhere else.", openLabel: "Failures →",
        }), toFailures)}
      </Tiles4>
      <Grid>
        <div id="th-why">
          <PlCard c={stale} open={open("sf_task_suspended_or_stale")} title="Why tasks are not running" subtitle={`${fmtInt(staleFlag.length)} flagged tasks, by cause`}>
            {() => staleFlag.length ? <CauseSplitBar rows={staleFlag} column="finding" noun="tasks" labelFor={taskCause} onCauseClick={() => open("sf_task_suspended_or_stale")()} /> : null}
          </PlCard>
        </div>
        <div id="th-settings">
          <ChartCard title="Settings that bite later" subtitle="Root-task settings worth knowing · context, not scored here" onOpenCheck={toFailures} takeaway={null}>
            {roots.loading ? <Note>…</Note> : !roots.rows ? <Note>{`– ${roots.why || "not in this export"}`}</Note> : (
              <div>
                <div className="cx-block">
                  <CxEyebrow>{`Overlapping runs allowed · ${fmtInt(overlap.length)}`}</CxEyebrow>
                  {overlap.length ? <div className="cx-list">{overlap.map((r) => {
                    const ratio = p90Of.get(`${r.account_id}|${r.task_full_name}`) ?? null;
                    return (
                      <div key={`${r.account_id}|${r.task_full_name}`} className="cx-list-row">
                        <CxObjName full={taskName(p.dims as DimMaps, r.task_full_name)} id={r.task_id} />
                        <span>{`${scheduleText(r.task_schedule)} · ${ratio != null ? `p90 run ${fmtShare(ratio)} of the schedule` : "no skip data"}`}</span>
                      </div>
                    );
                  })}</div> : <Note>No root task allows overlapping runs.</Note>}
                </div>
                {rootRows.length > 0 && <div className="cx-block">
                  <CxEyebrow>{`ERROR_INTEGRATION on root tasks · ${fmtInt(rootRows.length)}`}</CxEyebrow>
                  <StackedShareBar ariaLabel="Root tasks with an error integration" valueFmt={(v) => `${fmtInt(v)} tasks`}
                    segments={[{ key: "set", label: "Set", value: intSet }, { key: "none", label: "Not set", value: noInt.length, color: "var(--c-other)" }]} />
                </div>}
              </div>
            )}
          </ChartCard>
        </div>
      </Grid>
      <PlCard c={stale} open={open("sf_task_suspended_or_stale")} title="Stopped tasks" subtitle="The flagged tasks, longest suspended or idle first · state from SHOW TASKS at export, last run from TASK_HISTORY · select a row for its panel">
        {() => {
          if (!staleRows.length) return null;
          const daysOf = (r: Row) => num(r.days_suspended) ?? num(r.stale_days);
          const maxDays = Math.max(1, ...staleRows.map((r) => daysOf(r) ?? 0));
          const neverRan = staleRows.filter((r) => !r.last_run_time).length;
          return (
            <CxTableE ariaLabel="Stopped tasks"
              cols={[{ label: "Task" }, { label: "Owner" }, { label: "State" }, { label: "Last run" }, { label: "Why" }, { label: "Days suspended or idle", num: true }]}
              foot={neverRan === staleRows.length ? `Last run: none of these ${fmtInt(neverRan)} ran inside the lookback that TASK_HISTORY keeps.` : undefined}
              rows={staleRows.map((r) => {
                const days = daysOf(r);
                return {
                  key: `${r.account_id}|${r.task_full_name}`, status: rowStatus(r),
                  onClick: openRow("sf_task_suspended_or_stale", "task_full_name", r.task_full_name, taskLabel(r, p.dims)),
                  cells: [<CxObjName full={taskName(p.dims as DimMaps, r.task_full_name || r.task_name)} id={r.task_id} />, String(r.owner || "–"),
                    r.state ? String(r.state).charAt(0).toUpperCase() + String(r.state).slice(1).toLowerCase() : "–",
                    r.last_run_time ? fmtDayShort(r.last_run_time) : "Not in the lookback",
                    <CxChip status={rowStatus(r)}>{taskCause(String(r.finding || "")).replace(/^./, (x) => x.toUpperCase())}</CxChip>,
                    days != null ? <CxCellBar value={days} max={maxDays} text={`${fmtInt(days)} d`} /> : "–"],
                };
              })} />
          );
        }}
      </PlCard>
    </div>
  );
};
PlTasksHygiene.ownsTiles = true;
(PlTasksHygiene as any).ownsLede = true;

export function PlTasksDynamic(p: ApPageProps) {
  const d = usePlData(p, ["sf_dt_refresh_failures_and_lag", "sf_stream_stale", "sf_stream_consumers", "sf_dt_unread_refresh_cost", "sf_dt_suspended_still_read",
    "sf_dt_downstream_orphans", "sf_dt_lag_keeps_warehouse_awake"]);
  const orph = d.sf_dt_downstream_orphans, awake = d.sf_dt_lag_keeps_warehouse_awake;
  const open = opener(p);
  const dt = d.sf_dt_refresh_failures_and_lag, st = d.sf_stream_stale, cons = d.sf_stream_consumers;
  const unread = d.sf_dt_unread_refresh_cost, susp = d.sf_dt_suspended_still_read;
  const lagRatio = (r: Row) => {
    const t = num(r.target_lag_seconds), o = num(r.p90_observed_lag_seconds);
    return t && t > 0 && o !== null ? o / t : null;
  };
  const isStale = (r: Row) => r.is_stale === true || String(r.is_stale).toLowerCase() === "true" || (num(r.days_to_stale) ?? 1) < 0;
  const dtName = (r: Row) => nameId(r.dt_full_name || r.dt_name, r.dt_id);

  // The figures the tiles and the lede share.
  const withTarget = dt.rows.filter((r) => lagRatio(r) !== null);
  const over = withTarget.filter((r) => (lagRatio(r) as number) > 1).sort((a, b) => (lagRatio(b) as number) - (lagRatio(a) as number));
  const staleNow = st.rows.filter(isStale).length;
  const unreadFlag = unread.rows.filter(isFlagged);
  const lede = dt.loading || st.loading ? "…" : [
    withTarget.length ? `${fmtInt(over.length)} of ${fmtInt(withTarget.length)} dynamic tables run behind their target lag` : null,
    st.rows.length ? `${fmtInt(staleNow)} of ${fmtInt(st.rows.length)} streams have gone stale` : null,
  ].filter(Boolean).join("; ") || null;
  React.useEffect(() => { if (p.setLede) p.setLede(lede ? (lede === "…" ? lede : `${lede}.`) : null); }, [lede]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="sx-page cx-e">
      <Tiles4>
        <PlTile c={dt} open={scrollTo("dt-lag")} label="Dynamic tables behind target" make={(c) => {
          if (!withTarget.length) return null;
          return {
            headline: fmtShare(pctOf(over.length, withTarget.length)), unit: "of dynamic tables",
            base: `${fmtInt(over.length)} of the ${fmtInt(withTarget.length)} that have a target lag.`,
            cause: over.length ? `Worst: ${dtName(over[0])}, p90 ${(lagRatio(over[0]) as number).toFixed(1)}× its target.` : "All within their target lag at p90.",
            status: tileStatus(c.rows.filter(isFlagged)), openLabel: "By table ↓",
          };
        }} />
        <PlTile c={st} open={scrollTo("dt-stale")} label="Streams stale" make={(c) => {
          if (!c.rows.length) return null;
          const soon = c.rows.filter((r) => !isStale(r) && (num(r.days_to_stale) ?? 99) < 7).length;
          const consN = sum(cons.rows, "consumer_count"), consOff = sum(cons.rows, "suspended_consumers");
          return {
            headline: fmtInt(staleNow), unit: `of ${fmtInt(c.rows.length)} streams`,
            base: `${fmtInt(soon)} more go stale within 7 days.${!cons.loading && !cons.note && consN > 0 ? ` ${fmtInt(consOff)} of ${fmtInt(consN)} consumers are suspended.` : ""}`,
            cause: staleNow ? "A stale stream has lost its changes; the consumer must reload in full." : undefined,
            status: staleNow ? "critical" : soon ? "warn" : "ok", openLabel: "Days left ↓",
          };
        }} />
        <PlTile c={unread} open={unreadFlag[0] ? openRow("sf_dt_unread_refresh_cost", "dt_full_name", unreadFlag[0].dt_full_name, dtName(unreadFlag[0])) : open("sf_dt_unread_refresh_cost")} label="Refreshed for nobody" make={(c) => {
          if (!c.rows.length) return null;
          const n = counts(c, "dynamic tables");
          const waste = c.priced ? usdSum(c, unreadFlag, "est_wasted_usd_list") : 0;
          return {
            headline: fmtInt(n.flagged), unit: ofPop(n).trim(),
            base: `0 reads in ${fmtInt(coveredDays(p.filters.window))} days.${waste > 0 ? ` ${usd0(waste)} possible waste.` : ""}`,
            cause: unreadFlag[0] ? `${dtName(unreadFlag[0])}: ${fmtInt(unreadFlag[0].refreshes)} refreshes, no reader.` : "Every refreshed table was read.",
            status: tileStatus(unreadFlag), openLabel: unreadFlag.length ? "Open the worst →" : "Open check →",
          };
        }} />
        <PlTile c={susp} open={open("sf_dt_suspended_still_read")} label="Suspended but still read" make={(c) => {
          const fl = c.rows.filter(isFlagged);
          const n = counts(c, "dynamic tables");
          const oldest = fl.map((r) => (r.suspended_since ? String(r.suspended_since).slice(0, 10) : null)).filter((x): x is string => !!x).sort()[0];
          return {
            headline: fmtInt(n.flagged), unit: ofPop(n).trim(),
            base: `${fmtInt(sum(fl, "read_queries"))} reads since they stopped.${oldest ? ` The oldest was suspended ${fmtDayShort(oldest)}.` : ""}`,
            cause: fl.length ? "Readers get rows frozen on the day the refresh stopped." : undefined,
            status: tileStatus(fl), openLabel: "Refresh state ↓",
          };
        }} />
      </Tiles4>
      <Grid>
        <div id="dt-lag">
        <PlCard c={dt} open={open("sf_dt_refresh_failures_and_lag")} title="Lag vs target, by dynamic table" subtitle="p90 observed lag ÷ target lag, on a doubling scale · bars grow from the target line">
          {(c) => {
            const list = c.rows.filter((r) => lagRatio(r) !== null).sort((x, y) => (lagRatio(y) as number) - (lagRatio(x) as number));
            if (!list.length) return null;
            const l2 = (v: number) => Math.log2(Math.max(v, 1 / 64));
            const lo = Math.min(-1, Math.floor(l2(Math.min(...list.map((r) => lagRatio(r) as number))))), hi = Math.max(1, Math.ceil(l2(Math.max(...list.map((r) => lagRatio(r) as number)))));
            const at = (v: number) => (100 * (l2(v) - lo)) / (hi - lo);
            // Status from the value shown: over 1.5x critical, over 1x warning, 1x or less on target.
            const band = (x: number) => (x > 1.5 ? "CRITICAL" : x > 1 ? "WARN" : "OK");
            const tickAt = [lo, hi].map((e) => ({ at: at(2 ** e), label: `${2 ** e >= 1 ? fmtInt(2 ** e) : `1/${fmtInt(2 ** -e)}`}×` }));
            return <CxTrackRows ariaLabel="Observed vs target lag by dynamic table" line={{ at: at(1), label: "1× target" }} ticks={tickAt}
              legend={<CxDotLegend statuses={["CRITICAL", "WARN", "OK"]} words={{ CRITICAL: "Critical · over 1.5×", WARN: "Warning · over 1× up to 1.5×", OK: "On target · 1× or less" }} />}
              rows={list.map((r) => {
                const x = lagRatio(r) as number;
                return {
                  key: `${r.account_id}|${r.dt_full_name}`, name: String(r.dt_full_name || r.dt_name || "(no name in this export)"), id: r.dt_id, status: band(x),
                  from: at(1), to: at(x), color: x > 1 ? "var(--c1)" : "var(--c-other)",
                  strong: `${dur(r.p90_observed_lag_seconds)} vs ${dur(r.target_lag_seconds)} target`, rest: `${x.toFixed(x >= 10 ? 0 : 1)}× the target`,
                  onClick: () => DrawerBus.open({ id: "sf_dt_refresh_failures_and_lag", col: "dt_full_name", val: String(r.dt_full_name), label: dtName(r) }),
                };
              })} />;
          }}
        </PlCard>
        </div>
        <div id="dt-stale">
        <PlCard c={st} open={open("sf_stream_stale")} title="Days until a stream goes stale" subtitle="with the state of its consuming tasks">
          {(c) => {
            const consBy = new Map<string, Row>();
            cons.rows.forEach((r) => consBy.set(`${r.account_id}|${r.stream_fqn}`, r));
            const items = c.rows.filter((r) => num(r.days_to_stale) !== null).map((r) => {
              const days = num(r.days_to_stale) as number;
              const k = consBy.get(`${r.account_id}|${r.stream_fqn}`);
              let who = "";
              if (k) {
                const n = numOrZero(k.consumer_count);
                who = n === 0 ? "no consumer" : numOrZero(k.suspended_consumers) > 0 ? `${fmtInt(k.suspended_consumers)} of ${fmtInt(n)} consumers suspended` : `${fmtInt(n)} consumer${n === 1 ? "" : "s"} running`;
              } else if (!cons.loading && !cons.note) who = "no consumer";
              const when = isStale(r) ? (days < 0 ? `Stale ${fmtInt(Math.abs(Math.round(days)))} d` : "Stale") : `${fmtInt(Math.round(days))} d left`;
              return { key: `${r.account_id}|${r.stream_fqn}`, name: String(r.stream_fqn || r.stream_name || "(no name in this export)"), days: isStale(r) && days >= 0 ? -0.5 : days, note: who ? `${when} · ${who}` : when };
            });
            if (!items.length) return null;
            const sorted = [...items].sort((x, y) => x.days - y.days);
            const lo = Math.min(0, ...sorted.map((x) => x.days)), hi = Math.max(1, ...sorted.map((x) => x.days));
            const at = (v: number) => (100 * (v - lo)) / (hi - lo || 1);
            return <CxTrackRows ariaLabel="Days until each stream goes stale" line={{ at: at(0), label: "Today" }}
              ticks={[{ at: 0, label: lo < 0 ? `${fmtInt(Math.abs(Math.round(lo)))} d ago` : "0" }, { at: 100, label: `+${fmtInt(Math.round(hi))} d` }].filter((t) => !(lo === 0 && t.at === 0))}
              legend={<CxSwatches items={[["var(--st-crit)", "Already stale"], ["var(--st-warn)", "Under 7 days left"], ["var(--c-other)", "More time left"]]} />}
              rows={sorted.map((x) => ({
                key: x.key, name: x.name, status: x.days < 0 ? "CRITICAL" : x.days < 7 ? "WARN" : "OK", from: at(0), to: at(x.days),
                color: x.days < 0 ? "var(--st-crit)" : x.days < 7 ? "var(--st-warn)" : "var(--c-other)",
                strong: x.note.split(" · ")[0], rest: x.note.split(" · ").slice(1).join(" · ") || undefined,
              }))} />;
          }}
        </PlCard>
        </div>
      </Grid>
      <PlCard c={dt} open={open("sf_dt_refresh_failures_and_lag")} title="Refresh state, by dynamic table"
        subtitle={`Last ${fmtInt(coveredDays(p.filters.window))} days · share of refreshes that failed, fell behind target or ran in full · select a row for its panel`}>
        {(c) => {
          const suspBy = new Map(susp.rows.filter(isFlagged).map((r) => [`${r.account_id}|${r.dt_full_name}`, r]));
          const rows = [...c.rows].sort((a, b) => numOrZero(b.failure_pct) + numOrZero(b.lag_breach_pct) - numOrZero(a.failure_pct) - numOrZero(a.lag_breach_pct));
          return (
            <CxTableE ariaLabel="Refresh state by dynamic table" n={10}
              cols={[{ label: "Dynamic table" }, { label: "Refreshes", num: true }, { label: "Failed", num: true }, { label: "Behind target", num: true }, { label: "Full refresh", num: true }, { label: "State" }]}
              rows={rows.map((r) => {
                const s = suspBy.get(`${r.account_id}|${r.dt_full_name}`);
                const lastState = String(r.last_state || "–").toLowerCase().replace(/^./, (x) => x.toUpperCase());
                return {
                  key: `${r.account_id}|${r.dt_full_name}`, status: rowStatus(r),
                  onClick: openRow("sf_dt_refresh_failures_and_lag", "dt_full_name", r.dt_full_name, dtName(r)),
                  cells: [<CxObjName full={String(r.dt_full_name || r.dt_name || "(no name in this export)")} id={r.dt_id} />, fmtInt(r.refreshes), pctText(r.failure_pct), pctText(r.lag_breach_pct), pctText(r.full_pct),
                    s ? <CxChip status="CRITICAL">{`Suspended · ${fmtInt(s.read_queries)} reads`}</CxChip> : <CxChip status={String(r.last_state || "").toUpperCase() === "FAILED" ? "CRITICAL" : "OK"}>{lastState}</CxChip>],
                };
              })} />
          );
        }}
      </PlCard>
      <Grid>
        <PlCard c={awake} open={open("sf_dt_lag_keeps_warehouse_awake")} title="Refreshes that keep a warehouse awake" subtitle="Refreshes sooner than the auto-suspend · the $ is part of idle spend">
          {(c) => {
            const items: StatusBarItem[] = c.rows.filter((r) => numOrZero(r.dt_keepawake_credits) > 0).map((r) => {
              const v = c.priced ? usd(c, r, "est_idle_context_usd_list") : numOrZero(r.dt_keepawake_credits);
              return {
                key: `${r.account_id}|${r.warehouse_id}`, name: nameId(r.warehouse_name, r.warehouse_id), value: v, status: rowStatus(r), wh: r.warehouse_id, row: r,
                valueText: [`${c.priced ? usd0(v) : `${fmtInt(Math.round(v))} credits`} of idle`, r.top_dt_full_name ? `${String(r.top_dt_full_name).split(".").pop()} every ${dur(r.top_dt_every_s)}` : null,
                  `auto-suspend ${dur(r.auto_suspend_s)}`].filter(Boolean).join(" · "),
              };
            });
            if (items.length === 1) {
              const r = items[0].row as Row, it = items[0];
              const n = counts(c, "warehouses");
              return (
                <div>
                  <div className="cx-statnum"><b>{c.priced ? usd0(it.value) : `${fmtInt(Math.round(it.value))} credits`}</b><span className="cx-muted">{` of idle spend · ${fmtInt(n.flagged)}${ofPop(n)}`}</span></div>
                  <CxStat>{`Warehouse ${it.name} is kept awake${r.top_dt_full_name ? ` by ${String(r.top_dt_full_name).split(".").pop()} refreshing every ${dur(r.top_dt_every_s)}` : ""}, sooner than its auto-suspend of ${dur(r.auto_suspend_s)}.`}</CxStat>
                  <div className="cx-foot">{"Already part of idle spend, so not added to it."}</div>
                </div>
              );
            }
            return items.length ? <StatusBars items={items} n={8} ariaLabel="Warehouses kept awake by dynamic-table refreshes"
              onBarClick={(it) => DrawerBus.open({ id: "sf_dt_lag_keeps_warehouse_awake", col: "warehouse_id", val: String(it.wh), label: it.name })} />
              : <Note>No dynamic table refreshes sooner than its warehouse can suspend.</Note>;
          }}
        </PlCard>
        <PlCard c={orph} open={open("sf_dt_downstream_orphans")} title="DOWNSTREAM tables that never refresh" subtitle="TARGET_LAG = DOWNSTREAM with no running consumer · days since its data">
          {(c) => {
            const items: CxBarRow[] = c.rows.filter(isFlagged).map((r) => ({
              key: `${r.account_id}|${r.dt_full_name}`, name: String(r.dt_full_name || r.dt_name || "(no name in this export)"), id: r.dt_id, value: numOrZero(r.days_since_data), status: rowStatus(r),
              strong: `${fmtInt(r.days_since_data)} d old`, rest: r.finding === "manual_only" ? "refreshed only at creation or by hand" : "no scheduled refresh",
              onClick: () => DrawerBus.open({ id: "sf_dt_downstream_orphans", col: "dt_full_name", val: String(r.dt_full_name), label: dtName(r) }),
            })).sort((x, y) => y.value - x.value);
            const ok = c.rows.filter((r) => r.finding === "ok").length;
            return items.length ? <CxBarRows rows={items} ariaLabel="DOWNSTREAM dynamic tables that never refresh" />
              : <Note>{c.rows.length ? `All ${fmtInt(ok)} DOWNSTREAM tables refresh with a consumer.` : "No dynamic table uses TARGET_LAG = DOWNSTREAM."}</Note>;
          }}
        </PlCard>
      </Grid>
    </div>
  );
};
PlTasksDynamic.ownsTiles = true;
(PlTasksDynamic as any).ownsLede = true;

// ═══════════════════════ Data loading ═══════════════════════

export function PlLoadingPipes(p: ApPageProps) {
  const d = usePlData(p, ["sf_pipe_cost_and_files", "sf_pipe_inactive", "sf_load_snowpipe_latency", "sf_load_streaming_channel_errors", "sf_pipe_invalid_or_unnotified"]);
  const alerts = d.sf_pipe_invalid_or_unnotified;
  const alertsN = counts(alerts, "pipes");
  const open = opener(p);
  const pc = d.sf_pipe_cost_and_files, pi = d.sf_pipe_inactive, lat = d.sf_load_snowpipe_latency, ch = d.sf_load_streaming_channel_errors;
  const pipeName = (r: Row) => nameId(r.pipe_full_name || r.pipe_name, r.pipe_id);

  // The figures the tiles and the lede share.
  const gbAll = sum(pc.rows, "gb_inserted");
  const rate = (r: Row) => (numOrZero(r.gb_inserted) > 0 ? (pc.priced ? usd(pc, r, "est_pipe_usd_list") : numOrZero(r.credits)) / numOrZero(r.gb_inserted) : 0);
  const rateAll = gbAll > 0 ? (pc.priced ? usdSum(pc, pc.rows, "est_pipe_usd_list") : sum(pc.rows, "credits")) / gbAll : null;
  const worstPipe = [...pc.rows].filter((r) => numOrZero(r.gb_inserted) > 0).sort((a, b) => rate(b) - rate(a))[0];
  // $/GB always at 2 decimals.
  const rateText = (v: number) => (pc.priced ? `${fmtMoney(v, 2)} / GB` : `${v.toFixed(2)} credits / GB`);
  const silentN = !pi.loading && !pi.note ? counts(pi, "pipes") : null;
  const lede = pc.loading || pi.loading ? "…" : [
    worstPipe && rateAll ? `One pipe pays ${(rate(worstPipe) / rateAll).toFixed(rate(worstPipe) / rateAll >= 10 ? 0 : 1)}× the all-pipe cost per GB; its files average ${Number(numOrZero(worstPipe.avg_file_mb)).toFixed(1)} MB` : null,
    silentN && silentN.flagged > 0 ? `${fmtInt(silentN.flagged)}${ofPop(silentN)} have gone quiet` : null,
  ].filter(Boolean).join(". ") || null;
  React.useEffect(() => { if (p.setLede) p.setLede(lede ? (lede === "…" ? lede : `${lede}.`) : null); }, [lede]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="cx-e">
      <Tiles>
        <PlTile c={pc} open={open("sf_pipe_cost_and_files")} label="Snowpipe cost per GB" make={(c) => {
          if (gbAll <= 0 || rateAll === null) return null;
          const n = counts(c, "pipes");
          return {
            headline: pc.priced ? fmtMoney(rateAll, 2) : rateAll.toFixed(2), unit: pc.priced ? "/ GB, all pipes" : "credits / GB, all pipes",
            base: `${fmtInt(n.population ?? c.rows.length)} pipes.${worstPipe ? ` The worst pays ${rateText(rate(worstPipe))}: ${pipeName(worstPipe)}.` : ""}`,
            cause: "Per-GB cost differs by pipe. Small files add a per-file charge only on the older Snowpipe pricing.",
            status: tileStatus(c.rows.filter(isFlagged)),
          };
        }} />
        <PlTile c={pi} open={open("sf_pipe_inactive")} label="Silent pipes" make={(c) => {
          const flagged = c.rows.filter(isFlagged);
          const n = counts(c, "pipes");
          const longest = Math.max(0, ...flagged.map((r) => numOrZero(r.days_since_load)));
          const lastFailed = flagged.filter((r) => /fail|error/i.test(String(r.last_copy_status || ""))).length;
          return {
            headline: fmtInt(n.flagged), unit: ofPop(n).trim(),
            base: flagged.length ? `${longest > 0 ? `The longest went ${fmtInt(longest)} days without a load.` : "No load in the lookback."} ${fmtInt(lastFailed)} ${lastFailed === 1 ? "pipe's" : "pipes'"} last load failed.` : "Every pipe loaded recently.",
            cause: flagged.length ? "Nothing alerts when a pipe stops receiving files." : undefined,
            status: tileStatus(flagged),
          };
        }} />
        <PlTile c={lat} open={open("sf_load_snowpipe_latency")} label="Slowest p95 load" make={(c) => {
          const w = [...c.rows].filter((r) => num(r.p95_latency_seconds) !== null).sort((a, b) => numOrZero(b.p95_latency_seconds) - numOrZero(a.p95_latency_seconds))[0];
          if (!w) return null;
          const n = counts(c, "pipes");
          return {
            headline: dur(w.p95_latency_seconds), unit: "file staged → loaded",
            base: `${fmtInt(n.flagged)}${ofPop(n)} flagged. The slowest: ${String(w.pipe_display_name || pipeName(w))}.`,
            status: tileStatus(c.rows.filter(isFlagged)),
          };
        }} />
        <PlTile c={ch} open={open("sf_load_streaming_channel_errors")} label="Streaming rows rejected" make={(c) => {
          const parsed = sum(c.rows, "parsed_rows_window");
          if (parsed <= 0) return null;
          const n = counts(c, "channels");
          const w = [...c.rows].filter((r) => numOrZero(r.parsed_rows_window) > 0)
            .sort((a, b) => numOrZero(b.error_rows_window) / numOrZero(b.parsed_rows_window) - numOrZero(a.error_rows_window) / numOrZero(a.parsed_rows_window))[0];
          return {
            headline: fmtShare(pctOf(sum(c.rows, "error_rows_window"), parsed)), unit: "of rows",
            base: `${fmtInt(n.flagged)}${ofPop(n)} flagged.${w && numOrZero(w.error_rows_window) > 0 ? ` ${nameId(w.channel_full_name, w.channel_id)} rejects ${fmtShare(pctOf(numOrZero(w.error_rows_window), numOrZero(w.parsed_rows_window)))} of its rows.` : ""}`,
            status: tileStatus(c.rows.filter(isFlagged)),
          };
        }} />
      </Tiles>
      <Grid>
        <PlCard c={pc} open={open("sf_pipe_cost_and_files")} title="Cost per GB, by pipe" subtitle="By pipe, with its average file size · dot = check status">
          {(c) => {
            const items: CxBarRow[] = c.rows.filter((r) => numOrZero(r.gb_inserted) > 0).map((r) => ({
              key: `${r.account_id}|${r.pipe_full_name}`, name: String(r.pipe_full_name || r.pipe_name || "(no name in this export)"), id: r.pipe_id, value: rate(r), status: rowStatus(r),
              strong: rateText(rate(r)), rest: `${Number(numOrZero(r.avg_file_mb)).toFixed(1)} MB files`,
            })).sort((x, y) => y.value - x.value);
            if (!items.length) return null;
            // Spend by the pipe's average file size: where the small files land.
            const bins: [string, (mb: number) => boolean][] = [["files under 1 MB", (mb) => mb < 1], ["1–10 MB", (mb) => mb >= 1 && mb < 10], ["10–100 MB", (mb) => mb >= 10 && mb < 100], ["100 MB and up", (mb) => mb >= 100]];
            const col = c.priced ? "est_pipe_usd_list" : "credits";
            const val = (r: Row) => (c.priced ? usd(c, r, col) : numOrZero(r[col]));
            const segs = bins.map(([label, test]) => ({ key: label, label, value: c.rows.filter((r) => r.avg_file_mb != null && test(numOrZero(r.avg_file_mb))).reduce((s, r) => s + val(r), 0) }))
              .concat([{ key: "none", label: "(no file size)", value: c.rows.filter((r) => r.avg_file_mb == null).reduce((s, r) => s + val(r), 0), unknown: true } as any])
              .filter((s) => s.value > 0);
            return (
              <div className="pl-stack">
                <CxBarRows rows={items} ariaLabel="Cost per GB by pipe" />
                {segs.length > 1 && <div>
                  <div className="pl-note chart-note-oneline">{`Snowpipe ${c.priced ? "spend" : "credits"} by the pipe's average file size · ${c.priced ? usd0(segs.reduce((x, y) => x + y.value, 0)) : `${fmtInt(Math.round(segs.reduce((x, y) => x + y.value, 0)))} credits`} in all, spend not waste`}</div>
                  <StackedShareBar segments={segs} valueFmt={c.priced ? usd0 : (v) => `${fmtInt(Math.round(v))} credits`} ariaLabel="Snowpipe spend by average file size" />
                </div>}
              </div>
            );
          }}
        </PlCard>
        <PlCard c={lat} open={open("sf_load_snowpipe_latency")} title="p95 load latency, by pipe" subtitle="Time from file staged to loaded · with files loaded">
          {(c) => {
            const items: CxBarRow[] = c.rows.filter((r) => num(r.p95_latency_seconds) !== null).map((r) => ({
              key: `${r.account_id}|${r.pipe_full_name}|${r.table_id}`, name: String(r.pipe_display_name || r.pipe_full_name || r.pipe_name || "(no name in this export)"), id: r.pipe_display_name ? null : r.pipe_id,
              value: numOrZero(r.p95_latency_seconds), status: rowStatus(r), strong: dur(r.p95_latency_seconds), rest: `${fmtInt(r.files)} files`,
            })).sort((x, y) => y.value - x.value);
            return items.length ? <CxBarRows rows={items} n={10} ariaLabel="p95 load latency by pipe" /> : null;
          }}
        </PlCard>
      </Grid>
      <Grid>
        <PlCard c={pi} open={open("sf_pipe_inactive")} title="Silent pipes" subtitle="Days since the last load">
          {(c) => {
            const rows = c.rows.filter(isFlagged).sort((x, y) => (num(y.days_since_load) ?? -1) - (num(x.days_since_load) ?? -1));
            if (!rows.length) return null;
            const word = (v: any) => { const t = String(v || "").toLowerCase().replace(/_/g, " "); return t ? t.charAt(0).toUpperCase() + t.slice(1) : "No load in the lookback"; };
            return <CxTableE ariaLabel="Days since last load by pipe" cols={[{ label: "Pipe" }, { label: "Since last load", num: true }, { label: "Last load" }]}
              rows={rows.map((r) => {
                const days = num(r.days_since_load);
                return { key: `${r.account_id}|${r.pipe_full_name}`, status: rowStatus(r),
                  cells: [<CxObjName full={String(r.pipe_full_name || r.pipe_name || "(no name in this export)")} id={r.pipe_id} />, days !== null ? <b>{`${fmtInt(days)} d`}</b> : "–", days !== null || r.last_copy_status ? word(r.last_copy_status) : "No load in the lookback"] };
              })} />;
          }}
        </PlCard>
        <PlCard c={ch} open={open("sf_load_streaming_channel_errors")} title="Rows rejected, by channel" subtitle="Error rows as a share of parsed rows · bars scaled to the highest">
          {(c) => {
            const items: CxBarRow[] = c.rows.filter((r) => numOrZero(r.parsed_rows_window) > 0).map((r) => {
              const pct = pctOf(numOrZero(r.error_rows_window), numOrZero(r.parsed_rows_window)) ?? 0;
              return { key: `${r.account_id}|${r.channel_id}`, name: String(r.channel_full_name || r.channel_name || "(no name in this export)"), id: r.channel_id, value: pct, status: rowStatus(r),
                strong: fmtShare(pct), rest: `${fmtInt(r.error_rows_window)} of ${fmtInt(r.parsed_rows_window)} rows` };
            }).sort((x, y) => y.value - x.value);
            if (!items.length) return null;
            const zero = items.filter((x) => x.value === 0).length;
            return <div><CxBarRows rows={items} n={10} ariaLabel="Rows rejected by channel" />
              <div className="cx-foot">{`Bars scaled to the highest share, ${fmtShare(Math.max(...items.map((x) => x.value)))}.${zero ? ` ${fmtInt(zero)} ${zero === 1 ? "channel" : "channels"} rejected no rows.` : ""}`}</div></div>;
          }}
        </PlCard>
      </Grid>
      <PlCard c={alerts} open={open("sf_pipe_invalid_or_unnotified")} title="Broken pipes, and failures nobody hears about"
        subtitle={`${fmtInt(alertsN.flagged)}${ofPop(alertsN)} are invalid, or auto-ingest with no error integration · failed files in the last ${fmtInt(coveredDays(p.filters.window))} days`}>
        {(c) => {
          const rank = (r: Row) => (rowStatus(r) === "CRITICAL" ? 0 : 1);
          const rows = c.rows.filter(isFlagged).sort((a, b) => rank(a) - rank(b) || numOrZero(b.failed_files) - numOrZero(a.failed_files));
          if (!rows.length) return null;
          return (
            <CxTableE ariaLabel="Pipes that are broken or send no error alerts" n={8}
              cols={[{ label: "Pipe" }, { label: "Failed files", num: true }, { label: "Why" }]}
              rows={rows.map((r) => ({
                key: `${r.account_id}|${r.pipe_full_name}`, status: rowStatus(r),
                onClick: openRow("sf_pipe_invalid_or_unnotified", "pipe_full_name", r.pipe_full_name, nameId(r.pipe_full_name, r.pipe_id)),
                cells: [<CxObjName full={String(r.pipe_full_name || r.pipe_name || "(no name in this export)")} id={r.pipe_id} />, fmtInt(r.failed_files),
                  <CxChip status={rowStatus(r)}>{r.finding === "invalid" ? "Invalid" : r.finding === "failing_unnotified" ? "Files fail, no error alert" : "No error alert"}</CxChip>],
              }))} />
          );
        }}
      </PlCard>
    </div>
  );
};
PlLoadingPipes.ownsTiles = true;
(PlLoadingPipes as any).ownsLede = true;

/** " · via PIPE" when the same table shows on more than one row, so the rows tell apart. */
function loadVia(r: Row, rows: Row[]): string {
  const same = rows.filter((x) => x.account_id === r.account_id && String(x.table_id) === String(r.table_id)).length;
  if (same < 2) return "";
  return r.pipe_full_name ? ` · via ${String(r.pipe_full_name).split(".").pop()}` : " · via COPY";
}

export function PlLoadingCopy(p: ApPageProps) {
  const d = usePlData(p, ["sf_load_copy_errors", "sf_load_small_files", "sf_obj_iceberg_compaction_cost", "sf_obj_external_tables", "sf_obj_iceberg_tables",
    "sf_load_bulk_copy_vs_snowpipe", "sf_load_copy_listing_overhead"]);
  const bulk = d.sf_load_bulk_copy_vs_snowpipe, listing = d.sf_load_copy_listing_overhead;
  const open = opener(p);
  const ce = d.sf_load_copy_errors, sf = d.sf_load_small_files, ic = d.sf_obj_iceberg_compaction_cost;
  const ext = d.sf_obj_external_tables, ice = d.sf_obj_iceberg_tables;
  const tableName = (r: Row) => nameId(r.table_full_name || r.table_fqn || r.table_name, r.table_id);
  const bad = (r: Row) => numOrZero(r.failed_files) + numOrZero(r.partial_files);

  // The figures the tiles and the lede share.
  const files = sum(ce.rows, "files"), badAll = ce.rows.reduce((s, r) => s + bad(r), 0);
  const ceN = !ce.loading && !ce.note ? counts(ce, "tables") : null;
  const extFlag = ext.rows.filter(isFlagged);
  const lede = ce.loading ? "…" : files > 0 && ceN
    ? `${fmtShare(pctOf(badAll, files))} of files failed or loaded in part, on ${fmtInt(ceN.flagged)}${ofPop(ceN)}.`
    : null;
  React.useEffect(() => { if (p.setLede) p.setLede(lede); }, [lede]); // eslint-disable-line react-hooks/exhaustive-deps

  // An error message cut to its kind: the text before any position, file or value.
  const errKind = (msg: any) => {
    const s = String(msg || "").trim();
    if (!s) return "";
    return s.replace(/[,:;(].*$/, "").replace(/\s+(at|in|on)\s.*$/i, "").slice(0, 48).trim().toLowerCase();
  };
  return (
    <div className="sx-page cx-e">
      <Tiles4>
        <PlTile c={ce} open={scrollTo("lc-failed")} label="Files failed or partly loaded" make={(c) => {
          if (files <= 0) return null;
          const n = counts(c, "tables");
          const worst = [...c.rows].sort((a, b) => numOrZero(b.failed_or_partial_pct) - numOrZero(a.failed_or_partial_pct))[0];
          return {
            headline: fmtShare(pctOf(badAll, files)), unit: "of files",
            base: `${fmtInt(badAll)} of ${fmtInt(files)} files, on ${fmtInt(n.flagged)}${ofPop(n)}.`,
            cause: worst && bad(worst) > 0 ? `Worst: ${tableName(worst)}, ${pctText(worst.failed_or_partial_pct)}.` : undefined,
            status: tileStatus(c.rows.filter(isFlagged)), openLabel: "By table ↓",
          };
        }} />
        <PlTile c={sf} open={scrollTo("lc-small")} label="Small files" make={(c) => {
          const files = sum(c.rows, "files");
          if (files <= 0) return null;
          const small = c.rows.reduce((s, r) => s + numOrZero(r.files) * numOrZero(r.small_file_pct) / 100, 0);
          const n = counts(c, "tables");
          return {
            headline: fmtShare(pctOf(small, files)), unit: "of files",
            base: `${fmtInt(n.flagged)}${ofPop(n)}. Files average ${(sum(c.rows, "total_gb") * 1024 / files).toFixed(1)} MB.`,
            cause: "Each file pays a fixed load overhead: batch them to 100–250 MB.",
            status: tileStatus(c.rows.filter(isFlagged)), openLabel: "By table ↓",
          };
        }} />
        <PlTile c={ic} open={scrollTo("lc-ice")} label="Iceberg compaction nobody reads" make={(c) => {
          if (!c.priced) return { headline: null, missingReason: "No $/credit price in this export." };
          const flagged = c.rows.filter(isFlagged);
          const m = c.f && c.f.money;
          const total = m && m.unit !== "currency" && Number.isFinite(Number(m.usd)) ? Number(m.usd) : usdSum(c, flagged, "est_wasted_usd_list");
          const n = counts(c, "tables");
          return {
            headline: usd0(total), unit: "possible waste",
            base: `${fmtInt(n.flagged)}${ofPop(n)}, ${fmtInt(flagged.filter((r) => numOrZero(r.read_queries) === 0).length)} with no reads at all.`,
            status: tileStatus(flagged), openLabel: "By table ↓",
          };
        }} />
        <PlTile c={ext} open={scrollTo("lc-fresh")} label="External tables broken or stale" make={(c) => {
          if (!c.rows.length) return null;
          const n = counts(c, "external tables");
          const invalid = extFlag.filter((r) => truthy(r.is_invalid));
          const top = invalid[0] || extFlag[0];
          return {
            headline: fmtInt(n.flagged), unit: ofPop(n).trim(),
            base: `${fmtInt(invalid.length)} invalid, ${fmtInt(extFlag.filter((r) => numOrZero(r.read_queries) === 0).length)} with no reads.`,
            cause: top ? `${nameId(top.table_fqn, top.table_id)}: ${String(top.reasons || "flagged").split(";")[0]}.` : "Every external table is valid and read.",
            status: tileStatus(extFlag), openLabel: "Freshness ↓",
          };
        }} />
      </Tiles4>
      <Grid>
        <div id="lc-failed">
        <PlCard c={ce} open={open("sf_load_copy_errors")} title="Failed % by table" subtitle="Failed or partly loaded files, of all files · bars scaled to the highest">
          {(c) => {
            const hit = c.rows.filter((r) => bad(r) > 0);
            if (!hit.length) return null;
            const items: CxBarRow[] = hit.map((r) => {
              const pct = pctOf(bad(r), numOrZero(r.files)) ?? 0;
              return {
                key: `${r.account_id}|${r.table_id}|${r.pipe_full_name}`, name: String(r.table_full_name || r.table_fqn || r.table_name || "(no name in this export)"), id: r.table_id, value: pct, status: rowStatus(r),
                strong: fmtShare(pct), rest: `${fmtInt(r.failed_files)} failed + ${fmtInt(r.partial_files)} partial of ${fmtInt(r.files)}${loadVia(r, hit)}`,
                onClick: () => DrawerBus.open({ id: "sf_load_copy_errors", col: "table_id", val: String(r.table_id), label: tableName(r) }),
              };
            }).sort((x, y) => y.value - x.value);
            const m = new Map<string, number>();
            let total = 0;
            hit.forEach((r) => { const k = errKind(r.last_error_message) || "(no error message)"; m.set(k, (m.get(k) || 0) + bad(r)); total += bad(r); });
            const why = rankTally([...m.entries()], total, (v) => `${fmtInt(v)} files`, 6, (k) => k.charAt(0).toUpperCase() + k.slice(1));
            return (
              <div>
                <CxBarRows rows={items} ariaLabel="Failed files by table" />
                {why.length > 0 && <div className="cx-block"><CxEyebrow>Why, by each table's last error</CxEyebrow><CxRanked items={why} ariaLabel="Failed files by error kind" /></div>}
              </div>
            );
          }}
        </PlCard>
        </div>
        <div id="lc-small">
        <PlCard c={sf} open={open("sf_load_small_files")} title="Small files by table" subtitle="Share of each table's files under the small-file mark · average file size">
          {(c) => {
            const hit = c.rows.filter((r) => numOrZero(r.files) > 0);
            const items: CxBarRow[] = hit.map((r) => ({
              key: `${r.account_id}|${r.table_id}|${r.pipe_full_name}`, name: String(r.table_full_name || r.table_fqn || r.table_name || "(no name in this export)"), id: r.table_id, value: numOrZero(r.small_file_pct), status: rowStatus(r),
              strong: `${pctText(r.small_file_pct)} small`, rest: `avg ${Number(numOrZero(r.avg_file_mb)).toFixed(1)} MB${loadVia(r, hit)}`,
            })).sort((x, y) => y.value - x.value);
            return items.length ? <CxBarRows rows={items} max={100} n={10} ariaLabel="Small files by table" /> : null;
          }}
        </PlCard>
        </div>
      </Grid>
      <Grid>
        <PlCard c={listing} open={open("sf_load_copy_listing_overhead")} title="COPY time spent listing files"
          subtitle="Share of COPY time spent listing the stage path, by user and warehouse · listing runs in cloud services, so it has no price here">
          {(c) => {
            const items: CxBarRow[] = c.rows.filter((r) => numOrZero(r.list_minutes) > 0).map((r) => ({
              key: `${r.account_id}|${r.warehouse_id}|${r.user_name}`, name: String(r.user_name || "(no user in this export)"), value: numOrZero(r.list_pct), status: rowStatus(r),
              strong: pctText(r.list_pct), rest: `${dur(numOrZero(r.list_minutes) * 60)} listing in ${fmtInt(r.copies)} COPY ${numOrZero(r.copies) === 1 ? "run" : "runs"} · on ${nameId(r.warehouse_name, r.warehouse_id)}`,
            })).sort((x, y) => y.value - x.value);
            return items.length ? <CxBarRows rows={items} n={8} ariaLabel="COPY listing time by warehouse and user" /> : null;
          }}
        </PlCard>
        <div>
          <div id="lc-ice">
          <XCard c={ic} open={open("sf_obj_iceberg_compaction_cost")} title="Iceberg compaction vs reads" subtitle="Compaction cost by table, with its reads">
            {(c) => {
              const col = c.priced ? "est_compaction_usd_list" : "compaction_credits";
              const items: CxBarRow[] = c.rows.filter((r) => numOrZero(r[col]) > 0).map((r) => {
                const v = c.priced ? usd(c, r, col) : numOrZero(r[col]);
                const dropped = r.is_dropped === true || String(r.is_dropped).toLowerCase() === "true";
                return {
                  key: `${r.account_id}|${r.table_id}`, name: String(r.table_fqn || r.table_name || "(no name in this export)"), id: r.table_id, value: v, status: rowStatus(r),
                  strong: c.priced ? usd0(v) : `${fmtInt(v)} credits`, rest: `${fmtInt(r.read_queries)} ${numOrZero(r.read_queries) === 1 ? "read" : "reads"}${dropped ? " · table dropped" : ""}`,
                };
              }).sort((x, y) => y.value - x.value);
              return items.length ? <CxBarRows rows={items} n={10} legend={false} ariaLabel="Iceberg compaction cost by table" /> : null;
            }}
          </XCard>
          </div>
          <XCard c={bulk} open={open("sf_load_bulk_copy_vs_snowpipe")} title="Frequent small COPY loads"
            subtitle="COPY run time on the warehouse vs Snowpipe's credits per GB · an estimate, never added to savings">
            {(c) => {
              const fits = c.rows.filter((r) => r.verdict === "snowpipe_fits");
              const val = (r: Row) => (c.priced ? usd(c, r, "est_saving_usd_list") : numOrZero(r.est_saving_credits));
              const money = (v: number) => (c.priced ? usd0(v) : `${fmtInt(Math.round(v))} credits`);
              const line = (r: Row) => `${r.user_name} on ${nameId(r.warehouse_name, r.warehouse_id)} runs ${fmtInt(r.copies_per_day)} COPY loads a day of ${Number(numOrZero(r.median_mb)).toFixed(1)} MB each${num(r.auto_suspend_s) === 0 ? ", with auto-suspend off" : ""}.`;
              if (!fits.length) return <Note>No frequent, small COPY load runs on a warehouse.</Note>;
              if (fits.length === 1) {
                const n = counts(c, "warehouses");
                return (
                  <div>
                    <div className="cx-statnum"><b>{money(val(fits[0]))}</b><span className="cx-muted">{` possible saving, estimated · ${fmtInt(n.flagged)}${ofPop(n)}`}</span></div>
                    <CxStat>{`${line(fits[0])} Snowpipe could load them for less.`}</CxStat>
                  </div>
                );
              }
              const items: CxBarRow[] = fits.map((r) => ({
                key: `${r.account_id}|${r.warehouse_id}|${r.user_name}`, name: String(r.user_name || "(no user in this export)"), value: val(r), status: rowStatus(r),
                strong: `est. ${money(val(r))}`, rest: `${fmtInt(r.copies_per_day)} a day · ${Number(numOrZero(r.median_mb)).toFixed(1)} MB each · on ${nameId(r.warehouse_name, r.warehouse_id)}`,
                onClick: () => DrawerBus.open({ id: "sf_load_bulk_copy_vs_snowpipe", col: "warehouse_id", val: String(r.warehouse_id), label: nameId(r.warehouse_name, r.warehouse_id) }),
              })).sort((x, y) => y.value - x.value);
              return <CxBarRows rows={items} n={8} ariaLabel="Frequent small COPY loads by warehouse and user" />;
            }}
          </XCard>
        </div>
      </Grid>
      <div id="lc-fresh">
      <PlCard c={{ ...ext, loading: ext.loading || ice.loading, note: ext.note && ice.note ? ext.note : null }} open={open("sf_obj_external_tables")}
        title="External and Iceberg tables · freshness" subtitle="Snapshot at export · days since the last refresh or change · reads in the window · select a row for its panel">
        {() => {
          const asOf = p.meta && p.meta.as_of_date ? Date.parse(String(p.meta.as_of_date).slice(0, 10)) : NaN;
          const daysSince = (v: any) => { const t = v ? Date.parse(String(v).slice(0, 10)) : NaN; return Number.isFinite(t) && Number.isFinite(asOf) ? Math.max(0, Math.round((asOf - t) / 86400000)) : null; };
          const list = [
            ...ext.rows.map((r) => ({ r, id: "sf_obj_external_tables", kind: "External", days: daysSince(r.last_refreshed_on) })),
            ...ice.rows.map((r) => ({ r, id: "sf_obj_iceberg_tables", kind: "Iceberg", days: num(r.days_since_change) })),
          ].sort((a, b) => (isFlagged(b.r) ? 1 : 0) - (isFlagged(a.r) ? 1 : 0) || (b.days ?? -1) - (a.days ?? -1));
          if (!list.length) return <Note>No external or Iceberg tables in this export.</Note>;
          const reason = (v: any) => { const t = String(v || "flagged").split(";").map((x) => x.trim()).filter(Boolean).join("; "); return t.charAt(0).toUpperCase() + t.slice(1); };
          return (
            <CxTableE ariaLabel="External and Iceberg tables, freshness" n={10}
              foot={ext.note || ice.note ? (ext.note ? `External tables: ${ext.note.replace(/^– /, "")}` : `Iceberg tables: ${String(ice.note).replace(/^– /, "")}`) : undefined}
              cols={[{ label: "Table" }, { label: "Kind" }, { label: "Days since", num: true }, { label: "Reads", num: true }, { label: "Why" }]}
              rows={list.map((o) => ({
                key: `${o.kind}|${o.r.account_id}|${o.r.table_fqn}`, status: rowStatus(o.r),
                onClick: openRow(o.id, "table_fqn", o.r.table_fqn, nameId(o.r.table_fqn, o.r.table_id)),
                cells: [<CxObjName full={String(o.r.table_fqn || o.r.table_name || "(no name in this export)")} id={o.r.table_id} />, o.kind, o.days != null ? `${fmtInt(o.days)} d` : "–", fmtInt(o.r.read_queries),
                  isFlagged(o.r) ? <span className="cx-why">{reason(o.r.reasons)}</span> : "OK"],
              }))} />
          );
        }}
      </PlCard>
      </div>
    </div>
  );
};
PlLoadingCopy.ownsTiles = true;
(PlLoadingCopy as any).ownsLede = true;

// ═══════════════════════ Serverless features ═══════════════════════

const featureWord = (v: any) => {
  const s = String(v || "(no feature)").replace(/_/g, " ").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const openRow = (id: string, col: string, val: any, label: string) => () =>
  DrawerBus.open({ id, col: val != null ? col : null, val: val != null ? String(val) : null, label });
const scrollTo = (anchor: string) => () => scrollToAnchor(anchor);
const chip = (text: string, status: string) => <span className={`dt-chip${status === "CRITICAL" ? " tone-crit" : status === "WARN" ? " tone-warn" : ""}`}>{text}</span>;

/** A check homed on another Serverless sub-tab, read for one tile: its rows, or null and why. */
function useOtherCheck(p: ApPageProps, id: string) {
  const st = useFindingData(id, p.filters.window, p.filters.accountIds as any, 5000) as FetchState;
  const rows = st.phase === "ready" && st.outcome === "ok_rows" && st.data ? withoutTotalRows(st.data.rows).filter((r) => r.status !== "NOT_ASSESSED") : null;
  return { rows, loading: st.phase === "loading", why: st.phase === "ready" && st.outcome !== "ok_rows" ? notAssessedText(st.data) : st.phase === "error" ? (st.error || "could not load") : null };
}

export function PlServerlessFeature(p: ApPageProps) {
  const d = usePlData(p, ["sf_cost_serverless_features", "sf_cost_openflow_spend"]);
  const open = opener(p);
  const c0 = d.sf_cost_serverless_features, of = d.sf_cost_openflow_spend;
  const clus = useOtherCheck(p, "sf_storage_clustering_value");
  const spendAgg = useFindingAgg("cost_dollarized_by_service_day", p.filters.window, p.filters.accountIds as any, ["usage_date"], "sum", COST_MONEY_COL) as FetchState;
  const acctSpend = spendAgg.phase === "ready" && spendAgg.outcome === "ok_rows" && spendAgg.data ? aggTotal(spendAgg.data) : null;
  const nowCol = c0.priced ? "est_current_usd_list" : "current_credits";
  const prevCol = c0.priced ? "est_previous_usd_list" : "previous_credits";
  const val = (r: Row, col: string) => (c0.priced ? usd(c0, r, col) : numOrZero(r[col]));
  const fmtV = c0.priced ? usd0 : (v: number) => `${fmtInt(v)} credits`;
  const feats = (() => {
    const m = new Map<string, { now: number; prev: number }>();
    c0.rows.forEach((r) => {
      const k = featureWord(r.feature);
      const cur = m.get(k) || { now: 0, prev: 0 };
      cur.now += val(r, nowCol); cur.prev += val(r, prevCol);
      m.set(k, cur);
    });
    return [...m.entries()].sort((a, b) => b[1].now - a[1].now);
  })();
  const now = feats.reduce((s, [, v]) => s + v.now, 0), prev = feats.reduce((s, [, v]) => s + v.prev, 0);
  const ch = prev > 0 ? ((now - prev) / prev) * 100 : null;
  const objects = c0.rows.filter((r) => val(r, nowCol) > 0);
  const risen = c0.rows.filter((r) => val(r, nowCol) - val(r, prevCol) > 0.5);
  const ac = feats.find(([k]) => k === "Auto clustering");
  const cn = counts(c0, "serverless objects");
  // Openflow: the runtime rows say how many hours each billed; the service rows carry the $.
  const runtimes = of.rows.filter((r) => r.row_kind === "runtime");
  const ofFlag = runtimes.filter(isFlagged);
  const ofUsd = usdSum(of, of.rows.filter((r) => r.row_kind === "service"), "est_current_usd_list");
  const clusFlag = clus.rows ? clus.rows.filter(isFlagged).length : null;

  const lede = c0.loading ? "…" : now > 0
    ? `${fmtInt(feats.length)} per-object serverless features cost ${fmtV(now)} in the last ${fmtInt(coveredDays(p.filters.window))} days${ch != null ? `, ${ch >= 0 ? "up" : "down"} ${fmtShare(Math.abs(ch))}` : ""}.${feats[0] ? ` ${feats[0][0]} is the largest, at ${fmtV(feats[0][1].now)}.` : ""}`
    : null;
  React.useEffect(() => { if (p.setLede) p.setLede(lede); }, [lede]); // eslint-disable-line react-hooks/exhaustive-deps

  const objRows = [...objects].sort((a, b) => val(b, nowCol) - val(a, nowCol));
  const objMax = objRows.length ? val(objRows[0], nowCol) : 1;
  const live = feats.filter(([, v]) => v.now > 0);
  // Six features by name, the rest as one grey row; bars scale to the largest.
  const featRows = live.slice(0, 6).map(([k, v]) => ({ k, ...v, other: false }));
  if (live.length > 6) {
    const rest = live.slice(6);
    featRows.push({ k: `Other (${fmtInt(rest.length)})`, now: rest.reduce((s, [, v]) => s + v.now, 0), prev: rest.reduce((s, [, v]) => s + v.prev, 0), other: true });
  }
  const pcOf = (n: number, pv: number) => (pv > 0 ? ((n - pv) / pv) * 100 : null);
  const fastest = [...live].filter(([, v]) => v.prev > 0).sort((a, b) => numOrZero(pcOf(b[1].now, b[1].prev)) - numOrZero(pcOf(a[1].now, a[1].prev)))[0];
  const movers = c0.rows.map((r) => ({ r, d: val(r, nowCol) - val(r, prevCol) })).filter((m) => Math.abs(m.d) >= 0.5)
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 8);
  const moveMax = Math.max(1, ...movers.map((m) => Math.abs(m.d)));
  const signedV = (v: number) => `${v >= 0 ? "+" : "−"}${fmtV(Math.abs(v))}`;
  return (
    <div className="sx-page ac-page">
      <Tiles4>
        <PlTile c={c0} open={scrollTo("sv-feature")} label="Per-object serverless spend" make={() => now > 0 ? {
          headline: fmtV(now), status: "neutral",
          base: `${[`Last ${fmtInt(coveredDays(p.filters.window))} days`, acctSpend && c0.priced ? `${fmtShare(pctOf(now, acctSpend))} of ${usd0(acctSpend)} total spend` : null, `${fmtInt(objects.length)} objects across ${fmtInt(feats.length)} features`].filter(Boolean).join(" · ")}.`,
          cause: "Features billed per object. Snowpipe Streaming, alerts, data quality and containers are not in it.", openLabel: "By feature ↓",
        } : null} />
        <PlTile c={c0} open={scrollTo("sv-movers")} label="Change" make={(c) => ch == null ? null : {
          headline: signedPct(ch), status: tileStatus(c.rows.filter(isFlagged)),
          base: `Vs previous ${fmtInt(coveredDays(p.filters.window))} days: ${now - prev >= 0 ? "+" : "−"}${fmtV(Math.abs(now - prev))} · ${fmtInt(risen.length)} of ${fmtInt(cn.population ?? objects.length)} objects rose.`,
          cause: "A change in spend, not waste.", openLabel: "Biggest movers ↓",
        }} />
        <PlTile c={c0} open={() => p.goTo({ tab: p.area, subtab: "clustering" })} label="Auto clustering" make={() => ac && now > 0 ? {
          headline: fmtV(ac[1].now), status: clus.rows ? tileStatus(clus.rows.filter(isFlagged)) : "neutral",
          base: `${fmtShare(pctOf(ac[1].now, now))} of serverless spend${clus.rows ? ` · ${fmtInt(clusFlag)} of ${fmtInt(clus.rows.length)} clustered tables flagged` : ""}.`,
          openLabel: "Clustering →",
        } : null} />
        <PlTile c={of} open={open("sf_cost_openflow_spend")} label="Openflow runtimes billing every hour" make={(c) => runtimes.length ? {
          headline: `${fmtInt(ofFlag.length)} of ${fmtInt(runtimes.length)}`, unit: "runtimes", status: tileStatus(c.rows.filter(isFlagged)),
          base: `${c.priced ? usd0(ofUsd) : "–"} Openflow spend in total, as context.`,
          cause: ofFlag[0] ? `${nameId(ofFlag[0].runtime_name, ofFlag[0].runtime_key)}: ${ofFlag[0].reasons || "bills every hour"}.` : "A runtime bills while it is up, flows or not.",
        } : null} />
      </Tiles4>
      <div className="cx-row">
        <div id="sv-feature">
          <PlCard c={c0} open={open("sf_cost_serverless_features")} title="Spend by feature" subtitle={`${fmtV(now)} across ${fmtInt(live.length)} features · change vs previous ${fmtInt(coveredDays(p.filters.window))} days`}>
            {() => !featRows.length ? null : (
              <CxTable aria="Serverless spend by feature" phone={{ cols: [0, 2, 3, 4], widths: "minmax(0, 1fr) 64px 44px 52px" }} minWidth={420}
                cols={[{ label: "Feature", width: "minmax(130px, 1.2fr)" }, { label: "", width: "minmax(60px, 1fr)" }, { label: "Spend", width: "72px", num: true }, { label: "Share", width: "52px", num: true }, { label: "Vs prev.", width: "64px", num: true }]}
                rows={featRows.map((f) => {
                  const pc = pcOf(f.now, f.prev);
                  return {
                    key: f.k,
                    cells: [f.k, <CellBar key="b" value={f.now} max={featRows[0].now} color={f.other ? "var(--c-other)" : undefined} />, <b key="s">{fmtV(f.now)}</b>,
                      <span key="h" className="cx-muted">{fmtShare(pctOf(f.now, now))}</span>,
                      <span key="c" className={pc != null && pc > 0 ? "cx-up" : "cx-muted"}>{f.other ? "–" : pc == null ? "new" : signedPct(pc)}</span>],
                  };
                })}
                foot={fastest && pcOf(fastest[1].now, fastest[1].prev) != null && numOrZero(pcOf(fastest[1].now, fastest[1].prev)) > 0
                  ? <span className="cx-muted">{`${fastest[0]} grew fastest, ${signedPct(pcOf(fastest[1].now, fastest[1].prev))}.${live.length > 6 ? ` Other is ${fmtInt(live.length - 6)} smaller feature${live.length - 6 === 1 ? "" : "s"}.` : ""}`}</span> : undefined} />
            )}
          </PlCard>
        </div>
        <div id="sv-movers">
          <PlCard c={c0} open={open("sf_cost_serverless_features")} title="Biggest movers" subtitle={`Top ${fmtInt(movers.length)} objects by change vs previous ${fmtInt(coveredDays(p.filters.window))} days${movers.length && movers.every((m) => m.d > 0) ? " · all rose" : ""}`}>
            {() => !movers.length ? null : (
              <CxTable aria="Serverless spend change by object" phone={{ cols: [0, 2], widths: "minmax(0, 1fr) 64px" }} minWidth={400}
                cols={[{ label: "Object", width: "minmax(200px, 2.2fr)" }, { label: "", width: "minmax(50px, 1fr)" }, { label: "Change", width: "72px", num: true }]}
                rows={movers.map(({ r, d }) => ({
                  key: `${r.account_id}|${r.feature}|${r.object_id ?? r.object_name}`,
                  onOpen: openRow("sf_cost_serverless_features", "object_id", r.object_id, nameId(r.object_name, r.object_id)),
                  cells: [<span key="n"><FqnText text={nameId(r.object_name, r.object_id)} /><span className="cx-sub">{featureWord(r.feature)}</span></span>,
                    <CellBar key="b" value={Math.abs(d)} max={moveMax} color={d >= 0 ? "var(--c2)" : "var(--c3)"} />,
                    <b key="v" className={d >= 0 ? "cx-up" : undefined}>{signedV(d)}</b>],
                }))} />
            )}
          </PlCard>
        </div>
      </div>
      <PlCard c={c0} open={open("sf_cost_serverless_features")} title="Serverless objects, by spend" subtitle={`${fmtInt(objects.length)} objects · bars on one scale · open a row for its days and the fix`}>
        {() => (
          <ShowRows n={10} total={objRows.length} noun="more">{(k) => (
            <CxTable aria="Serverless objects by spend" phone={{ cols: [1, 3], widths: "minmax(0, 1fr) 64px" }} minWidth={820}
              cols={[{ label: "Flag", width: "92px" }, { label: "Object", width: "minmax(240px, 2fr)" }, { label: "Feature", width: "minmax(130px, 1fr)" }, { label: "Spend", width: "76px", num: true }, { label: "Vs prev.", width: "68px", num: true }, { label: "Share of top object", width: "minmax(110px, 1fr)" }]}
              rows={objRows.slice(0, k).map((r) => {
                const delta = val(r, nowCol) - val(r, prevCol);
                return {
                  key: `${r.account_id}|${r.feature}|${r.object_id ?? r.object_name}`,
                  onOpen: openRow("sf_cost_serverless_features", "object_id", r.object_id, nameId(r.object_name, r.object_id)),
                  cells: [<SevWord key="s" band={rowStatus(r)} />, <FqnText key="n" text={nameId(r.object_name, r.object_id)} />, featureWord(r.feature),
                    <b key="v">{fmtV(val(r, nowCol))}</b>, <span key="d" className={delta > 0.5 ? "cx-up" : "cx-muted"}>{signedV(delta)}</span>,
                    <CellBar key="b" value={val(r, nowCol)} max={objMax} />],
                };
              })} />
          )}</ShowRows>
        )}
      </PlCard>
    </div>
  );
};
PlServerlessFeature.ownsTiles = true;
(PlServerlessFeature as any).ownsLede = true;

const truthy = (v: any) => v === true || String(v).toLowerCase() === "true";
const falsy = (v: any) => v === false || String(v).toLowerCase() === "false";

export function PlServerlessClustering(p: ApPageProps) {
  const d = usePlData(p, ["sf_storage_clustering_key_mismatch", "sf_storage_clustering_value"]);
  const open = opener(p);
  const km = d.sf_storage_clustering_key_mismatch, cv = d.sf_storage_clustering_value;
  const cvTotal = usdSum(cv, cv.rows, "est_clustering_usd_list");
  const cvFlag = cv.rows.filter(isFlagged);
  const neverRead = cv.rows.filter((r) => numOrZero(r.read_queries) === 0 && numOrZero(r.clustering_credits) > 0);
  const worst = [...cvFlag].sort((a, b) => numOrZero(b.usd_per_read) - numOrZero(a.usd_per_read))[0];
  const kmTotal = usdSum(km, km.rows, "est_clustering_usd_list");
  const kmOff = km.rows.filter((r) => falsy(r.key_matches));
  const kmOffUsd = usdSum(km, kmOff, "est_clustering_usd_list");
  const keyOf = new Map(cv.rows.map((r) => [`${r.account_id}|${r.table_id}`, r.clustering_key]));
  const win = `${fmtInt(coveredDays(p.filters.window))} d`;

  const lede = cv.loading ? "…" : cv.priced && cvTotal > 0
    ? `${fmtShare(pctOf(usdSum(cv, cvFlag, "est_clustering_usd_list"), cvTotal))} of the ${usd0(cvTotal)} of automatic clustering lands on tables that are rarely read or clustered on the wrong key.${neverRead.length ? ` ${fmtInt(neverRead.length)} table${neverRead.length === 1 ? " was" : "s were"} re-sorted for nobody.` : ""}`
    : null;
  React.useEffect(() => { if (p.setLede) p.setLede(lede); }, [lede]); // eslint-disable-line react-hooks/exhaustive-deps

  const cvMax = Math.max(1, ...cv.rows.map((r) => usd(cv, r, "est_clustering_usd_list")));
  const cvOk = cv.rows.filter((r) => rowStatus(r) === "OK");
  const kmOffN = km.rows.filter((r) => falsy(r.key_matches)).length;
  return (
    <div className="sx-page ac-page">
      <Tiles>
        <PlTile c={cv} open={scrollTo("sc-reads")} label="Clustering $ on flagged tables" make={(c) => {
          if (!c.priced) return { headline: null, missingReason: "No $/credit price in this export." };
          if (cvTotal <= 0) return null;
          const n = counts(c, "clustered tables");
          return {
            headline: fmtShare(pctOf(usdSum(c, cvFlag, "est_clustering_usd_list"), cvTotal)), unit: "of clustering $",
            base: `${usd0(usdSum(c, cvFlag, "est_clustering_usd_list"))} of ${usd0(cvTotal)} is on ${fmtInt(n.flagged)}${ofPop(n)} flagged · ${win}.`,
            cause: worst && num(worst.usd_per_read) !== null ? `Worst: ${nameId(worst.table_fqn, worst.table_id)}, ${usdRate(usd(c, worst, "usd_per_read"))} of re-sorting for each read.` : undefined,
            status: tileStatus(cvFlag), openLabel: "Cost vs reads ↓",
          };
        }} />
        <PlTile c={km} open={scrollTo("sc-key")} label="Clustering on a mismatched key" make={(c) => {
          if (!c.priced) return { headline: null, missingReason: "No $/credit price in this export." };
          if (kmTotal <= 0) return null;
          return {
            headline: fmtShare(pctOf(kmOffUsd, kmTotal)), unit: "of clustering $",
            base: `${usd0(kmOffUsd)} of ${usd0(kmTotal)} · ${fmtInt(kmOff.length)} of ${fmtInt(c.rows.length)} tables.`,
            cause: "The key is not the column most queries filter on, so the sort prunes nothing.", status: kmOff.length ? tileStatus(c.rows.filter(isFlagged)) : "ok", openLabel: "Key vs filter ↓",
          };
        }} />
        <PlTile c={cv} open={neverRead[0] ? openRow("sf_storage_clustering_value", "table_id", neverRead[0].table_id, nameId(neverRead[0].table_fqn, neverRead[0].table_id)) : open("sf_storage_clustering_value")} label="Reclustered, never read" make={(c) => c.rows.length ? {
          headline: fmtInt(neverRead.length), unit: `of ${fmtInt(c.rows.length)} tables`, status: neverRead.length ? tileStatus(neverRead) : "ok",
          base: neverRead.length ? `${[c.priced ? `${usd0(usdSum(c, neverRead, "est_clustering_usd_list"))} spend` : null, `0 reads in ${win}`].filter(Boolean).join(", ")}: ${nameId(neverRead[0].table_fqn, neverRead[0].table_id)}.` : "Every clustered table was read.",
          cause: neverRead.length ? "Suspend reclustering today: nothing benefits." : undefined, openLabel: neverRead.length ? "The fix →" : "Open check →",
        } : null} />
      </Tiles>
      <div id="sc-reads">
        <PlCard c={cv} open={open("sf_storage_clustering_value")} title="Clustering $ vs the reads that benefit"
          subtitle={`${fmtInt(cv.rows.length)} clustered tables, ${fmtInt(cvFlag.length)} flagged · what each pays to stay sorted, and what it gets back · open a table for its days`}>
          {(c) => (
            <CxTable aria="Clustering cost vs reads, by table" phone={{ cols: [1, 3, 6], widths: "minmax(0, 1fr) 56px 64px" }} minWidth={860}
              cols={[{ label: "Status", width: "92px" }, { label: "Table", width: "minmax(240px, 2fr)" }, { label: "Rewritten", width: "84px", num: true }, { label: `$ · ${win}`, width: "72px", num: true },
                { label: "", width: "minmax(80px, 1.2fr)" }, { label: "Reads", width: "60px", num: true }, { label: "$ per read", width: "80px", num: true }]}
              rows={[...c.rows].sort((a, b) => usd(c, b, "est_clustering_usd_list") - usd(c, a, "est_clustering_usd_list")).map((r) => {
                const v = usd(c, r, "est_clustering_usd_list");
                const reads = numOrZero(r.read_queries);
                const per = num(r.usd_per_read);
                return {
                  key: `${r.account_id}|${r.table_id}`,
                  onOpen: openRow("sf_storage_clustering_value", "table_id", r.table_id, nameId(r.table_fqn, r.table_id)),
                  cells: [<SevWord key="s" band={rowStatus(r)} />, <FqnText key="n" text={nameId(r.table_fqn, r.table_id)} />,
                    r.bytes_reclustered != null ? fmtBytes(r.bytes_reclustered) : "–",
                    <b key="v">{c.priced ? usd0(v) : `${fmtInt(r.clustering_credits)} cr`}</b>, <CellBar key="b" value={v} max={cvMax} />, fmtInt(reads),
                    reads === 0 ? <span key="p" className="cx-crit">No reads</span> : per !== null && c.priced ? usdRate(per * (1 - c.disc)) : "–"],
                };
              })}
              foot={c.priced && cvTotal > 0 ? <span className="cx-muted">{`Total ${usd0(cvTotal)} across ${fmtInt(c.rows.length)} tables.${cvOk.length ? ` ${cvOk.length === 1 ? "Only " : ""}${cvOk.map((r) => nameId(r.table_fqn, r.table_id)).slice(0, 3).join(", ")}${cvOk.length > 3 ? ` and ${fmtInt(cvOk.length - 3)} more` : ""} ${cvOk.length === 1 ? "earns its" : "earn their"} clustering.` : ""}`}</span> : undefined} />
          )}
        </PlCard>
      </div>
      <div id="sc-key">
        <PlCard c={km} open={open("sf_storage_clustering_key_mismatch")} title="Clustering key vs the column queries filter on"
          subtitle={`Top filter column from the WHERE and JOIN clauses of each table's queries · ${fmtInt(kmOffN)} of ${fmtInt(km.rows.length)} tables mismatched`}>
          {(c) => (
            <CxTable aria="Clustering key vs top filter column" phone={{ cols: [0, 3], widths: "minmax(0, 1fr) 84px" }} minWidth={760}
              cols={[{ label: "Table", width: "minmax(240px, 2fr)" }, { label: "Clustering key", width: "minmax(130px, 1fr)" }, { label: "Top filter", width: "minmax(120px, 1fr)" }, { label: "Key vs filter", width: "110px" }, { label: `$ · ${win}`, width: "76px", num: true }]}
              rows={[...c.rows].sort((a, b) => usd(c, b, "est_clustering_usd_list") - usd(c, a, "est_clustering_usd_list")).map((r) => {
                const key = keyOf.get(`${r.account_id}|${r.table_id}`);
                const verdict = truthy(r.key_matches) ? "match" : falsy(r.key_matches) ? "mismatch" : null;
                return {
                  key: `${r.account_id}|${r.table_id}`,
                  onOpen: openRow("sf_storage_clustering_key_mismatch", "table_id", r.table_id, nameId(r.table_fqn, r.table_id)),
                  cells: [<FqnText key="n" text={nameId(r.table_fqn, r.table_id)} />,
                    key ? <span key="k" className="cx-token cx-code">{String(key).replace(/^\(|\)$/g, "")}</span> : <span key="k" className="cx-muted">–</span>,
                    r.top_filter_column ? <span key="f" className="cx-token cx-code">{String(r.top_filter_column)}</span> : <span key="f" className="cx-muted">no filter data</span>,
                    verdict === "match" ? <span key="v" className="cx-sev cx-sev-ok"><span className="cx-sev-dot" aria-hidden="true" />Match</span>
                      : verdict === "mismatch" ? <span key="v" className="cx-sev cx-sev-warn"><span className="cx-sev-dot" aria-hidden="true" />Mismatch</span>
                      : <span key="v" className="cx-muted">–</span>,
                    <b key="u">{c.priced ? usd0(usd(c, r, "est_clustering_usd_list")) : `${fmtInt(r.clustering_credits)} cr`}</b>],
                };
              })} />
          )}
        </PlCard>
      </div>
    </div>
  );
};
PlServerlessClustering.ownsTiles = true;
(PlServerlessClustering as any).ownsLede = true;

export function PlServerlessMvso(p: ApPageProps) {
  const d = usePlData(p, ["sf_storage_mv_value", "sf_storage_search_optimization_value"]);
  const open = opener(p);
  const mv = d.sf_storage_mv_value, so = d.sf_storage_search_optimization_value;
  const win = `${fmtInt(coveredDays(p.filters.window))} d`;
  const mvFlag = mv.rows.filter(isFlagged), soFlag = so.rows.filter(isFlagged);
  const mvAll = usdSum(mv, mv.rows, "est_refresh_usd_list"), soAll = usdSum(so, so.rows, "est_search_optimization_usd_list");
  const pays = so.rows.filter((r) => !isFlagged(r) && numOrZero(r.scans_helped) > 0).sort((a, b) => numOrZero(b.scans_helped) - numOrZero(a.scans_helped));
  const perRead = (c: PlCheck, r: Row, col: string) => { const reads = numOrZero(r.read_queries); return reads > 0 ? usd(c, r, col) / reads : null; };
  const worstMv = [...mvFlag].sort((a, b) => numOrZero(perRead(mv, b, "est_refresh_usd_list")) - numOrZero(perRead(mv, a, "est_refresh_usd_list")))[0];

  const lede = mv.loading || so.loading ? "…" : mv.rows.length || so.rows.length
    ? [mv.rows.length ? `${fmtInt(mvFlag.length)} of ${fmtInt(mv.rows.length)} materialized views are refreshed more than they are read` : null,
      so.rows.length ? `${fmtInt(soFlag.length)} of ${fmtInt(so.rows.length)} search-optimized tables are barely used` : null].filter(Boolean).join(", and ") + "."
    : null;
  React.useEffect(() => { if (p.setLede) p.setLede(lede); }, [lede]); // eslint-disable-line react-hooks/exhaustive-deps

  const mvCol = mv.priced ? "est_refresh_usd_list" : "refresh_credits";
  const soCol = so.priced ? "est_search_optimization_usd_list" : "search_optimization_credits";
  const mvV = (r: Row) => (mv.priced ? usd(mv, r, mvCol) : numOrZero(r[mvCol]));
  const soV = (r: Row) => (so.priced ? usd(so, r, soCol) : numOrZero(r[soCol]));
  const mvSorted = mv.rows.filter((r) => numOrZero(r[mvCol]) > 0).sort((a, b) => mvV(b) - mvV(a));
  const soSorted = so.rows.filter((r) => numOrZero(r[soCol]) > 0).sort((a, b) => soV(b) - soV(a));
  const money = (c: PlCheck, v: number) => (c.priced ? usd0(v) : `${fmtInt(v)} cr`);
  const perReadText = (c: PlCheck, v: number, reads: number) => (reads > 0 && c.priced ? usdRate(v / reads) : "–");
  return (
    <div className="sx-page ac-page">
      <Tiles>
        <PlTile c={mv} open={scrollTo("sm-mv")} label="MVs refreshed more than read" make={(c) => c.rows.length ? {
          headline: fmtInt(mvFlag.length), unit: `of ${fmtInt(c.rows.length)} materialized views`, status: tileStatus(mvFlag),
          base: c.priced ? `${usd0(usdSum(c, mvFlag, "est_refresh_usd_list"))} of the ${usd0(mvAll)} spent on MV refresh · ${win}.` : `${fmtInt(mvFlag.length)} flagged.`,
          cause: worstMv ? `Worst: ${nameId(worstMv.mv_fqn || worstMv.mv_name, worstMv.mv_id)}, refreshed ${fmtInt(worstMv.refreshes)} times for ${fmtInt(worstMv.read_queries)} reads.` : undefined,
          openLabel: "MV refresh vs reads ↓",
        } : null} />
        <PlTile c={so} open={scrollTo("sm-so")} label="Search optimization, little use" make={(c) => c.rows.length ? {
          headline: fmtInt(soFlag.length), unit: `of ${fmtInt(c.rows.length)} tables`, status: tileStatus(soFlag),
          base: c.priced ? `${usd0(usdSum(c, soFlag, "est_search_optimization_usd_list"))} of the ${usd0(soAll)} spent on search optimization · ${win}.` : `${fmtInt(soFlag.length)} flagged.`,
          cause: soFlag[0] ? `${nameId(soFlag[0].table_fqn, soFlag[0].table_id)}: ${fmtInt(soFlag[0].scans_helped)} scans helped in ${fmtInt(soFlag[0].read_queries)} reads.` : undefined,
          openLabel: "Search optimization vs reads ↓",
        } : null} />
        <PlTile c={so} open={pays[0] ? openRow("sf_storage_search_optimization_value", "table_id", pays[0].table_id, nameId(pays[0].table_fqn, pays[0].table_id)) : open("sf_storage_search_optimization_value")} label="Search optimization that pays" make={(c) => c.rows.length ? {
          headline: fmtInt(pays.length), unit: `of ${fmtInt(c.rows.length)} tables`, status: "neutral",
          base: pays[0] ? `${nameId(pays[0].table_fqn, pays[0].table_id)}: ${fmtInt(pays[0].scans_helped)} scans helped.` : "No table had a scan helped.",
          cause: pays[0] && c.priced && perRead(c, pays[0], "est_search_optimization_usd_list") != null ? `${usd0(usd(c, pays[0], "est_search_optimization_usd_list"))} in ${win}, or ${usdRate(perRead(c, pays[0], "est_search_optimization_usd_list")!)} a read.` : undefined,
          openLabel: "Compare →",
        } : null} />
      </Tiles>
      <div id="sm-mv">
        <PlCard c={mv} open={open("sf_storage_mv_value")} title="MV refresh $ vs reads"
          subtitle={`${mvSorted.length > 10 ? `Top 10 of ${fmtInt(mvSorted.length)}` : `All ${fmtInt(mvSorted.length)}`} materialized views by refresh $ · ${fmtInt(mvFlag.length)} flagged · open a row for its days and the fix`}>
          {(c) => !mvSorted.length ? null : (
            <ShowRows n={10} total={mvSorted.length}>{(k) => (
              <CxTable aria="MV refresh cost vs reads" phone={{ cols: [1, 2, 5], widths: "minmax(0, 1fr) 52px 56px" }} minWidth={880}
                cols={[{ label: "Status", width: "92px" }, { label: "Materialized view", width: "minmax(240px, 2fr)" }, { label: `$ · ${win}`, width: "72px", num: true }, { label: "", width: "minmax(80px, 1fr)" },
                  { label: "Reads", width: "60px", num: true }, { label: "$ per read", width: "80px", num: true }, { label: "Why", width: "minmax(170px, 1.2fr)" }]}
                rows={mvSorted.slice(0, k).map((r) => {
                  const v = mvV(r), reads = numOrZero(r.read_queries);
                  const name = nameId(r.mv_fqn || r.mv_name, r.mv_id);
                  return {
                    key: `${r.account_id}|${r.mv_id ?? name}`,
                    onOpen: openRow("sf_storage_mv_value", "mv_id", r.mv_id, name),
                    cells: [<SevWord key="s" band={rowStatus(r)} />, <FqnText key="n" text={name} />, <b key="v">{money(c, v)}</b>, <CellBar key="b" value={v} max={mvV(mvSorted[0])} />,
                      fmtInt(reads), perReadText(c, v, reads),
                      <span key="w" className="cx-muted">{!isFlagged(r) ? "–" : reads === 0 ? "Never read" : `Refreshed ${fmtInt(r.refreshes)} times, read ${fmtInt(reads)}`}</span>],
                  };
                })} />
            )}</ShowRows>
          )}
        </PlCard>
      </div>
      <div id="sm-so">
        <PlCard c={so} open={open("sf_storage_search_optimization_value")} title="Search optimization $ vs reads"
          subtitle={`${soSorted.length > 10 ? `Top 10 of ${fmtInt(soSorted.length)}` : `All ${fmtInt(soSorted.length)}`} search-optimized tables by maintenance $ · ${fmtInt(soFlag.length)} flagged · scans helped = scans search optimization actually sped up`}>
          {(c) => !soSorted.length ? null : (
            <ShowRows n={10} total={soSorted.length}>{(k) => (
              <CxTable aria="Search optimization cost vs reads" phone={{ cols: [1, 2, 6], widths: "minmax(0, 1fr) 52px 84px" }} minWidth={880}
                cols={[{ label: "Status", width: "92px" }, { label: "Table", width: "minmax(240px, 2fr)" }, { label: `$ · ${win}`, width: "72px", num: true }, { label: "", width: "minmax(80px, 1fr)" },
                  { label: "Reads", width: "60px", num: true }, { label: "$ per read", width: "80px", num: true }, { label: "Scans helped", width: "minmax(130px, 1fr)" }]}
                rows={soSorted.slice(0, k).map((r) => {
                  const v = soV(r), reads = numOrZero(r.read_queries), helped = numOrZero(r.scans_helped);
                  const name = nameId(r.table_fqn, r.table_id);
                  return {
                    key: `${r.account_id}|${r.table_id ?? name}`,
                    onOpen: openRow("sf_storage_search_optimization_value", "table_id", r.table_id, name),
                    cells: [<SevWord key="s" band={rowStatus(r)} />, <FqnText key="n" text={name} />, <b key="v">{money(c, v)}</b>, <CellBar key="b" value={v} max={soV(soSorted[0])} />,
                      fmtInt(reads), perReadText(c, v, reads),
                      <span key="h" className={helped > 0 ? undefined : "cx-muted"}>{helped > 0 ? fmtInt(helped) : reads === 0 ? "None · never read" : "None"}</span>],
                  };
                })} />
            )}</ShowRows>
          )}
        </PlCard>
      </div>
    </div>
  );
};
PlServerlessMvso.ownsTiles = true;
(PlServerlessMvso as any).ownsLede = true;
