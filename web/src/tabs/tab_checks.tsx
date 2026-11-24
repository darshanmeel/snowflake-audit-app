// web/src/tabs/tab_checks.tsx -- Trust > All findings: the worst finding of each area, every check, the objects
// checks name as their worst, and where critical checks sit. Counts are filters, never a score.
import React from "react";
import { fmtInt, fmtMoneyOf, isNumericValue } from "../format";
import { CsvButton } from "../components/csv";
import { DrawerBus } from "../components/drawer";
import { actionsOf, checkOrder, worstText, worstWord } from "../components/finding_page";
import type { FindingData } from "../components/finding_detail";
import { Api } from "../api";
import { factOf, worstOf } from "../components/frame_menu";
import { AREAS, areaOfTopic, areasForRole, placeOf } from "../components/frame_nav";
import { HashState } from "../components/hash_state";
import { ActionList, Btn, Kind, LoadingRows, State, Status, Take, kindOfMoney } from "../components/kit";
import type { Action } from "../components/kit";
import { getCheckLabel } from "../components/labels";
import { useNames } from "../components/names";
import { HeatGrid } from "../components/pics";
import { PageIntro, bandOf, ranCountsOf } from "../components/primitives";
import { QUERY_HOME, homeForQuery } from "../components/tab_registry";
import type { Filters, Finding, GoToFn, Meta } from "../types";

const titleOf = (f: Finding) => getCheckLabel(f.query_id, f.title).title;
const flagged = (f: Finding) => ["CRITICAL", "WARN"].includes(bandOf(f));
const notRun = (f: Finding) => ["NOT_ASSESSED", "ERROR"].includes(bandOf(f));
/** The four groups the counts use; a check without rows is "no data", never OK. */
const GROUPS: [string, string, (f: Finding) => boolean][] = [
  ["critical", "Critical", (f) => bandOf(f) === "CRITICAL"], ["warning", "Warning", (f) => bandOf(f) === "WARN"], ["ok", "OK", (f) => bandOf(f) === "OK"],
  ["nodata", "No data", (f) => bandOf(f).startsWith("EMPTY")], ["not_assessed", "Not judged", notRun], ["reference", "Reference", (f) => ["INVENTORY", "RANKED"].includes(bandOf(f))],
];
/** A check's place in the menu; one no page owns yet sits with All findings, so it is never lost. */
export function placeOfCheck(f: Finding, role: string) {
  return QUERY_HOME[f.query_id] ? placeOf(homeForQuery(f), role) : { area: areaOfTopic("findings"), topic: areaOfTopic("findings").topics.find((t) => t.id === "findings")!, part: null };
}
const amountOf = (f: Finding) => {
  const m = f.money, usd = m && (m.basis === "all" && m.usd_flagged != null ? m.usd_flagged : m.usd);
  return m && kindOfMoney(m.kind) && isNumericValue(usd) && !m.mixed_currency ? <><b className="k-num">{fmtMoneyOf(m, usd, 0)}</b> <Kind kind={kindOfMoney(m.kind)!} /></> : <span className="k-mut">–</span>;
};

export interface ChecksProps { part: string; findings: Finding[]; filters: Filters; meta: Meta | null; role: string; goTo: GoToFn }

export function ChecksPage({ part, findings, filters, meta, role, goTo }: ChecksProps) {
  useNames();
  const ran = ranCountsOf(meta);
  const worst = worstOf(findings.filter(flagged));
  const head = worst ? <>Worst now: <button type="button" onClick={() => DrawerBus.open({ id: worst.query_id })}>{factOf(worst)}</button>.</>
    : findings.length && findings.every(notRun) ? <>No check ran in this export.</> : <>Nothing is flagged; {fmtInt(findings.filter((f) => !notRun(f)).length)} of {fmtInt(findings.length)} checks ran.</>;
  return (
    <div className="k k-page">
      <PageIntro title="All findings" verdict={head} scope={ran ? `${fmtInt(ran.assessed)} of ${fmtInt(ran.total)} ${ran.unit} ran` : null} />
      {part === "findings" && <Worst findings={findings} filters={filters} meta={meta} role={role} goTo={goTo} />}
      {part === "findings-all" && <All findings={findings} role={role} />}
      {part === "findings-object" && <ByObject findings={findings} />}
      {part === "findings-kinds" && <ByKind findings={findings} role={role} goTo={goTo} />}
    </div>
  );
}

function Worst({ findings, filters, meta, role, goTo }: Omit<ChecksProps, "part">) {
  const rows = areasForRole(role).filter((a) => a.id !== "today").map((a) => {
    const own = findings.filter((f) => placeOfCheck(f, role).area.id === a.id);
    return { a, own, top: worstOf(own.filter(flagged)) };
  }).sort((x, y) => (x.top ? (bandOf(x.top) === "CRITICAL" ? 0 : 1) : 2) - (y.top ? (bandOf(y.top) === "CRITICAL" ? 0 : 1) : 2));
  return (
    <>
      <Take title="The worst finding of each area" of="critical first, then the order of the menu" go={<button type="button" className="k-textlink" onClick={() => goTo({ tab: "findings", subtab: "findings-all" })}>{`All ${fmtInt(findings.length)} checks`}</button>} />
      <div className="k-kinds">
        {rows.map(({ a, own, top }) => (
          <div key={a.id}>
            <b>{top && <Status band={bandOf(top)} word={a.label} />}{!top && a.label}</b>
            <span>{top ? factOf(top) : own.length && own.every(notRun) ? "– no check ran in this export" : own.length ? "nothing flagged" : "no check of its own"}</span>
            <span className="k-r">{top && <button type="button" className="k-textlink" onClick={() => DrawerBus.open({ id: top.query_id })}>Open</button>}</span>
          </div>
        ))}
      </div>
      <TopActions ids={rows.map((r) => r.top).filter((f): f is Finding => !!f).slice(0, 5)} filters={filters} meta={meta} goTo={goTo} />
    </>
  );
}

// The first fix of each of the worst checks: its rows come from the check itself.
function TopActions({ ids, filters, meta, goTo }: { ids: Finding[]; filters: Filters; meta: Meta | null; goTo: GoToFn }) {
  const [list, setList] = React.useState<Action[] | null>(null);
  const key = JSON.stringify([ids.map((f) => f.query_id), filters.window, filters.accountIds, Api.tagFilterKey(), Api.ownerFilterKey(), Api.dimFilterKey()]);
  React.useEffect(() => {
    let live = true;
    Promise.all(ids.map((f) => Api.finding(f.query_id, filters.window, filters.accountIds, 1)
      .then((d: FindingData) => actionsOf(f, d, worstText(f)).slice(0, 1).map((a) => ({ ...a, key: f.query_id, sql: null, acts: <Btn primary onClick={() => DrawerBus.open({ id: f.query_id })}>Open the check</Btn> })))
      .catch(() => [] as Action[]))).then((x) => { if (live) setList(x.flat()); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!list) return <LoadingRows columns="22px 1fr 284px 180px 100px" rows={ids.length || 1} />;
  return <ActionList actions={list} worth="At stake" rule="the areas above, one fix each." dataTo={meta && meta.as_of_date} go={<button type="button" className="k-textlink" onClick={() => goTo({ tab: "fix-first" })}>All fixes</button>} />;
}

function All({ findings, role }: { findings: Finding[]; role: string }) {
  const fromLink = HashState.get().get("view");
  const [status, setStatus] = React.useState<string | null>(GROUPS.some(([k]) => k === fromLink) ? fromLink : null);
  const [area, setArea] = React.useState("");
  const [q, setQ] = React.useState("");
  const low = q.trim().toLowerCase();
  const rows = React.useMemo(() => checkOrder(findings).map((f) => ({ f, p: placeOfCheck(f, role) })), [findings, role]);
  const g = GROUPS.find(([k]) => k === status);
  const hits = rows.filter(({ f, p }) => (!g || g[2](f)) && (!area || p.area.id === area)
    && (!low || titleOf(f).toLowerCase().includes(low) || f.query_id.includes(low) || String((f.affected && f.affected.worst && f.affected.worst.name) || "").toLowerCase().includes(low)));
  const open = !!(status || area || low);
  const by = AREAS.map((a) => ({ a, list: hits.filter((x) => x.p.area.id === a.id) })).filter((x) => x.list.length);
  return (
    <>
      <Take title="Every check and what it found, worst first in each area" of={GROUPS.map(([, w, is]) => `${fmtInt(findings.filter(is).length)} ${w.toLowerCase()}`).join(", ")} />
      <div className="k-tools">
        <div>
          <span className="k-seg k-gap" role="group" aria-label="Status">
            <button type="button" aria-pressed={!status} onClick={() => setStatus(null)}>{`All ${fmtInt(findings.length)}`}</button>
            {GROUPS.map(([k, w, is]) => { const n = findings.filter(is).length; return n ? <button key={k} type="button" aria-pressed={status === k} onClick={() => setStatus(k)}>{`${w} ${fmtInt(n)}`}</button> : null; })}
          </span>
          <label className="k-sm k-mut">Area <select className="k-inp" value={area} onChange={(e) => setArea(e.target.value)}><option value="">All</option>{AREAS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
          <label className="k-sm k-mut">Check or worst object <input className="k-inp" type="search" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 160 }} /></label>
        </div>
        <CsvButton fileName="checks.csv" label={`CSV, ${fmtInt(hits.length)}`} rows={hits} columns={[
          { label: "area", value: (x) => x.p.area.label }, { label: "page", value: (x) => x.p.topic.label }, { label: "status", value: (x) => bandOf(x.f) }, { label: "check", value: (x) => titleOf(x.f) },
          { label: "id", value: (x) => x.f.query_id }, { label: "flagged", value: (x) => (x.f.affected ? x.f.affected.flagged : "") }, { label: "total", value: (x) => (x.f.affected && !x.f.affected.listed_only ? x.f.affected.total : "") },
        ]} />
      </div>
      {!hits.length && <State title="No check matches" acts={<Btn onClick={() => { setStatus(null); setArea(""); setQ(""); }}>Clear the filters</Btn>}>The filters hide every check.</State>}
      <div className="k-tb" style={{ "--c": "14px 110px minmax(0,1.5fr) minmax(0,1.5fr) 190px 200px", "--rh": "32px" } as React.CSSProperties}>
        <div className="k-th"><span /><span>Status</span><span>What was asked</span><span>What was found</span><span>Page</span><span className="k-r">Flagged money</span></div>
        {by.map(({ a, list }) => {
          const top = worstOf(list.map((x) => x.f).filter(flagged));
          return (
            <details className="k-grp" key={`${a.id}|${open}`} open={open || undefined}>
              <summary><span /><b>{a.label}</b><span className="k-ell">{top ? factOf(top) : list.every((x) => notRun(x.f)) ? "– no check listed here ran" : "nothing flagged"}</span><span className="k-mut">{GROUPS.slice(0, 2).map(([, w, is]) => `${fmtInt(list.filter((x) => is(x.f)).length)} ${w.toLowerCase()}`).join(", ")}</span><span /><span className="k-r">{`${fmtInt(list.length)} checks`}</span></summary>
              {list.map(({ f, p }) => (
                <div className="k-rw" key={f.query_id}>
                  <span /><Status band={bandOf(f).startsWith("EMPTY") ? "NOT_ASSESSED" : bandOf(f)} word={bandOf(f).startsWith("EMPTY") ? "No data" : undefined} />
                  <button type="button" className="k-textlink k-ell" title={f.query_id} onClick={() => DrawerBus.open({ id: f.query_id })}>{titleOf(f)}</button>
                  <span className="k-ell k-mut">{notRun(f) ? (f.not_assessed && f.not_assessed.label) || "did not run" : flagged(f) ? [factOf(f).replace(`${titleOf(f)}: `, ""), worstText(f) && `${worstWord(f)} ${worstText(f)}`].filter(Boolean).join("; ") : f.row_count != null ? `${fmtInt(f.row_count)} rows` : "–"}</span>
                  <span className="k-ell k-mut">{p.topic.label}</span><span className="k-r">{flagged(f) ? amountOf(f) : <span className="k-mut">–</span>}</span>
                </div>
              ))}
            </details>
          );
        })}
        <div className="k-tt"><span /><span /><span>{`${fmtInt(hits.length)} of ${fmtInt(findings.length)} checks; counts are filters, not a score`}</span></div>
      </div>
    </>
  );
}

function ByObject({ findings }: { findings: Finding[] }) {
  const [q, setQ] = React.useState("");
  const [all, setAll] = React.useState(false);
  const by = new Map<string, { name: string; noun: string; list: Finding[] }>();
  findings.filter(flagged).forEach((f) => {
    const w = f.affected && f.affected.worst, t = worstText(f, false);
    if (!w || !t) return;
    // Keyed by what kind of thing it is too: one name can be a role and a user.
    const key = `${f.affected.column}|${w.id ?? ""}|${w.name}`;
    const e = by.get(key) || { name: t, noun: String(f.affected.noun || "object"), list: [] };
    e.list.push(f);
    by.set(key, e);
  });
  const rows = [...by.values()].map((x) => ({ ...x, top: checkOrder(x.list)[0] })).filter((x) => x.name.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => (bandOf(a.top) === "CRITICAL" ? 0 : 1) - (bandOf(b.top) === "CRITICAL" ? 0 : 1) || b.list.length - a.list.length || a.name.localeCompare(b.name));
  const shown = all ? rows : rows.slice(0, 50);
  return (
    <>
      <Take title="The objects that checks name as their worst" of="worst status first, then how many checks name it as their worst; a check's other objects are in its All rows" />
      <div className="k-tools"><div><label className="k-sm k-mut">Find <input className="k-inp" type="search" placeholder="object" value={q} onChange={(e) => setQ(e.target.value)} /></label></div></div>
      {!rows.length && <State title={q ? `No object matches “${q}”` : "No check names an object"}>{q ? "The search hides every object." : "Nothing is flagged, or the flagged checks do not name objects."}</State>}
      <div className="k-tb" style={{ "--c": "14px minmax(0,1.2fr) 110px minmax(0,1.6fr) 150px", "--rh": "32px" } as React.CSSProperties}>
        <div className="k-th"><span /><span>Object</span><span>Worst</span><span>Where it is worst</span><span className="k-r">Checks it is worst in</span></div>
        {shown.map((r) => (
          <details className="k-tr" key={r.name + r.top.query_id}>
            <summary><span /><span className="k-ell" title={r.name}><span className="k-mut">{r.noun.replace(/s$/, "")}</span> <b>{r.name}</b></span><Status band={bandOf(r.top)} /><span className="k-ell">{titleOf(r.top)}</span><span className="k-r">{fmtInt(r.list.length)}</span></summary>
            <div className="k-rd"><ul className="k-why">{checkOrder(r.list).map((f) => <li key={f.query_id}><Status band={bandOf(f)} /> <button type="button" className="k-textlink" onClick={() => DrawerBus.open({ id: f.query_id, col: f.affected!.column, val: String(f.affected!.worst.name), label: r.name })}>{titleOf(f)}</button></li>)}</ul></div>
          </details>
        ))}
        <div className="k-tt"><span /><span>{`${fmtInt(shown.length)} of ${fmtInt(rows.length)}`}</span></div>
      </div>
      {rows.length > 50 && <p style={{ paddingTop: 8 }}><Btn onClick={() => setAll(!all)}>{all ? "Show the first 50" : `Show the other ${fmtInt(rows.length - 50)}`}</Btn></p>}
    </>
  );
}

function ByKind({ findings, role, goTo }: { findings: Finding[]; role: string; goTo: GoToFn }) {
  const kinds = [...new Set(findings.map((f) => String(f.domain || "other")))].sort();
  const cells = new Map<string, { crit: number; all: number; ran: number }>();
  findings.forEach((f) => {
    const k = `${placeOfCheck(f, role).area.id}|${f.domain || "other"}`, c = cells.get(k) || { crit: 0, all: 0, ran: 0 };
    c.all += 1;
    if (!notRun(f)) c.ran += 1;
    if (bandOf(f) === "CRITICAL") c.crit += 1;
    cells.set(k, c);
  });
  const sum = (id: string, what: "crit" | "all") => kinds.reduce((n, k) => n + (cells.get(`${id}|${k}`)?.[what] || 0), 0);
  return (
    <>
      <Take title="Where critical checks sit: use it to choose a filter" of="checks, not findings: one check can hold many rows; dashed: no check of this kind ran" go={<button type="button" className="k-textlink" onClick={() => goTo({ tab: "findings", subtab: "findings-all" })}>All checks</button>} />
      <HeatGrid label="Critical checks by area and kind" unit="critical checks" fmt={(v) => fmtInt(Math.round(v))} showValue
        rows={AREAS.filter((a) => sum(a.id, "all")).map((a) => ({ key: a.id, label: <>{a.label} <b>{`${fmtInt(sum(a.id, "crit"))} of ${fmtInt(sum(a.id, "all"))}`}</b></> }))}
        cols={kinds.map((k) => ({ key: k, label: k.replace(/_/g, " ") }))} value={(a, k) => { const c = cells.get(`${a}|${k}`); return c && c.ran ? c.crit : null; }} />
    </>
  );
}
