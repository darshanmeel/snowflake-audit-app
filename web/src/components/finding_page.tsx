// web/src/components/finding_page.tsx -- one check as a page: what it found, one picture, what to do, every
// row (paged, sorted and searched on the server), how it is judged and whether to trust it. `open=<check>` in
// the address opens it; Back returns to the page underneath, as it was left.
import React from "react";
import { createPortal } from "react-dom";
import { Api, acctId, downloadFindingCsv } from "../api";
import { fmtCell, fmtInt, fmtMoneyOf, isNumericValue, plainText } from "../format";
import { coveredDays } from "../range_store";
import { BandSlot } from "./frame_band";
import { CheckPicture, dayColumnOf, daysOfWindow, nameOfCell } from "./check_picture";
import { planColumns } from "./columns";
import type { PlannedColumn } from "./columns";
import { DRAWER_BLOCKS } from "./drawer_blocks";
import type { DrawerBlockProps, DrawerTarget } from "./drawer";
import {
  EmptyFiltersCard, EmptyWindowCard, ErrorCard, LibraryIssueBadge, NotAssessedCard, TagScopeLine, DataQualityNote,
  cellRefKind, floorWord, isUnderFloor, resourceLabel,
} from "./finding_detail";
import type { ColumnPlan, FindingData } from "./finding_detail";
import { FixCopyButton, FixSqlSection, PageCopyLink, fillFixSql } from "./fixcopy_button";
import { MarkDone } from "./fixes";
import { HashState } from "./hash_state";
import { ActionList, Btn, Gap, Kind, LoadingRows, Pager, Scope, State, Status, Take, Trust, kindOfMoney } from "./kit";
import type { Action } from "./kit";
import { CHECK_TITLES, enumLabel, getCheckLabel } from "./labels";
import { Names, Ref, useNames } from "./names";
import { DayBars, Spark } from "./pics";
import type { DayValue } from "./pics";
import { bandOf, priceLabelOf } from "./primitives";
import { PROFILE_COLS, ProfileLink, fixesOf } from "./profile";
import { RunInSnowflakeButton } from "./run_in_snowflake";
import { homeForQuery } from "./tab_registry";
import { noDataText } from "./primitives";
import type { Filters, Finding, GoToFn, Meta, Row } from "../types";
import { csvAllowed } from "./csv";

export const FINDING_TABS: [string, string][] = [["main", "Overview"], ["rows", "All rows"], ["do", "What to do"], ["judged", "How it is judged"], ["trust", "Can I trust it"]];
const SIZES = [50, 200];
const BAND_RANK: Record<string, number> = { CRITICAL: 0, WARN: 1, RANKED: 2, OK: 3, INVENTORY: 4, EMPTY_WINDOW: 5, EMPTY_FILTERS: 6, NOT_ASSESSED: 7, ERROR: 8 };

/** The order of Previous and Next: worst status, then the larger amount, then the title. */
export function checkOrder(list: Finding[]): Finding[] {
  const usd = (f: Finding) => Math.abs(Number(f.money && f.money.usd) || 0);
  return [...list].sort((a, b) => (BAND_RANK[bandOf(a)] ?? 9) - (BAND_RANK[bandOf(b)] ?? 9) || usd(b) - usd(a)
    || getCheckLabel(a.query_id, a.title).title.localeCompare(getCheckLabel(b.query_id, b.title).title));
}

/** The headline by rule: not run, no rows, hidden by the filter, nothing flagged, or what is flagged. */
export function headlineParts(f: Finding | null, title: string, opts: { range: string; narrowed?: string | null; worst?: string | null }): { strong: string; rest: string } {
  if (!f) return { strong: title, rest: "" };
  const band = bandOf(f), a = f.affected;
  if (band === "NOT_ASSESSED" || band === "ERROR") return { strong: title, rest: band === "ERROR" ? ": could not be read" : ": did not run in this export" };
  if (band === "EMPTY_WINDOW") return { strong: title, rest: `: no rows in ${opts.range}` };
  if (band === "EMPTY_FILTERS") return { strong: title, rest: ": the filters hide every row" };
  if (opts.narrowed) return { strong: opts.narrowed, rest: `: ${title}` };
  if (band === "CRITICAL" || band === "WARN") {
    const n = a && a.flagged ? (a.listed_only || !a.total ? `${fmtInt(a.flagged)} ${a.noun}` : `${fmtInt(a.flagged)} of ${fmtInt(a.total)} ${a.noun}`) : null;
    return { strong: n || title, rest: n ? `: ${title}${opts.worst ? `; worst ${opts.worst}` : ""}` : "" };
  }
  if (band === "OK") return { strong: title, rest: a && a.total ? `: none of ${fmtInt(a.total)} ${a.noun} flagged` : ": nothing flagged" };
  return { strong: title, rest: f.row_count != null ? `: ${fmtInt(f.row_count)} rows, not judged` : "" };
}

/** Why a row reads its status: only what its own columns say; "not recorded" when they say nothing. */
export function whyStatus(r: Row, data: { header?: FindingData["header"] | null; floor?: any }, metric: string | null): string | null {
  const words = (v: unknown) => String(v).split(/[,;|]\s*/).filter(Boolean).map((x) => { const w = enumLabel(x); return w && w !== x ? w : x.replace(/_/g, " "); }).join(", ");
  if (r.not_assessed_reason) { const w = data.header && data.header.not_assessed_reasons; return (w && w[r.not_assessed_reason]) || words(r.not_assessed_reason); }
  if (isUnderFloor(r) && r.status_raw && r.status_raw !== r.status) return `${floorWord(data.floor)}: not flagged`;
  for (const c of ["reasons", "reason", "waste_reason", "finding"]) if (r[c]) return words(r[c]);
  if (r.status_raw && r.status_raw !== r.status) return `judged ${String(r.status_raw).toLowerCase()}, shown as ${r.status === "WARN" ? "warning" : String(r.status).toLowerCase()}: this check's status is capped`;
  if (r.status === "OK") return "inside its limits";
  return (r.status === "CRITICAL" || r.status === "WARN") && metric ? metric : null;
}

// The check that holds a thing's days, by the column that names it: for checks with one row per thing.
const DAILY: Record<string, { id: string; col: string; day: string; value: string; unit: string }> = {
  warehouse_id: { id: "sf_qry_daily_by_warehouse", col: "warehouse_id", day: "usage_date", value: "queries", unit: "queries" },
  task_full_name: { id: "sf_task_runs_daily", col: "task_full_name", day: "run_date", value: "runs", unit: "runs" },
  table_fqn: { id: "sf_use_table_daily", col: "table_fqn", day: "usage_date", value: "read_queries", unit: "queries that read it" },
  billing_origin_product: { id: "cost_dollarized_by_service_day", col: "billing_origin_product", day: "usage_date", value: "net_list_cost", unit: "$" },
};

function usePage(id: string, filters: Filters, opts: { size: number; page: number; sort: string | null; desc: boolean; q: string; statuses: string[] | null; match: string[] | null }) {
  const [state, setState] = React.useState<{ data: FindingData | null; error: string | null; busy: boolean }>({ data: null, error: null, busy: true });
  const key = JSON.stringify([id, filters.window, filters.accountIds, opts, Api.tagFilterKey(), Api.ownerFilterKey(), Api.dimFilterKey()]);
  React.useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, busy: true, error: null }));
    Api.finding(id, filters.window, filters.accountIds, opts.size, opts.page * opts.size, undefined, opts.statuses, opts.match, { sort: opts.sort || undefined, desc: opts.desc, q: opts.q || undefined })
      .then((d: FindingData) => { if (live) setState({ data: d, error: null, busy: false }); })
      .catch((e: Error) => { if (live) setState((s) => ({ ...s, error: e.message || String(e), busy: false })); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}

/** The days of each thing on this page: from the check itself when it has a day column, else from DAILY. */
function useRowDays(rows: Row[], plan: ColumnPlan | null, ownDay: boolean, filters: Filters, meta: Meta | null) {
  const ent = plan && plan.entity, src = !ownDay && ent ? DAILY[ent] : null;
  const ids = src ? [...new Set(rows.map((r) => r[ent!]).filter((v) => v != null && v !== "").map(String))] : [];
  const [by, setBy] = React.useState<{ key: string; days: Map<string, DayValue[]> } | null>(null);
  const key = JSON.stringify([src && src.id, ids, filters.window, filters.accountIds]);
  React.useEffect(() => {
    let live = true;
    if (!src || !ids.length) { setBy(null); return undefined; }
    Api.finding(src.id, filters.window, filters.accountIds, 5000, 0, undefined, null, ids.map((i) => `${src.col}:${i}`))
      .then((d: FindingData) => {
        if (!live) return;
        // A cut answer gives no bars: a day left out would read as a day without use.
        if (d.outcome !== "ok_rows" || d.rows_total > d.rows.length || d.truncated) { setBy(null); return; }
        const sums = new Map<string, Map<string, number>>();
        d.rows.forEach((r) => {
          const k = String(r[src.col]), day = String(r[src.day] || "").slice(0, 10), v = r[src.value];
          if (!day || !isNumericValue(v)) return;
          const m = sums.get(k) || new Map<string, number>();
          m.set(day, (m.get(day) || 0) + Number(v));
          sums.set(k, m);
        });
        setBy({ key, days: new Map([...sums].map(([k, m]) => [k, daysOfWindow(m, meta, filters.window)])) });
      })
      .catch(() => { if (live) setBy(null); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { src, days: by && by.key === key ? by.days : null };
}

function Cell({ c, row, data }: { c: PlannedColumn; row: Row; data: FindingData }) {
  const v = row[c.name], has = v !== null && v !== undefined && v !== "";
  const ref = cellRefKind(c.name, c.kind);
  if (c.name === "status" && has) return isUnderFloor(row) ? <Status band="INVENTORY" word={floorWord(data.floor)} /> : <Status band={String(v)} />;
  if (!has && c.kind !== "money") return <span className="k-mut">–</span>;
  if (ref && has) return <Ref kind={ref} id={v} accountId={acctId(row)} />;
  if (PROFILE_COLS[c.name] && has) return <ProfileLink col={c.name} value={v}>{fmtCell(v, c.kind, row)}</ProfileLink>;
  if (c.name === "billing_origin_product" && has) return <span title={String(v)}>{nameOfCell(c.name, c.kind, v)}</span>;
  if (c.name === "resource_key" && has) return <>{resourceLabel(row)}</>;
  return <>{fmtCell(v, c.kind, row)}</>;
}

// The row's own days, in the opened row, for a check that has one row per thing and day.
function OwnDays({ id, plan, row, day, filters, meta }: { id: string; plan: ColumnPlan; row: Row; day: string; filters: Filters; meta: Meta | null }) {
  const ent = plan.entity, m = plan.keyMetric;
  const [days, setDays] = React.useState<DayValue[] | null>(null);
  React.useEffect(() => {
    let live = true;
    setDays(null);
    if (!ent || !m || row[ent] == null) return undefined;
    Api.finding(id, filters.window, filters.accountIds, 5000, 0, undefined, null, [`${ent}:${row[ent]}`])
      .then((d: FindingData) => {
        if (!live || d.outcome !== "ok_rows" || d.rows_total > d.rows.length) return;
        const by = new Map<string, number>();
        d.rows.forEach((r) => { const v = r[m.name], d0 = String(r[day] || "").slice(0, 10); if (d0 && isNumericValue(v)) by.set(d0, (by.get(d0) || 0) + Number(v)); });
        setDays(daysOfWindow(by, meta, filters.window));
      }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, ent && row[ent], filters.window]);
  return days && days.length && m ? <DayBars days={days} height={70} label={m.label} unit={m.unit && m.unit !== "$" ? m.unit : ""} fmt={(v) => String(m.kind === "money" ? fmtMoneyOf(null, v, 0) : fmtInt(v))} /> : null;
}

function RowsTable({ id, finding, filters, meta, match, first }: { id: string; finding: Finding | null; filters: Filters; meta: Meta | null; match: string[] | null; first: FindingData }) {
  useNames();
  const [size, setSize] = React.useState(SIZES[0]);
  const [page, setPage] = React.useState(0);
  const [sort, setSort] = React.useState<{ col: string | null; desc: boolean }>({ col: null, desc: true });
  const [typed, setTyped] = React.useState("");
  const [q, setQ] = React.useState("");
  const [status, setStatus] = React.useState<string | null>(null);
  const [csv, setCsv] = React.useState<string | null>(null);
  React.useEffect(() => { const t = setTimeout(() => { setQ(typed.trim()); setPage(0); }, 250); return () => clearTimeout(t); }, [typed]);
  const { data, error, busy } = usePage(id, filters, { size, page, sort: sort.col, desc: sort.desc, q, statuses: status ? [status] : null, match });
  const cols = first.columns || [];
  // The columns are planned once, on the first page, so they stay put while paging.
  const plan = React.useMemo(() => planColumns(cols, first.rows, first.discount_pct, first.order_by, id, first.header && first.header.entity_columns),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [first, Names.isReady()]);
  const ok = !!data && data.outcome === "ok_rows";
  const rows = ok ? data!.rows : [];
  const total = ok ? data!.rows_total : 0;
  const day = dayColumnOf(cols);
  const { src, days } = useRowDays(rows, plan, !!day, filters, meta);
  const hasStatus = cols.some((c) => c.name === "status");
  const shown = plan.visible.filter((c) => c.name !== "status" && !["reasons", "reason", "waste_reason", "finding", "not_assessed_reason", "status_raw", "below_floor", "price_basis"].includes(c.name)).slice(0, 7);
  const lead = shown[0];
  const table: PlannedColumn[] = [lead, ...(hasStatus ? [plan.visible.find((c) => c.name === "status")!] : []), ...shown.slice(1)].filter(Boolean);
  const grid = ["14px", ...table.map((c, i) => (i === 0 ? "minmax(210px,2.4fr)" : c.name === "status" ? "112px" : c.numeric ? "minmax(72px,1fr)" : "minmax(90px,1.2fr)")), ...(src ? ["190px"] : []), ...(hasStatus ? ["minmax(130px,1.4fr)"] : [])].join(" ");
  const counts = (finding && finding.status_counts) || null;
  const metric = plan.keyMetric;
  const sortBy = (n: string) => { setPage(0); setSort((s) => (s.col === n ? { col: n, desc: !s.desc } : { col: n, desc: true })); };
  const download = () => { setCsv("…"); downloadFindingCsv(id, filters.window, filters.accountIds, status ? [status] : null, null, match, { sort: sort.col || undefined, desc: sort.desc, q: q || undefined }).then((r) => setCsv(r.truncated ? `cut at ${fmtInt(r.rows)} rows` : null)).catch((e: Error) => setCsv(e.message)); };
  const more = plan.hidden.filter((c) => c.reason !== "discount" && c.reason !== "window" && c.name !== "below_floor");
  return (
    <div>
      <div className="k-tools" style={{ paddingTop: 16 }}>
        <div>
          {counts && !match && (
            <span className="k-seg k-gap" role="group" aria-label="Status">
              <button type="button" aria-pressed={!status} onClick={() => { setStatus(null); setPage(0); }}>All</button>
              {(["CRITICAL", "WARN", "NOT_ASSESSED", "OK"] as const).filter((s) => counts[s]).map((s) => (
                <button key={s} type="button" aria-pressed={status === s} onClick={() => { setStatus(s); setPage(0); }}>{`${{ CRITICAL: "Critical", WARN: "Warning", NOT_ASSESSED: "Not judged", OK: "OK" }[s]} ${fmtInt(counts[s])}`}</button>
              ))}
            </span>
          )}
          <label className="k-sm k-mut">Find <input className="k-inp" type="search" value={typed} placeholder={plan.entityNoun ? plan.entityNoun.s : "any text"} onChange={(e) => setTyped(e.target.value)} /></label>
          {busy && <span className="k-xs k-mut" role="status">Loading…</span>}
        </div>
        <div>
          <span className="k-keys"><span><span className="k-kbd">J</span><span className="k-kbd">K</span> row</span><span><span className="k-kbd">Enter</span> open here</span></span>
          {csvAllowed() && <Btn onClick={download} disabled={!total}>{`CSV, ${fmtInt(total)} rows`}</Btn>}
          {csv && <span className="k-xs k-mut">{csv}</span>}
        </div>
      </div>
      {error && <State tone="error" title="These rows could not be read">{error}</State>}
      {first.truncated && <div className="k-note">{`The export kept the worst ${fmtInt(first.truncated_max_rows)} rows of this check; more exist in Snowflake. No total is taken from this list.`}</div>}
      {data && data.outcome === "ok_empty_filters" && <State title={q ? `No row matches “${q}”` : "No row has this status"} acts={<Btn onClick={() => { setTyped(""); setQ(""); setStatus(null); }}>Clear</Btn>}>The search or the status hides every row.</State>}
      {ok && (
        <div className="k-tb k-tbscroll" role="table" aria-label={`All rows of ${getCheckLabel(id).title}`} style={{ "--c": grid, "--rh": "30px", "--g": "12px" } as React.CSSProperties}>
          <div className="k-th" role="row">
            <span role="columnheader" aria-label="Open" />
            {table.map((c) => (
              <span role="columnheader" key={c.name} aria-sort={sort.col === c.name ? (sort.desc ? "descending" : "ascending") : undefined} className={c.numeric ? "k-r" : undefined}>
                <button type="button" className={c.numeric ? "k-r" : undefined} title={c.help || `column ${c.raw}`} onClick={() => sortBy(c.name)} {...(sort.col === c.name ? { "aria-sort": "other" as const } : {})}>
                  {c.label}{c.unit ? `, ${c.unit}` : ""}{sort.col === c.name ? (sort.desc ? " ↓" : " ↑") : ""}
                </button>
              </span>
            ))}
            {src && <span role="columnheader" title={`One bar is one day. Each row has its own scale: the figure is its highest day. From ${src.id}; it is not part of the money beside it.`}>{`${src.unit === "$" ? "Dollars" : src.unit.charAt(0).toUpperCase() + src.unit.slice(1)} a day, ${coveredDays(filters.window)} days`}</span>}
            {hasStatus && <span role="columnheader">Why this status</span>}
          </div>
          {rows.map((r, i) => {
            const why = hasStatus ? whyStatus(r, data!, metric ? `${metric.label}: ${String(fmtText(r[metric.name], metric, r))}` : null) : null;
            const rd = src && days ? days.get(String(r[plan.entity!])) : null;
            return (
              <details className="k-tr" key={`${page}|${size}|${sort.col}|${sort.desc}|${status}|${q}|${i}`}>
                <summary role="row">
                  <span role="cell" />
                  {table.map((c) => <span role="cell" key={c.name} className={c.numeric ? "k-r" : "k-ell"}><Cell c={c} row={r} data={data!} /></span>)}
                  {src && <span role="cell">{rd ? <><Spark days={rd} /><small className="k-mut">{` max ${fmtInt(Math.max(0, ...rd.map((d) => d.value || 0)))}`}</small></> : days ? <Gap why={`${src.id} has no row for it`}>not recorded</Gap> : null}</span>}
                  {hasStatus && <span role="cell" className="k-xs k-mut k-ell" title={why || undefined}>{why || <Gap why="This check records no reason per row">not recorded</Gap>}</span>}
                </summary>
                <OpenRow id={id} plan={plan} row={r} data={data!} why={why} rest={[...plan.visible.filter((c) => !table.includes(c) && c.name !== "below_floor"), ...more]} day={day} days={rd || null} unit={src ? src.unit : ""} filters={filters} meta={meta} finding={finding} />
              </details>
            );
          })}
          <div className="k-tt"><span /><span>{`${fmtInt(total)} ${total === 1 ? "row" : "rows"}${total > rows.length ? "" : ", all shown"}`}</span></div>
        </div>
      )}
      {ok && total > SIZES[0] && (
        <div className="k-pgline">
          <Pager total={total} size={size} page={page} onPage={setPage} />
          <label className="k-sm k-mut">per page <select className="k-inp" value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(0); }}>{SIZES.map((s) => <option key={s}>{s}</option>)}</select></label>
        </div>
      )}
    </div>
  );
}
const fmtText = (v: unknown, c: PlannedColumn, r: Row) => { const x = fmtCell(v, c.kind, r); return typeof x === "string" || typeof x === "number" ? x : v == null ? "–" : String(v); };

// Opened in place: the days, every other column, why, and what to do with this row.
function OpenRow({ id, plan, row, data, why, rest, day, days, unit, filters, meta, finding }: {
  id: string; plan: ColumnPlan; row: Row; data: FindingData; why: string | null; rest: PlannedColumn[]; day: string | null; days: DayValue[] | null; unit: string;
  filters: Filters; meta: Meta | null; finding: Finding | null;
}) {
  const [copied, setCopied] = React.useState(false);
  const ent = plan.entity, val = ent ? row[ent] : null;
  const col = ent ? (data.columns || []).find((c) => c.name === ent) : null;
  const name = ent ? nameOfCell(ent, col && col.kind, val) : null;
  const sql = data.header && data.header.fix_sql ? fillFixSql(data.header.fix_sql, [row]) : [];
  const copy = () => {
    const p = HashState.get();
    p.set("open", id); p.set("ocol", ent!); p.set("oval", String(val)); p.set("olabel", String(name));
    navigator.clipboard?.writeText(`${location.href.split("#")[0]}#${p}`).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }).catch(() => {});
  };
  const other = rest.filter((c) => row[c.name] != null && row[c.name] !== "");
  return (
    <div className="k-rd">
      <div className="k-h"><h3>{name || getCheckLabel(id).title}{why && <small>{` ${why}`}</small>}</h3>
        <span className="k-go">
          {ent && PROFILE_COLS[ent] && val != null && <ProfileLink col={ent} value={val}>Open its page</ProfileLink>}
          {ent && val != null && <Btn small onClick={copy}>{copied ? "Link copied" : "Copy link to this row"}</Btn>}
          {finding && finding.affected && finding.affected.worst && val != null && String(finding.affected.worst.name) === String(val) && <MarkDone finding={finding} />}
        </span>
      </div>
      <div className="k-rdcols">
        <dl className="k-facts2">{other.map((c) => <React.Fragment key={c.name}><dt title={`column ${c.raw}`}>{c.label}{c.unit ? `, ${c.unit}` : ""}</dt><dd><Cell c={c} row={row} data={data} /></dd></React.Fragment>)}
          {!other.length && <><dt>Other columns</dt><dd><Gap /></dd></>}</dl>
        <div>
          {days ? <DayBars days={days} unit={unit === "$" ? "" : unit} fmt={(v) => (unit === "$" ? String(fmtMoneyOf(null, v, 0)) : fmtInt(v))} height={80} label={`${name} per day`} />
            : day && ent ? <OwnDays id={id} plan={plan} row={row} day={day} filters={filters} meta={meta} /> : <p className="k-xs k-mut">No check records this per day.</p>}
          {sql.length > 0 && <div style={{ marginTop: 10 }}><div className="k-xs k-mut">Fix SQL: review it, then run it with the owner's role <FixCopyButton className="k-btn k-sm2" text={sql.join("\n")} /></div><code className="k-sql">{sql.map((x) => `-- ${x}`).join("\n")}</code></div>}
        </div>
      </div>
    </div>
  );
}

/** The worst flagged object a check names, by name and with its amount; null when the check names it by number only. */
/** "worst" needs an amount to rank by; without one it is an example. */
export const worstWord = (f: Finding | null): string => (f && f.affected && f.affected.worst && f.affected.worst.usd ? "worst" : "for example");
export function worstText(f: Finding | null, amount = true): string | null {
  const a = f && f.affected, w = a && a.worst;
  if (!w || (a.columns || []).length > 2) return null;
  const name = w.label ? (w.label.includes(`(${w.name})`) ? w.label : `${w.label} (${w.name})`) : plainText(nameOfCell(a.column || "", "id", w.name));
  if (/^\d+$/.test(name)) return null;
  const id = w.id != null && String(w.id) !== String(w.name) ? ` (${w.id})` : "";
  return `${name}${id}${amount && w.usd ? `, ${fmtMoneyOf(f!.money, w.usd, 0)}` : ""}`;
}

// Check ids in a fix read as the check's title.
/** A column of the check reads as words; any other name (a setting, a tag, a word of SQL) stays as it is written. */
export const withTitles = (t: string, cols?: { name: string }[]) => t.replace(/ \(this row's [^)]*\)/g, "").replace(/ \([a-z]+_(?:owner|name|id)\)/g, "")
  .replace(/(?<![$\w])[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g, (id, at: number) => {
    const n = CHECK_TITLES[id], sql = /=\s*$|\bTAG $/.test(t.slice(0, at)) || /^\s*=/.test(t.slice(at + id.length));
    return n ? `“${n.title}”` : !sql && cols && cols.some((c) => c.name === id) ? id.replace(/_/g, " ") : id;
  });
/** A fix in one line: its first sentence, unless that is too short to say anything ("ALTER WAREHOUSE ..."). */
export function firstSentence(text: string, cols?: { name: string }[]): string {
  const m = /^(.{25,}?[a-z0-9)”])\.\s+(?=[A-Z])/.exec(text);
  const s = withTitles(m && !/\be\.g$/.test(m[1]) ? m[1] : text, cols);
  return s.length > 150 ? `${s.slice(0, 147).replace(/\s+\S*$/, "")}…` : s;
}

/** The check's own fixes as action rows: the evidence is what it flagged, the amount is its money, kinds apart. */
/** "1 view", "2 views". */
const ONE_OF: Record<string, string> = { "tasks and errors": "task and error", "users and roles": "user and role", "tables and users": "table and user", "apps and notebooks": "app and notebook", "functions and procedures": "function and procedure", "warehouses with failed SQL": "warehouse with failed SQL", people: "person" };
export const nounFor = (n: number, many: string) => (n === 1 ? ONE_OF[many] || many.replace(/ies$/, "y").replace(/(ss|x|ch)es$/, "$1").replace(/([^s])s$/, "$1") : many);
const ASK_WORD: Record<string, string> = { change: "change of the flagged rows", balance: "what is left of the balance", gap: "gap on the flagged rows" };
const CHANGE_WORD: Record<string, string> = { Free: "Costs nothing", Config: "Settings change", Spend: "Costs credits" };
export function actionsOf(f: Finding | null, data: FindingData, worst: string | null, object?: string | null): Action[] {
  const raw = data.header && data.header.actions;
  const list = fixesOf(Array.isArray(raw) ? raw : raw ? [raw] : []);
  const band = f ? bandOf(f) : null;
  if (!list.length || !(band === "CRITICAL" || band === "WARN")) return [];
  // Narrowed to one object: its own rows decide whether there is anything to do, and the check's total is not its.
  if (object && !(data.rows || []).some((r) => r.status === "CRITICAL" || r.status === "WARN")) return [];
  const m = f!.money, a = f!.affected, kind = kindOfMoney(m && m.kind);
  const sql = data.header.fix_sql ? fillFixSql(data.header.fix_sql, data.rows || []) : [];
  const noun = (n: number) => nounFor(n, String((a && a.noun) || "rows"));
  const why = object ? `the rows of ${object}` : [a && a.flagged ? (a.listed_only || !a.total ? `${fmtInt(a.flagged)} ${noun(a.flagged)} flagged` : `${fmtInt(a.flagged)} of ${fmtInt(a.total)} ${noun(a.total)} flagged`) : null, worst ? `${worstWord(f)} ${worst}` : null].filter(Boolean).join("; ");
  // Flagged rows with no amount have none: the figure of every row is not theirs.
  const usd = m ? (m.basis === "all" ? m.usd_flagged ?? null : m.usd) : null;
  const priced = !object && kind && isNumericValue(usd) && !m!.mixed_currency;
  // The page holds the first rows only, so a longer list of statements says so.
  const part = (data.rows_total || 0) > (data.rows || []).length;
  return list.map((x, i) => ({
    key: String(i), do: firstSentence(x.text, data.columns || undefined), why: why || <Gap>not recorded</Gap>,
    // One check's money belongs to all its fixes together: it is printed once, on the first.
    // Spend is how large the flagged things are, not what the fix is worth: it stands under the count.
    amount: i === 0 && priced && m!.kind === "spend" && a && a.flagged ? `${fmtInt(a.flagged)} ${noun(a.flagged)}` : i === 0 && priced ? fmtMoneyOf(m, usd, 0) : object ? "–" : i === 0 ? (a && a.flagged ? `${fmtInt(a.flagged)} ${noun(a.flagged)}` : "–") : "same rows",
    basis: i === 0 && priced ? (m!.kind === "saving_month" || m!.kind === "spend_month" ? "per month, all flagged" : m!.kind === "spend" && a && a.flagged ? `${a.flagged === 1 ? "it costs" : "they cost"} ${fmtMoneyOf(m, usd, 0)}` : kind === "ask" ? ASK_WORD[String(m!.kind)] || "spend of the flagged rows, not a saving" : "this period, all flagged") : object ? "counted on the whole check" : i === 0 ? undefined : "counted on row 1",
    kind: priced ? kind! : "risk", effort: null, change: CHANGE_WORD[x.tag] || null,
    steps: [withTitles(x.text, data.columns || undefined), ...(x.tag === "Spend" ? ["This fix costs credits: check the amount first."] : [])],
    sql: i === 0 && sql.length ? sql.slice(0, 12).map((s) => `-- ${s}`).join("\n") + (sql.length > 12 ? `\n-- ${sql.length - 12} more: see What to do` : "") + (part ? `\n-- From the first ${data.rows.length} of ${data.rows_total} rows.` : "") : null,
    never: i === 0 && sql.some((s) => /^DROP\s/i.test(s)) ? "DROP removes the object; UNDROP works only within its Time Travel retention." : undefined,
    proof: data.header.healthy ? <p className="k-sm"><b>Fine when</b> {plainText(String(data.header.healthy).replace(/^status\s*=\s*OK\s*(for|when|if|:)?\s*/i, ""))}</p> : null,
    acts: i === 0 ? <MarkDone finding={f!} /> : undefined,
  }));
}

export interface FindingPageProps {
  target: DrawerTarget; finding: Finding | null; filters: Filters; meta: Meta | null; tab: string; onTab: (t: string) => void;
  goTo: GoToFn; findingsById: Record<string, Finding>; onOpen: (id: string) => void; onWiden: () => void;
}

export function FindingPage({ target, finding, filters, meta, tab, onTab, goTo, findingsById, onOpen, onWiden }: FindingPageProps) {
  useNames();
  const slot = React.useContext(BandSlot);
  const id = target.id, match = target.col && target.val != null ? [`${target.col}:${target.val}`] : null;
  const matchKey = match ? match[0] : "";
  const first = usePage(id, filters, React.useMemo(() => ({ size: 200, page: 0, sort: null, desc: true, q: "", statuses: null, match }), [matchKey])); // eslint-disable-line react-hooks/exhaustive-deps
  const data = first.data && first.data.query_id === id ? first.data : null;
  const ok = !!data && data.outcome === "ok_rows";
  const label = getCheckLabel(id, (finding && finding.title) || (data && data.header.title) || undefined);
  const plan = React.useMemo(() => (ok ? planColumns(data!.columns || [], data!.rows, data!.discount_pct, data!.order_by, id, data!.header.entity_columns) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, Names.isReady()]);
  const a = finding && finding.affected, m = finding && finding.money, kind = kindOfMoney(m && m.kind);
  const worst = worstText(finding);
  const range = noDataText(meta, filters.window).replace(/^No data for this in /, "");
  const head = headlineParts(finding, label.title, { range, narrowed: match ? target.label || String(target.val) : null, worst });
  const windowWord = finding && finding.windowed === false ? "as it was at the export" : `${coveredDays(filters.window)} days`;
  const usd = m && isNumericValue(m.usd) && !m.mixed_currency && kind ? m.usd : null;
  const cut = !!(ok && (data!.truncated || (data!.window_coverage && data!.window_coverage.partial)));
  const unpriced = finding && finding.money_reason === "unpriced";
  const DB = DRAWER_BLOCKS[id] as React.ComponentType<DrawerBlockProps> | undefined;

  const band = slot && createPortal(
    <>
      <h1 className={tab === "main" && head.strong.length + head.rest.length <= 110 ? "k-m" : "k-lede"}><b>{head.strong}</b>{head.rest}.</h1>
      {match && <p className="k-sub">{`Only the rows of ${target.label || target.val}. `}<button type="button" className="k-bandlink" onClick={onWiden}>Show the whole check</button></p>}
      {tab === "main" && !match && finding && (
        <div className="k-facts k-bandx">
          {a && a.flagged != null && ok && <div className="k-fact"><span className="k-k">Flagged</span><span className="k-v">{a.listed_only || !a.total ? fmtInt(a.flagged) : `${fmtInt(a.flagged)} of ${fmtInt(a.total)}`}</span><span className="k-n">{a.noun}{a.not_assessed ? `; ${fmtInt(a.not_assessed)} not judged` : ""}</span></div>}
          {kind && (usd != null || unpriced) && <div className="k-fact"><span className="k-k">{`${m && m.basis === "all" ? "All rows" : "On the flagged rows"} `}<Kind kind={kind} /></span><span className="k-v">{usd != null ? fmtMoneyOf(m, usd, 0) : "–"}</span><span className="k-n">{usd != null ? `${m!.kind === "saving_month" || m!.kind === "spend_month" ? "per month" : windowWord}${m!.basis === "all" && m!.usd_flagged != null ? `; ${fmtMoneyOf(m, m!.usd_flagged, 0)} of it flagged` : ""}` : "not priced in this export"}</span></div>}
          {ok && <div className="k-fact"><span className="k-k">Rows <Scope>{data!.scope && data!.scope.has_account_id === false ? "Whole export" : "This account"}</Scope></span><span className="k-v">{fmtInt(data!.rows_total)}</span><span className="k-n"><Trust part={cut}>{cut ? (data!.truncated ? `cut at ${fmtInt(data!.truncated_max_rows)} by the export` : "part of the period exported") : windowWord}</Trust></span></div>}
        </div>
      )}
    </>, slot);

  if (!data) {
    return <div className="k">{band}{first.error ? <State tone="error" title="This check could not be loaded">{first.error}</State> : <div style={{ paddingTop: 16 }}><LoadingRows columns="14px 1fr 120px 120px 120px" rows={6} /></div>}</div>;
  }
  const acts = ok ? actionsOf(finding, data, worst, match ? target.label || String(target.val) : null) : [];
  const notOk = data.outcome === "not_assessed" ? <NotAssessedCard data={data} row={finding} /> : data.outcome === "error" ? <ErrorCard data={data} />
    : data.outcome === "ok_empty_window" ? <EmptyWindowCard data={data} /> : data.outcome === "ok_empty_filters" ? <EmptyFiltersCard data={data} /> : null;
  const h = data.header;
  const basis = [windowWord, m && plan && plan.keyMetric && plan.keyMetric.kind === "money" ? (priceLabelOf(meta) || "").replace(/^Your/, "your") : null].filter(Boolean).join(", ");
  const judged = finding ? bandOf(finding) : null;
  // Only a check that ran and judged may say that nothing is to do.
  const nothing = match ? ok && data!.rows.length > 0 && data!.rows.every((r) => r.status === "OK") : judged === "OK";
  const toDo = (top: number) => (!acts.length && !nothing ? (
    judged === "INVENTORY" || judged === "RANKED" ? <State title="This check lists, it does not judge">So it asks for nothing on its own.</State>
      : judged === "CRITICAL" || judged === "WARN" ? <State tone="warn" title="Flagged, and the check names no fix">Read the rows and how they are judged.</State>
        : <State title="Not judged">Not a clean result: no row could be judged.</State>
  ) : (
    <ActionList actions={acts} top={top} worth={acts.length && acts[0].kind !== "risk" ? "Worth" : "At stake"} rule="cheapest change first, as the check lists them. The amount is for all of them together." empty="The check ran and flags nothing."
      go={top < acts.length ? <button type="button" className="k-textlink" onClick={() => onTab("do")}>{`All ${fmtInt(acts.length)} actions`}</button> : null} dataTo={meta && meta.as_of_date} />
  ));
  return (
    <div className="k k-findingpage">
      {band}
      {notOk && <div style={{ paddingTop: 16 }}>{notOk}</div>}
      {tab === "main" && ok && (
        <>
          <CheckPicture id={id} cols={data.columns || []} plan={plan!} filters={filters} meta={meta} match={match} basis={basis} statuses={m && m.basis === "flagged" && a && a.flagged ? ["CRITICAL", "WARN"] : null} />
          {DB && <div className="k-oldblock"><DB target={target} filters={filters} meta={meta} finding={finding} /></div>}
          <div style={{ marginTop: 14 }}>{toDo(5)}</div>
          {!match && <p className="k-sm" style={{ paddingTop: 8 }}><button type="button" className="k-textlink" onClick={() => onTab("rows")}>{`All ${fmtInt(data.rows_total)} rows`}</button></p>}
          {match && <RowsTable id={id} finding={finding} filters={filters} meta={meta} match={match} first={data} />}
        </>
      )}
      {tab === "rows" && ok && <RowsTable key={matchKey} id={id} finding={finding} filters={filters} meta={meta} match={match} first={data} />}
      {tab === "do" && ok && (
        <>
          <Take title={acts.length ? `${fmtInt(acts.length)} ${acts.length === 1 ? "action" : "actions"}, cheapest change first` : nothing ? "Nothing to do here" : "No action from this check"} of="from the check; the app runs none of them" />
          {toDo(99)}
          {ok && h.fix_sql && <FixSqlSection template={h.fix_sql} rows={data.rows} />}
          {ok && h.fix_sql && data.rows_total > data.rows.length && <div className="k-note">{`These statements are for the first ${fmtInt(data.rows.length)} of ${fmtInt(data.rows_total)} rows, worst first.`}</div>}
        </>
      )}
      {tab === "judged" && (
        <>
          <Take title={h.investigate_if ? "When a row is flagged" : "This check does not judge its rows"} of={label.title} />
          <table className="k-pl k-narrow"><tbody>
            {([["What it reads", h.read_this], ["Flagged when", h.investigate_if], ["Healthy", h.healthy],
              ["Never flagged", data.floor && data.floor.min != null ? `${floorWord(data.floor)}: too small to act on${data.floor.rows_below ? `, ${fmtInt(data.floor.rows_below)} rows here` : ""}` : null],
              ["Rows can be empty when", h.empty_if && h.empty_if.length ? h.empty_if.join("; ") : null]] as [string, React.ReactNode][])
              .filter(([, v]) => v && !String(v).toLowerCase().startsWith("n/a")).map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}
          </tbody></table>
          <p className="k-sm" style={{ paddingTop: 12 }}><button type="button" className="k-textlink" onClick={() => goTo({ tab: "guide", focusQueryId: id })}>How this check works, with its sources</button></p>
        </>
      )}
      {tab === "trust" && (
        <>
          <Take title={!ok ? "There is nothing to trust yet: no rows" : cut ? "Part of the data is missing" : "Every row of the export is here"} of={<Trust part={!ok || cut}>{ok ? `${fmtInt(data.rows_total)} rows, ${windowWord}` : "not run or empty"}</Trust>} />
          <LibraryIssueBadge corrections={data.library_corrections} />
          <table className="k-pl k-narrow"><tbody>
            {([["Price", m ? priceLabelOf(meta) || "no price in this export" : null], ["Limits", h.caveats],
              ["Confirmed", h.confidence === "needs_confirmation" ? h.confidence_note || "not yet confirmed on a live account" : null],
              ["What the role sees", finding && finding.visibility && finding.visibility.limited ? finding.visibility.note || `${fmtInt(finding.visibility.visible)} of ${fmtInt(finding.visibility.billed)} ${finding.visibility.unit || "objects"}` : null],
              ["Source", finding && finding.source && finding.source.source === "information_schema" ? `INFORMATION_SCHEMA: ${finding.source.note || "partial"}` : null],
              ["Cut", data.truncated ? `the export kept the worst ${fmtInt(data.truncated_max_rows)} rows` : null],
              ["Columns left out", plan && plan.hidden.length ? plan.hidden.filter((c) => c.reason !== "window").map((c) => `${c.label} (${({ duplicate: "same as another", empty: "no value", constant: "one value", single_account: "one account", discount: "price before or after the discount" } as Record<string, string>)[c.reason!] || c.reason})`).join(", ") : null]] as [string, React.ReactNode][])
              .filter(([, v]) => v && !String(v).toLowerCase().startsWith("n/a")).map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}
          </tbody></table>
          {h.next && h.next.length > 0 && <div style={{ marginTop: 22 }}><h3>Related checks</h3><ul className="k-why">{h.next.filter((n) => findingsById[n.query_id]).map((n) => <li key={n.query_id}><button type="button" className="k-textlink" onClick={() => onOpen(n.query_id)}>{getCheckLabel(n.query_id, findingsById[n.query_id].title).title}</button></li>)}</ul></div>}
          <div style={{ marginTop: 16 }}><TagScopeLine data={data} />{data.outcome !== "not_assessed" && data.outcome !== "error" && <DataQualityNote data={data} />}</div>
        </>
      )}
    </div>
  );
}

/** The band's right side: where this check stands among its topic's, and the buttons. */
export function FindingActs({ list, id, filters, title, match, label, onOpen }: { list: Finding[]; id: string; filters: Filters; title: string; match?: string[] | null; label?: string | null; onOpen: (id: string) => void }) {
  const at = list.findIndex((f) => f.query_id === id), ref = React.useRef<HTMLDetailsElement>(null);
  React.useEffect(() => {
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false; };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);
  return (
    <>
      {at >= 0 && list.length > 1 && (
        <>
          <span className="k-sm">{`Check ${fmtInt(at + 1)} of ${fmtInt(list.length)}`}</span>
          <details className="k-pop" ref={ref}>
            <summary className="k-btn">{`All ${fmtInt(list.length)}`}</summary>
            <div className="k-panel k-checklist"><ul className="k-sm">{list.map((f) => (
              <li key={f.query_id}><button type="button" className="k-textlink" aria-current={f.query_id === id ? "true" : undefined} onClick={() => { if (ref.current) ref.current.open = false; onOpen(f.query_id); }}>{getCheckLabel(f.query_id, f.title).title}</button><Status band={bandOf(f)} /></li>
            ))}</ul></div>
          </details>
          <Btn data-prev="" disabled={at === 0} onClick={() => onOpen(list[at - 1].query_id)}>Previous</Btn>
          <Btn data-next="" disabled={at === list.length - 1} onClick={() => onOpen(list[at + 1].query_id)}>Next</Btn>
        </>
      )}
      <PageCopyLink className="k-btn" />
      <RunInSnowflakeButton ids={[id]} pageDays={filters.window} title={title} only={match ? { match, label: label || match[0] } : null} />
    </>
  );
}

/** The checks Previous and Next move over: the ones at home on the same sub-tabs of the topic. */
export function checksOfTopic(parts: { tab: string; subtab: string | null }[], id: string, findings: Finding[]): Finding[] {
  const inTopic = (f: Finding) => { const h = homeForQuery(f); return parts.some((p) => p.tab === h.tab && p.subtab === h.subtab); };
  const list = findings.filter(inTopic);
  return list.some((f) => f.query_id === id) ? checkOrder(list) : checkOrder([...list, ...findings.filter((f) => f.query_id === id)]);
}
