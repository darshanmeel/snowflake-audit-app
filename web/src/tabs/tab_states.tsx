// web/src/tabs/tab_states.tsx -- How it works > States (examples): what a block can say, the gaps and the
// parts of an action row. The words are examples; every figure is read from its check.
import React from "react";
import { fmtInt, fmtMoney } from "../format";
import { aggTotal, groupsToRows, useFindingAgg, useFindingData } from "../components/hooks";
import { resolveName, useNames } from "../components/names";
import { ActionList, Basis, Btn, FromTo, Gap, LoadingBars, LoadingRows, NOT_ADDED, ObjectLink, Pager, Scope, Sec, State, Status, Term, Trust, UserName } from "../components/kit";
import type { Action, StateTone } from "../components/kit";
import { Find } from "../components/frame_find";
import { ranCountsOf } from "../components/primitives";
import { navHref } from "../components/nav_hash";
import { coveredDays } from "../range_store";
import type { Filters, Finding, GoToFn, Meta, Row } from "../types";

const num = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const usd = (v: number | null) => (v == null ? "–" : fmtMoney(v, Math.abs(v) < 1 ? 2 : 0));

function Example({ kind, children }: { kind: string; children: React.ReactNode }) {
  return <div><p className="k-xs k-mut k-ex"><Gap why="Not a finding of your account">Example</Gap> {kind}</p>{children}</div>;
}
function Ex({ kind, tone, title, acts, children }: { kind: string; tone?: StateTone; title: string; acts?: React.ReactNode; children?: React.ReactNode }) {
  return <Example kind={kind}><State tone={tone} title={title} acts={acts}>{children}</State></Example>;
}
// An example's button that has nothing to act on here.
const Off = ({ primary, children }: { primary?: boolean; children: React.ReactNode }) => <Btn primary={primary} disabled title="Example only">{children}</Btn>;

const NotHere = ({ id }: { id: string }) => <State title="–">{`${id} gives no rows in this export.`}</State>;

function IdleBySize({ filters }: { filters: Filters }) {
  useNames();
  const st = useFindingData("sf_wh_idle_minutes", filters.window, filters.accountIds, 5000, ["CRITICAL", "WARN"]);
  if (st.phase === "loading") return <LoadingRows columns="14px 1fr 92px 108px 66px" />;
  const rows: Row[] = st.outcome === "ok_rows" ? ((st.data as Row).rows || []) : [];
  if (!rows.length) return <NotHere id="sf_wh_idle_minutes" />;
  const by = new Map<string, Row[]>();
  rows.forEach((r) => { const k = r.warehouse_size || "size not recorded"; by.set(k, [...(by.get(k) || []), r]); });
  // A size with no priced row sorts last and reads "–", never $0.
  const sum = (list: Row[]) => { const v = list.map((r) => num(r.est_wasted_usd_list)).filter((x): x is number => x != null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  const groups = [...by.entries()].map(([size, list]) => ({ size, list: [...list].sort((a, b) => (num(b.est_wasted_usd_list) ?? -1) - (num(a.est_wasted_usd_list) ?? -1)), usd: sum(list) }))
    .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || a.size.localeCompare(b.size));
  const max = Math.max(1, ...groups.map((g) => g.usd || 0));
  const bar = (v: number | null, two?: boolean) => <span className={two ? "k-fill k-two" : "k-fill"} style={{ width: `${(100 * (v || 0)) / max}%` }} />;
  const label = (r: Row) => resolveName("warehouse", r.account_id, r.warehouse_id) || r.warehouse_name || String(r.warehouse_id);
  const plural = (n: number) => `${fmtInt(n)} warehouse${n === 1 ? "" : "s"}`;
  return (
    <div className="k-tb" style={{ "--c": "14px minmax(0,1fr) 96px 108px 72px", "--rh": "28px", "--g": "12px", marginTop: 4 } as React.CSSProperties}>
      <div className="k-th"><span /><span>Size</span><span /><span /><span className="k-r">{`Idle, ${coveredDays(filters.window)} d`}</span></div>
      {groups.slice(0, 5).map((g, i) => (
        <details className="k-grp" key={g.size} open={i === 0 || undefined}>
          <summary><span /><span className="k-ell"><b>{g.size}</b></span><span className="k-r k-mut">{plural(g.list.length)}</span><span>{bar(g.usd)}</span><span className="k-r k-ch">{usd(g.usd)}</span></summary>
          {g.list.slice(0, 3).map((r) => (
            <div className="k-rw" key={String(r.warehouse_id)}>
              <span /><span className="k-ell" title={label(r)}><ObjectLink kind="warehouse" name={label(r)} /></span>
              <span className="k-r k-mut">{num(r.idle_share_pct) == null ? "–" : `${Math.round(Number(r.idle_share_pct))}% idle`}</span>
              <span>{bar(num(r.est_wasted_usd_list), true)}</span><span className="k-r k-ch">{usd(num(r.est_wasted_usd_list))}</span>
            </div>
          ))}
          {g.list.length > 3 && <div className="k-rw"><span /><span>{`${fmtInt(g.list.length - 3)} more`}</span><span /><span /><span className="k-r k-ch">{usd(sum(g.list.slice(3)))}</span></div>}
        </details>
      ))}
      {groups.length > 5 && <div className="k-rw"><span /><span>{`other ${fmtInt(groups.length - 5)} sizes`}</span><span /><span /><span className="k-r k-ch">{usd(sum(groups.slice(5).flatMap((g) => g.list)))}</span></div>}
      <div className="k-tt"><span /><span>All sizes</span><span className="k-r">{plural(rows.length)}</span><span /><span className="k-r k-ch">{usd(sum(rows))}</span></div>
    </div>
  );
}

function TopWarehouses({ filters }: { filters: Filters }) {
  const st = useFindingAgg("sf_qry_daily_by_warehouse", filters.window, filters.accountIds, ["warehouse_name"], "sum", "queries", { top: 5 });
  if (st.phase === "loading") return <LoadingBars days={6} />;
  const data = st.data as Row | null;
  const rows = st.outcome === "ok_rows" ? groupsToRows(data, ["warehouse_name"], "queries") : [];
  if (!rows.length) return <NotHere id="sf_qry_daily_by_warehouse" />;
  const top = rows.slice(0, 5), shown = top.reduce((a, r) => a + Number(r.queries || 0), 0);
  const total = num(aggTotal(data)) ?? shown, rest = total - shown;
  const max = Math.max(1, rest, ...top.map((r) => Number(r.queries || 0)));
  const line = (key: string, name: React.ReactNode, v: number, two?: boolean) => (
    <React.Fragment key={key}><span className="k-ell" title={key}>{name}</span><span><i className={two ? "k-fill k-two" : "k-fill"} style={{ width: `${(60 * v) / max}%` }} /><b className="k-num">{fmtInt(v)}</b></span></React.Fragment>
  );
  return (
    <div className="k-bars">
      {top.map((r) => line(String(r.warehouse_name ?? "not recorded"), r.warehouse_name ? <ObjectLink kind="warehouse" name={String(r.warehouse_name)} /> : <Gap />, Number(r.queries || 0)))}
      {rest > 0 && line("other", <span className="k-mut">other warehouses</span>, rest, true)}
    </div>
  );
}

function LogPages({ filters }: { filters: Filters }) {
  const [page, setPage] = React.useState(0);
  const st = useFindingData("sf_use_access_log", filters.window, filters.accountIds, 1);
  const total = st.phase === "ready" && st.outcome === "ok_rows" ? num((st.data as Row).rows_total) : null;
  if (st.phase === "loading") return <LoadingRows columns="1fr 120px" rows={1} />;
  return total == null ? <NotHere id="sf_use_access_log" /> : <Pager total={total} size={50} page={page} onPage={setPage} />;
}

export function StatesPage({ filters, meta, role, findings, goTo }: { filters: Filters; meta: Meta | null; role: string; findings: Finding[] | null; goTo: GoToFn }) {
  const ran = ranCountsOf(meta);
  const trust = () => goTo({ tab: "trust", subtab: "coverage.couldnt" });
  const [copied, setCopied] = React.useState(false);
  const grant = "GRANT IMPORTED PRIVILEGES\nON DATABASE SNOWFLAKE TO ROLE <your role>;";
  const copy = () => navigator.clipboard && navigator.clipboard.writeText(grant).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }).catch(() => {});
  const mark = <Gap why="Not a finding of your account">Example</Gap>;
  const act = (key: string, group: string, kind: Action["kind"], what: React.ReactNode, why: string, amount: string, basis: string): Action =>
    ({ key, group, kind, do: <>{mark} {what}</>, why, amount, basis, effort: key === "save" ? "5 min" : null, steps: ["The first step, as one sentence.", "The next one, with the name of the object."], sql: key === "save" ? "ALTER WAREHOUSE <name> SET AUTO_SUSPEND = 60;" : null, proof: <p className="k-sm"><b>Verify</b> what to look at afterwards, and when.</p> });
  return (
    <div className="k k-page">
      <Sec title="What a block can say" of="loading, empty, error, not allowed, not judged, cut">
        <div className="k-grid4">
          <Example kind="Loading: the layout and headings stay"><LoadingRows /></Example>
          <Example kind="Loading: a picture keeps its axis"><LoadingBars /></Example>
          <Ex kind="Empty: all good" tone="good" title="No task is failing" acts={<Btn onClick={() => goTo({ tab: "pipe-tasks" })}>Show all tasks</Btn>}>All root tasks succeeded on their last run. Runs that failed earlier stay in the list.</Ex>
          <Ex kind="Empty: the filter hides everything" title="No row matches “xyz”" acts={<Off>Clear the search</Off>}>The search hides every row.</Ex>
          <Ex kind="Empty: nothing recorded" title="No budget is set" acts={<Btn onClick={() => goTo({ tab: "cost-contract", subtab: "cost.budgets" })}>See the limits</Btn>}>So nothing is late against it.</Ex>
          <Ex kind="First run" title="No export loaded yet" acts={<Off primary>Load an export</Off>}>Run the export in Snowflake, then load the file here. Nothing leaves this machine.</Ex>
          <Ex kind="Error" tone="error" title="This check did not finish" acts={<><Off primary>Retry this check</Off><Off>Copy the error</Off></>}>{ran ? `The other ${fmtInt(ran.total - 1)} checks are not affected.` : "The other checks are not affected."} The page is complete except for this table.</Ex>
          <Ex kind="Not allowed" tone="warn" title="The role cannot read this view" acts={<><Btn primary onClick={copy}>{copied ? "Copied" : "Copy SQL"}</Btn><Btn onClick={trust}>What this hides</Btn></>}><code className="k-sql">{grant}</code></Ex>
          <Ex kind="Edition too low" tone="warn" title="Sensitive data needs Enterprise" acts={<Btn onClick={trust}>What this hides</Btn>}>A lower edition keeps no access history. Not a pass.</Ex>
          <Ex kind="Not judged" title="Archive storage has no price" acts={<Btn onClick={() => goTo({ tab: "cost-contract", subtab: "cost.contract" })}>Open the rates</Btn>}>Shown with its size, never as $0, and left out of every total.</Ex>
          <Ex kind="No earlier data" title="No earlier period in this export">The change is the first half of the period against the second.</Ex>
          <Ex kind="Cut by the export" tone="warn" title="Only part of the rows are here" acts={<Off>Load the next page</Off>}>No total comes from a cut list. Search and CSV read all rows on the server.</Ex>
        </div>
        <div className="k-note" style={{ marginTop: 16 }}><b>Old export.</b> {meta && meta.as_of_date ? `Data ends with the export of ${String(meta.as_of_date)}.` : "Data ends with the export."} Deadlines on a page count from there. <a href={navHref({ tab: "trust", subtab: "coverage.sources" })} onClick={(e) => { e.preventDefault(); goTo({ tab: "trust", subtab: "coverage.sources" }); }}>See every source</a></div>
      </Sec>

      <Sec title="Gaps, trust and basis">
        <div className="k-gaps k-sm">
          <span><Gap>not recorded</Gap> <span className="k-mut">Snowflake keeps no such column</span></span>
          <span><Gap>not mapped</Gap> <span className="k-mut">no check ties the task to a table</span></span>
          <span><Gap>no price</Gap> <span className="k-mut">used, not priced</span></span>
          <span><Gap>not yet run live</Gap> <span className="k-mut">check not confirmed</span></span>
          <span><ObjectLink kind="table" name="OLD_TABLE" gone /> <span className="k-mut">gone, kept for the total</span></span>
          <Trust>ties to the bill</Trust><Trust part>some warehouses hidden</Trust>
          <span><Basis>possible saving, 30 days</Basis> <span className="k-mut">basis, always beside the number</span></span>
          <span><Scope>This account</Scope> <Scope org>Whole organization</Scope></span>
          <span><UserName plain name="A_PERSON" type="PERSON" /> <UserName plain name="A_SERVICE" type="SERVICE" /> <UserName name="SYSTEM" /></span>
          <span><FromTo from="600 s" to="60 s" /> <span className="k-mut">a change, both ends</span></span>
          <Term says="A query wrote to disk because its memory was full">spill</Term>
          <span style={{ display: "inline-flex", gap: 14 }}>{["CRITICAL", "WARN", "OK", "NOT_ASSESSED", "INVENTORY"].map((b) => <Status key={b} band={b} />)}</span>
        </div>
      </Sec>

      <Sec title="Actions" of={`what to do, why, what it is worth, the kind, the effort. ${NOT_ADDED}`}>
        <ActionList rule="dates first, then the largest amount of a kind." groups={{ Dates: "days left", Money: "this period" }}
          actions={[
            act("date", "Dates", "deadline", <>Raise the limit of a monitor, or leave it</>, "The share of the limit used", "days left", "counted from the end of the data"),
            act("risk", "Dates", "risk", <>Recreate a stream and reload the gap</>, "Who read it last, and when", "not recorded", "who reads it"),
            act("save", "Money", "save", <>Set auto-suspend of a warehouse: <FromTo from="600 s" to="60 s" /></>, "The idle share of its credits", "amount", "up to, per month"),
            act("cut", "Money", "cut", <>Suspend a compute pool nobody uses</>, "Hours it ran without a job", "amount", "this period"),
            act("ask", "Money", "ask", <>Ask who runs a query pattern seen on one day</>, "Its cost on that day", "amount", "spent once, not a saving"),
          ]} />
      </Sec>

      <Sec title="One or 100,000" of="group first, top N plus other, pages from the server, search">
        <div className="k-cols3">
          <div><h3>Group first <small>idle waste by size, flagged warehouses; opens to its rows</small></h3><IdleBySize filters={filters} /></div>
          <div>
            <h3>Top 5 plus other <small>{`queries, ${coveredDays(filters.window)} days`}</small></h3><TopWarehouses filters={filters} />
            <h3 style={{ marginTop: 12 }}>Paging <small>server side, the access log</small></h3><LogPages filters={filters} />
          </div>
          <div><h3>Search over everything <small>names first, then pages and checks</small></h3><div style={{ marginTop: 6 }}><Find still windowDays={filters.window} role={role} findings={findings} goTo={goTo} /></div></div>
        </div>
      </Sec>
    </div>
  );
}
