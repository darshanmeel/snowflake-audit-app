// web/src/screens/obj_look.tsx -- Find > Look at one object: pick a kind, then one of its objects, for what it is, its use and its links.
import React from "react";
import { Api } from "../api";
import { fmtDayShort, fmtInt } from "../format";
import { LoadingRows } from "../components/kit";
import { CxTable } from "../components/cx";
import { useFindingData } from "../components/hooks";
import { openProfile } from "../components/profile";
import { openInAccessLog } from "../components/access_log_page";
import { HashState } from "../components/hash_state";
import type { ApPageProps } from "../components/area_pages";
import type { ProfileKind } from "../components/profile";
import { Fact, Gone } from "./cost_kit";
import { LineageOf } from "./lin_look";
import { ObjectActivity, UsedBy } from "./obj_use";
import { LookList, LookStory, Seg } from "./look_parts";
import { SubTab, gb, shortName } from "./topic_kit";
import { SIZE_PARTS, partGb, sizeKey, useTableSizes } from "./table_size";
import { num } from "./today_data";
import { srcOf } from "./totals";
import type { ScreenProps } from "./registry";
import type { Row } from "../types";

interface Src { id: string; match?: string[]; name: string; keep?: (r: Row) => boolean; note?: (r: Row) => string; /** What is listed first, the largest. */ sort?: string }
const LAST = "sf_use_last_active", APPS = "sf_obj_streamlit_notebooks";
const used = (r: Row) => (r.last_active_at ? `last used ${fmtDayShort(String(r.last_active_at).slice(0, 10))}` : "no use recorded");
const ofKind = (k: string): Src => ({ id: LAST, match: [`object_kind:${k}`], name: "object_fqn", keep: (r) => r.row_level === "object", note: used, sort: "last_active_at" });
const TABLES: Src = { id: "sf_use_table_activity", match: ["row_level:table"], name: "table_fqn", note: (r) => `${fmtInt(num(r.read_queries) ?? 0)} reads, ${fmtInt(num(r.write_queries) ?? 0)} writes`, sort: "read_queries" };
const KINDS: { key: string; label: string; opens: ProfileKind; from: Src[] }[] = [
  { key: "table", label: "Tables", opens: "table", from: [TABLES, ofKind("TABLE")] }, { key: "view", label: "Views", opens: "table", from: [ofKind("VIEW")] },
  { key: "procedure", label: "Procedures", opens: "object", from: [ofKind("PROCEDURE")] }, { key: "function", label: "Functions", opens: "object", from: [ofKind("FUNCTION")] },
  { key: "task", label: "Tasks", opens: "task", from: [ofKind("TASK")] },
  { key: "stream", label: "Streams", opens: "object", from: [{ id: "sf_stream_stale", name: "stream_fqn" }, { id: "sf_use_object_activity", match: ["object_domain:STREAM"], name: "object_fqn", keep: (r) => r.row_level === "object" }] },
  { key: "notebook", label: "Notebooks", opens: "object", from: [{ id: APPS, match: ["app_type:NOTEBOOK"], name: "app_fqn" }] },
  { key: "streamlit", label: "Streamlit apps", opens: "object", from: [{ id: APPS, match: ["app_type:STREAMLIT"], name: "app_fqn" }, { id: "sf_use_streamlit_access", name: "app_name" }] },
  { key: "pipe", label: "Pipes", opens: "object", from: [ofKind("PIPE")] }, { key: "stage", label: "Stages", opens: "object", from: [ofKind("STAGE")] },
];
// Rows of the levels above the objects come first in the check, so more are read than listed.
const READ = 3000, SHOW = 300;

const MIN_ALL = 2;
/** The other kinds' objects with the text in their name, for a search over every kind. */
function useOthers(kind: string, q: string, p: ScreenProps) {
  const on = q.length >= MIN_ALL, key = on ? `${kind}|${q}|${p.filters.window}|${JSON.stringify(p.filters.accountIds)}` : "";
  const [st, setSt] = React.useState<{ key: string; groups: { kind: (typeof KINDS)[number]; rows: { fqn: string; row: Row; note: string }[] }[] }>({ key: "", groups: [] });
  React.useEffect(() => {
    if (!on) return undefined;
    let gone = false;
    const t = setTimeout(() => {
      Promise.all(KINDS.filter((k) => k.key !== kind).map((k) => Promise.all(k.from.filter((s) => !!p.findingsById[s.id]).map((s) => Api.finding(s.id, p.filters.window, p.filters.accountIds, 200, 0, undefined, null, s.match || null, { q, ...(s.sort ? { sort: s.sort, desc: true } : {}) }).then((d: any) => ({ s, rows: (d.rows || []) as Row[] })).catch(() => ({ s, rows: [] as Row[] })))).then((all) => {
        const m = new Map<string, { fqn: string; row: Row; note: string }>();
        all.forEach(({ s, rows }) => rows.filter((r) => r[s.name] && (!s.keep || s.keep(r)) && String(r[s.name]).toLowerCase().includes(q.toLowerCase())).forEach((r) => { const f = String(r[s.name]); if (!m.has(f)) m.set(f, { fqn: f, row: r, note: s.note ? s.note(r) : "" }); }));
        return { kind: k, rows: [...m.values()] };
      }))).then((groups) => { if (!gone) setSt({ key, groups: groups.filter((g) => g.rows.length) }); });
    }, 300);
    return () => { gone = true; clearTimeout(t); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return { groups: on && st.key === key ? st.groups : [], loading: on && st.key !== key };
}
/** The objects of one kind whose name holds the text, each once. */
function useObjects(kind: (typeof KINDS)[number], q: string, p: ScreenProps) {
  const key = `${kind.key}|${q}|${p.filters.window}|${JSON.stringify(p.filters.accountIds)}`, present = kind.from.filter((s) => !!p.findingsById[s.id]);
  const [st, setSt] = React.useState<{ key: string; rows: { fqn: string; row: Row; note: string }[]; total: number; why: string | null }>({ key: "", rows: [], total: 0, why: null });
  React.useEffect(() => {
    let gone = false;
    const t = setTimeout(() => {
      Promise.all(present.map((s) => Api.finding(s.id, p.filters.window, p.filters.accountIds, READ, 0, undefined, null, s.match || null, { ...(q ? { q } : {}), ...(s.sort ? { sort: s.sort, desc: true } : {}) }).then((d: any) => ({ s, d })).catch((e: Error) => ({ s, d: { rows: [], rows_total: 0, why: e.message } as any })))).then((all) => {
        if (gone) return;
        const m = new Map<string, { fqn: string; row: Row; note: string }>();
        all.forEach(({ s, d }) => [...(d.rows || [])].sort((x: Row, y: Row) => (s.sort ? (num(y[s.sort]) ?? -1) - (num(x[s.sort]) ?? -1) || String(y[s.sort] ?? "").localeCompare(String(x[s.sort] ?? "")) : 0)).filter((r: Row) => r[s.name] && (!s.keep || s.keep(r)) && (!q || String(r[s.name]).toLowerCase().includes(q.toLowerCase()))).forEach((r: Row) => { const k = sizeKey(r[s.name]); if (!m.has(k)) m.set(k, { fqn: String(r[s.name]), row: r, note: s.note ? s.note(r) : "" }); }));
        setSt({ key, rows: [...m.values()].slice(0, SHOW), total: all.some(({ d }) => Number(d.rows_total) > (d.rows || []).length) ? Infinity : m.size, why: all.length && !m.size ? all[0].d.why || null : null });
      });
    }, q ? 250 : 0);
    return () => { gone = true; clearTimeout(t); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return { loading: st.key !== key, ...st, present: present.length > 0 };
}
const dayOf = (v: unknown) => (v ? fmtDayShort(String(v).slice(0, 10)) : null);
const OPENS = "sf_use_streamlit_access";

/** A Streamlit app's use: who opened it and the queries it ran, from the queries Snowflake tags with its name. An app is no table,
 * so the table sections (queries on it, lineage) never fit it. */
function AppUse({ name, p }: { name: string; p: ScreenProps }) {
  const on = !!p.findingsById[OPENS], s = srcOf(OPENS, useFindingData(on ? OPENS : null, p.filters.window, p.filters.accountIds, 2000, null, true, [`app_name:${name.toUpperCase()}`]), on);
  if (s.loading) return <LoadingRows rows={3} />;
  // The check ran, with no row for this app: nobody used it in that history.
  const idle = "No query names this app in the history this export keeps. Not proof that nobody used it: an app that sets its own query tag is not seen.";
  if (!s.rows) return <p className="k-sm k-mut">{/no rows under/.test(s.why || "") ? idle : `Who opened it: – ${s.why}`}</p>;
  const rows = s.rows, sum = (k: string) => rows.filter((r) => r.kind === k).reduce((a, r) => a + (num(r.queries) || 0), 0);
  const by = new Map<string, { opens: number; runs: number; last: string }>();
  rows.forEach((r) => { const u = String(r.user_name ?? "–"), x = by.get(u) || { opens: 0, runs: 0, last: "" }, n = num(r.queries) || 0;
    if (r.kind === "open") x.opens += n; else x.runs += n;
    x.last = [x.last, String(r.last_at ?? "")].sort().pop()!; by.set(u, x); });
  const viewers = new Set(rows.filter((r) => r.kind === "open").map((r) => r.user_name)).size, days = new Set(rows.map((r) => String(r.usage_date).slice(0, 10))).size;
  const last = rows.map((r) => String(r.last_at ?? "")).sort().pop();
  if (!rows.length) return <p className="k-sm k-mut">{idle}</p>;
  return (
    <>
      <div className="k-facts">
        <Fact k="Opened" v={`${fmtInt(sum("open"))} times`} n={`by ${fmtInt(viewers)} ${viewers === 1 ? "person" : "people"}, on ${fmtInt(days)} ${days === 1 ? "day" : "days"}`} />
        <Fact k="Queries it ran" v={fmtInt(sum("app_query"))} n="as its owner role, which reads and writes for it" />
        <Fact k="Last used" v={dayOf(last) || "not recorded"} />
      </div>
      <CxTable ariaLabel="Who used the app" noun="people" n={10} cols={[{ label: "Who" }, { label: "Opened", num: true }, { label: "Its queries", num: true }, { label: "Last", num: true }]}
        rows={[...by].sort((a, b) => b[1].opens + b[1].runs - a[1].opens - a[1].runs).map(([u, x]) => ({ key: u, cells: [u, fmtInt(x.opens), fmtInt(x.runs), dayOf(x.last) || "–"] }))} />
    </>
  );
}

export function ObjectLook(p: ScreenProps & { activity?: boolean }) {
  const [key, setKey] = React.useState("table"), [q, setQ] = React.useState(""), [picked, setPicked] = React.useState("");
  const chosen = KINDS.find((k) => k.key === key)!, o = useObjects(chosen, q.trim(), p), others = useOthers(key, q.trim(), p);
  // A name in two kinds is picked with its kind.
  const [pk, pf] = picked.includes("|") ? [picked.slice(0, picked.indexOf("|")), picked.slice(picked.indexOf("|") + 1)] : [key, picked];
  const hit = others.groups.find((g) => g.kind.key === pk), kind = hit && hit.rows.some((x) => x.fqn === pf) ? hit.kind : o.rows.length || !others.groups.length ? chosen : others.groups[0].kind;
  const pool = kind === chosen ? o.rows : others.groups.find((g) => g.kind === kind)!.rows;
  const cur = pool.find((x) => x.fqn === pf) || pool[0], r: Row = (cur && cur.row) || {};
  const sizes = useTableSizes(cur && kind.key === "table" ? [cur.fqn] : [], p.filters, p.findingsById), sz = cur ? sizes.map.get(sizeKey(cur.fqn)) : undefined;
  const total = sz ? num(sz.storage_gb) : num(r.storage_gb), owner = r.object_owner || r.table_owner || r.app_owner || r.stream_owner || null;
  const go = (n: string) => openProfile(p.goTo, "table", n);
  return (
    <SubTab p={p} title={o.loading ? "…" : cur ? `${kind.label}: ${shortName(cur.fqn)}` : `${kind.label}: none to show`}>
      <div className="k-lookbar">
        <Seg label="Kind" value={key} onPick={(k) => { setKey(k); setPicked(""); }} options={KINDS.map((k) => [k.key, k.label] as [string, string])} />
        <input className="k-inp" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Part of the name, any kind" aria-label="Find in every kind of object" />
      </div>
      {!o.present && !others.groups.length ? <Gone title={`${kind.label} are not shown`} why="the check that lists them is not in this export" /> : o.loading || (!o.rows.length && others.loading) ? <LoadingRows rows={8} /> : !cur ? <p className="k-sm k-mut k-none">{o.why || (q ? "No name like that." : `This export lists none. The role that made it may not see them.`)}</p> : (
        <div className="k-look k-wide">
          <LookList label={kind.label} value={`${kind.key}|${cur.fqn}`} onPick={setPicked} groups={[{ k: chosen, rows: o.rows, total: o.total }, ...others.groups.map((g) => ({ k: g.kind, rows: g.rows, total: g.rows.length }))].filter((g) => g.rows.length || g.k === chosen).map((g) => ({ title: g.k.label, unit: g.total > g.rows.length || g.rows.length > 10 ? "the busiest; type to find more" : fmtInt(g.rows.length), n: g.k === chosen ? 10 : 5, rows: g.rows.map((x) => ({ key: `${g.k.key}|${x.fqn}`, name: shortName(x.fqn), note: [x.fqn.split(".").slice(0, -1).join("."), x.note].filter(Boolean).join(", ") })) }))} />
          <LookStory title={shortName(cur.fqn)} sub={[cur.fqn.split(".").slice(0, -1).join("."), owner ? `owner role ${owner}` : null].filter(Boolean).join(", ")} acts={<button type="button" className="k-btn k-p" onClick={() => openProfile(p.goTo, kind.opens, cur.fqn)}>Full story</button>}>
            <div className="k-facts">
              {(r.last_active_at !== undefined || r.last_read_at !== undefined) && <Fact k="Last used" v={dayOf(r.last_active_at || [r.last_read_at, r.last_write_at].filter(Boolean).map(String).sort().pop()) || "not recorded"} n={[dayOf(r.last_read_at) ? `read ${dayOf(r.last_read_at)}` : null, dayOf(r.last_write_at) ? `written ${dayOf(r.last_write_at)}` : null, dayOf(r.last_run_at) ? `run ${dayOf(r.last_run_at)}` : null].filter(Boolean).join(", ") || undefined} />}
              {(r.created || r.created_on) && <Fact k="Made" v={dayOf(r.created || r.created_on)} />}
              {num(r.dependents) != null && <Fact k="Built on it" v={fmtInt(num(r.dependents)!)} />}
              {total ? <Fact k="Its size" v={gb(total)} n={SIZE_PARTS.map((x) => [x.label, partGb(sz || r, x)] as const).filter(([, v]) => v != null).map(([l, v]) => `${l} ${v ? gb(v) : "0"}`).join(", ") || undefined} /> : null}
              {r.source_fqn && <Fact k="Of table" v={shortName(r.source_fqn)} n={r.is_stale ? "lost: it cannot be read any more" : undefined} />}
              {r.query_warehouse && <Fact k="Runs on" v={String(r.query_warehouse)} n={r.granted_roles ? `open to ${r.granted_roles}` : undefined} />}
            </div>
            {kind.key === "streamlit" ? <><h3 className="k-tk-h3">Who used it and what it ran</h3><AppUse key={cur.fqn} name={cur.fqn} p={p} /></>
              : kind.key === "notebook" ? <p className="k-sm k-mut">Who ran a notebook is not in this export; its owner, warehouse and access are above.</p> : <>
            <h3 className="k-tk-h3">Its use, its queries and what they cost <button type="button" className="k-textlink k-sm" onClick={() => openInAccessLog(p as unknown as ApPageProps, cur.fqn)}>By day, user and tool: Access log</button></h3>
            {kind.key === "table" ? <UsedBy key={cur.fqn} name={cur.fqn} p={p} /> : <ObjectActivity key={cur.fqn} name={cur.fqn} kind={kind.key} p={p} />}
            {p.activity ? <p className="k-sm"><button type="button" className="k-textlink" onClick={() => { HashState.set({ lt: cur.fqn, lc: null }); p.goTo({ tab: "obj-lineage", subtab: "explorer" }); }}>What feeds it and what it feeds: Lineage</button></p> : <>
              <h3 className="k-tk-h3">What feeds it and what it feeds</h3>
              <LineageOf p={p} name={cur.fqn} onPick={go} /></>}</>}
          </LookStory>
        </div>
      )}
    </SubTab>
  );
}
