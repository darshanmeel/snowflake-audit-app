// web/src/components/finding_detail.tsx -- what a check's page and tables share: the shapes GET /api/finding
// returns, how a cell names its object, and one card per outcome without rows. A check that did not run never
// reads as "no problems".
import React from "react";
import { ACCOUNT_COLUMN, acctId } from "../api";
import { fmtCell, fmtInt, fmtMoney, isNumericValue } from "../format";
import { Ref } from "./names";
import { Badge } from "./primitives";
import { reasonFix } from "./labels";
import { NOT_BUILT_READING, isNotBuilt, notAssessedText } from "./scope";
import { planColumns } from "./columns";
import type { ApiColumn, PlannedColumn } from "./columns";
import type { Row } from "../types";

/** The column plan planColumns builds for a check's table. */
export type ColumnPlan = ReturnType<typeof planColumns>;
/** A check's header as GET /api/finding sends it: its guidance text, actions and related checks. */
export interface FindingHeader {
  title?: string | null;
  actions?: string[] | null;
  read_this?: string | null;
  healthy?: string | null;
  investigate_if?: string | null;
  caveats?: string | null;
  empty_if?: string[] | null;
  next?: { query_id: string; [key: string]: any }[] | null;
  stars?: any;
  confidence?: string | null;
  confidence_note?: string | null;
  not_assessed_reasons?: Record<string, string> | null;
  [key: string]: any;
}

/** One GET /api/finding response: rows, columns, outcome and the facts the detail reads by name. */
export interface FindingData {
  query_id: string;
  outcome: string;
  header: FindingHeader;
  columns?: ApiColumn[] | null;
  rows: Row[];
  rows_total: number;
  offset: number;
  [key: string]: any;
}

/** A check's materiality floor: {min, unit, label} plus how many rows sat under it. */
export interface Floor {
  min?: number | null;
  unit?: string | null;
  label?: string | null;
  rows_below?: number;
  [key: string]: any;
}

/** One distinct entity of a check, aggregated over every loaded row for it. */
export interface LibraryCorrection { id: string; status: string; problem?: string; effect?: string; fix?: string; [key: string]: any }


export function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

// Which Ref kind (names.tsx) an "id"-kind column renders as, detected by column NAME alone. A column
// this does not recognise keeps its raw fallback (fmtCell), never a blank.
export function refKindForColumn(name: string): string | null {
  if (name === ACCOUNT_COLUMN) return "account";
  if (name === "task_full_name" || name === "job_id") return "task";
  if (name === "warehouse_id" || /_warehouse_id$/.test(name)) return "warehouse";
  return null;
}
// A task or account column links by its name, whatever kind the server gave it: the task checks
// carry no resource_type and their task column is plain text.
export function cellRefKind(name: string, kind: string | null | undefined): string | null {
  if (kind === "id" || name === "task_full_name" || name === "job_id" || name === ACCOUNT_COLUMN) return refKindForColumn(name);
  return null;
}

// A mixed-resource row (cost_daily_by_resource): its key as "name (id)" from the type's own columns,
// so the leading column is never a bare "warehouse:1001".
export function resourceLabel(row: Row): React.ReactNode {
  if (row.is_other) return `Other ${row.resource_type}s${row.pooled_count != null ? ` (${row.pooled_count})` : ""}`;
  if (row.resource_type === "warehouse" && row.warehouse_id) return <Ref kind="warehouse" id={row.warehouse_id} accountId={acctId(row)} />;
  if (row.resource_type === "task" && row.task_full_name) return <Ref kind="task" id={row.task_full_name} accountId={acctId(row)} />;
  const name = row.pipe_name || row.warehouse_name || row.task_full_name;
  const id = row.pipe_id || row.warehouse_id || row.task_id;
  return name ? (id ? `${name} (${id})` : name) : row.resource_key;
}

export const STATUS_TO_BADGE_KIND: Record<string, string> = { CRITICAL: "critical", WARN: "warn", OK: "ok", NOT_ASSESSED: "not_assessed" };
export function statusBadgeKind(status: string): string { return STATUS_TO_BADGE_KIND[status] || "reference"; }
export function rankOfStatus(status: any): number | undefined {
  return ({ CRITICAL: 0, WARN: 1, NOT_ASSESSED: 2, OK: 3 } as Record<string, number | undefined>)[status];
}
// A metric value shown next to a name in the verdict line: fmtCell already appends a unit for a
// classified kind (money/credits/pct/hours/gb); a plain count is rounded like every other count and
// gets the column's own unit or label, so a verdict figure never reads as a bare digit.
export const UNIT_CARRYING_KINDS = new Set(["money", "currency", "credits", "pct", "hours", "gb", "gb_bytes"]);
export function metricValueText(metric: PlannedColumn | null | undefined, value: any, row?: Row) {
  if (!metric || !isNumericValue(value)) return null;
  if (UNIT_CARRYING_KINDS.has(metric.kind as string)) return fmtCell(value, metric.kind, row);
  const suffix = metric.unit || metric.label;
  const numText = fmtInt(Math.round(Number(value)));
  return suffix ? `${numText} ${suffix}` : numText;
}

// The corrections register's own entries for this query_id, if any: a small "N known issue(s)" /
// "corrected" badge that opens the full problem/effect/fix list on click. Renders nothing when the
// array is empty (the common case).
export function LibraryIssueBadge({ corrections }: { corrections?: LibraryCorrection[] | null }) {
  const [open, setOpen] = React.useState(false);
  if (!corrections || corrections.length === 0) return null;
  const allFixed = corrections.every((c) => c.status === "fixed");
  const label = allFixed ? "corrected" : `${corrections.length} known issue${corrections.length === 1 ? "" : "s"}`;
  const kind = allFixed ? "ok" : "warn";
  return (
    <div className={`guidance lib-corrections ${open ? "open" : ""}`}>
      <button type="button" className="lib-badge-trigger" onClick={() => setOpen(!open)}
        title={allFixed ? "This check's query was corrected after review; click for what changed and why." : "Known issues with this check's query; click for their effect on the numbers."}>
        <Badge kind={kind}>{label}</Badge>
      </button>
      {open && (
        <div className="d-grid" style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
          {corrections.map((c) => (
            <div className="d-field" key={c.id}>
              <div className="k">
                <Badge kind={c.status === "fixed" ? "ok" : "warn"}>
                  {c.status === "fixed" ? "Corrected" : "Not fixed yet"}
                </Badge>
              </div>
              <div className="v">
                <div><b>What's wrong: </b>{c.problem}</div>
                <div><b>Effect on this finding: </b>{c.effect}</div>
                <div><b>{c.status === "fixed" ? "Fix: " : "Fix or plan: "}</b>{c.fix}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// A source classified as name-lookup-only or partially exported never blocks a finding (it still
// computes), but the finding is not perfectly clean either: this renders a small note saying exactly
// what is degraded or partial and why, on top of whichever outcome card the finding reached.
export const NAME_COLUMN_LABEL: Record<string, string> = {
  account_name: "Account names",
  task_name: "Task names",
  warehouse_name: "Warehouse names",
};

export function DataQualityNote({ data }: { data: FindingData }) {
  const degraded: Row[] = data.degraded_sources || [];
  const partial: Row[] = data.partial_sources || [];
  if (degraded.length === 0 && partial.length === 0) return null;
  return (
    <div className="honest-card warn dq-note">
      <div className="h-title">Partial data</div>
      {degraded.map((s) => (
        <div className="h-note" key={`degraded-${s.source}`}>
          {NAME_COLUMN_LABEL[s.degrades] || "Names"} could not be looked up, so ids show instead
          -- <span className="mono">{s.source}</span>{s.reason ? ` (${s.reason})` : ""}
        </div>
      ))}
      {partial.map((s) => (
        <div className="h-note" key={`partial-${s.source}`}>
          <span className="mono">{s.source}</span> only exported part of its window
          {s.missing_days && s.missing_days.length > 0
            ? ` -- missing ${s.missing_days.join(", ")}`
            : ""}
          {s.reason ? ` (${s.reason})` : ""}
        </div>
      ))}
    </div>
  );
}

export function EmptyIfList({ tokens }: { tokens?: string[] | null }) {
  if (!tokens || !tokens.length) return null;
  return (
    <div>
      <div className="d-field"><div className="k">Why this could be empty</div></div>
      <ul>
        {tokens.map((t) => (
          <li key={t}>{String(t).replace(/_/g, " ")}</li>
        ))}
      </ul>
    </div>
  );
}

// A raw source name ("ACCOUNT_USAGE.QUERY_HISTORY") reads better as its last, plain-word segment
// than as a dotted identifier: used only for the one-line summary; the raw name still appears
// verbatim in Details, since that is what a reader would look up on docs.snowflake.com.
export function friendlySourceName(src: any): string {
  if (!src) return "unknown source";
  const last = String(src).split(".").pop();
  return last!.replace(/_/g, " ");
}

// `info.message` is the export's raw error text (can be a multi-line dump): the card shows one line
// naming why the check did not run, with the raw text and the per-source detail behind Details.
// A row that reads OK only because it sits under the check's materiality floor: grey "Under $50",
// never a green pass. `floor` is the finding's own {min, unit, label}.
export function floorWord(floor: Floor | null | undefined): string {
  if (!floor || floor.min == null) return "Under floor";
  return floor.unit === "USD" ? `Under ${fmtMoney(floor.min, 0)}` : `Under ${fmtInt(floor.min)}`;
}
export function isUnderFloor(row: Row | null | undefined): boolean {
  return !!(row && row.below_floor && (row.status === "OK" || !row.status));
}
export function NotAssessedCard({ data, row }: { data: FindingData; row: Row | null }) {
  const info: Row = data.status_info || {};
  const [open, setOpen] = React.useState(false);
  const blocking: Row[] = info.blocking_sources || [];
  const oneLine = isNotBuilt(data) ? NOT_BUILT_READING
    : (blocking.length > 0
      ? `Source not ok: ${blocking.map((s) => friendlySourceName(s.source)).join(", ")}.`
      : notAssessedText(data));
  const hasDetail = !!(info.message || info.error_class || blocking.length > 0);
  const na = row && row.not_assessed;
  return (
    <div className="honest-card not_assessed">
      <div className="h-title">Not assessed</div>
      <div className="h-note">{oneLine}</div>
      <div className="h-note">Unknown for now: not a clean result, and not $0.</div>
      {na && na.requires && <div className="h-note">{`Needs: ${na.requires}`}</div>}
      {na && na.code && reasonFix(na.code) && <div className="h-note">{reasonFix(na.code)}</div>}
      {na && na.grants && na.grants.length > 0 && (
        <div className="h-note">
          <div>{"To open it, run as an admin:"}</div>
          <ul>{na.grants.map((g: string, i: number) => <li key={i} className="mono">{g}</li>)}</ul>
        </div>
      )}
      {hasDetail && (
        <React.Fragment>
          <button type="button" className="g-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? "Hide why it did not run" : "Why it did not run"}
          </button>
          {open && (
            <div className="d-grid" style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
              {info.error_class && (
                <div className="d-field"><div className="k">Error</div><div className="v mono">{info.error_class}</div></div>
              )}
              {blocking.length > 0 && (
                <div className="d-field">
                  <div className="k">Sources not ok</div>
                  <div className="v">
                    <ul>
                      {blocking.map((s) => (
                        <li key={s.source}>
                          <span className="mono">{s.source}</span> -- {s.state}
                          {s.reason ? ` (${s.reason})` : ""}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
              {info.message && (
                <div className="d-field"><div className="k">Raw error</div><div className="v mono">{info.message}</div></div>
              )}
            </div>
          )}
        </React.Fragment>
      )}
    </div>
  );
}

// "A longer window may have rows" only makes sense on a windowed check; raw source names and states
// sit behind Details instead of an always-open list.
export function EmptyWindowCard({ data }: { data: FindingData }) {
  const cov: Row = data.window_coverage || {};
  const sources: Record<string, Row> = cov.sources || {};
  const [open, setOpen] = React.useState(false);
  return (
    <div className="honest-card empty_window">
      <div className="h-title">Nothing in window</div>
      {data.header.healthy && !data.header.healthy.toLowerCase().startsWith("n/a") && (
        <div className="h-note">{data.header.healthy}</div>
      )}
      <div className="h-note">
        Nothing matched in this window. This is not a verified zero -- see the source coverage
        below before reading it as "no problems".
      </div>
      {data.windowed && <div className="h-note">A longer window may have rows for this.</div>}
      <EmptyIfList tokens={data.header.empty_if} />
      {Object.keys(sources).length > 0 && (
        <React.Fragment>
          <button type="button" className="g-toggle" onClick={() => setOpen(!open)}>
            {open ? "hide source coverage" : "Source coverage"}
          </button>
          {open && (
            <ul>
              {Object.entries(sources).map(([src, info]) => (
                <li key={src}>
                  {friendlySourceName(src)} -- {info.state || "unknown"}
                  {info.partial ? " (partial -- snapshot shorter than this window)" : ""}
                  {" "}<span className="mono muted">{src}</span>
                </li>
              ))}
            </ul>
          )}
        </React.Fragment>
      )}
    </div>
  );
}

export function EmptyFiltersCard({ data }: { data: FindingData }) {
  return (
    <div className="honest-card empty_filters">
      <div className="h-title">Excluded by current filters</div>
      <div className="h-note">
        {fmtInt(data.rows_in_window)} row{data.rows_in_window === 1 ? "" : "s"} exist in this
        window, but the current Account, tag and owner filters exclude every one of them.
      </div>
    </div>
  );
}

export function ErrorCard({ data }: { data: FindingData }) {
  return (
    <div className="honest-card error">
      <div className="h-title">Could not read this table</div>
      <div className="h-note mono">{data.error}</div>
      <div className="h-note">
        The local database file can be briefly locked while an export loads. Reload to retry.
      </div>
    </div>
  );
}

export function TagScopeLine({ data }: { data: FindingData }) {
  const tag = data && data.tag;
  const scopeTag = data && data.scope && data.scope.tag;
  if (!tag || !scopeTag) return null;
  const text = scopeTag.applied
    ? `Tag filter applied by: ${scopeTag.chain_label}.`
    : `Tag filter not applied: ${scopeTag.reason}`;
  return <div className="scope-note">{text}</div>;
}

