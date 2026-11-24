// web/src/screens/obj_look.tsx -- Find > Look at one object: pick a kind, then one of its objects, for what it is, its use and its links.
import React from "react";
import { Api } from "../api";
import { fmtDayShort, fmtInt } from "../format";
import { LoadingRows } from "../components/kit";
import { openProfile } from "../components/profile";
import type { ProfileKind } from "../components/profile";
import { Fact, Gone } from "./cost_kit";
import { LineageOf } from "./lin_look";
import { UsedBy } from "./obj_use";
import { LookList, LookStory, Seg } from "./look_parts";
import { SubTab, gb, shortName } from "./topic_kit";
import { SIZE_PARTS, partGb, sizeKey, useTableSizes } from "./table_size";
import { num } from "./today_data";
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

export function ObjectLook(p: ScreenProps) {
  const [key, setKey] = React.useState("table"), [q, setQ] = React.useState(""), [picked, setPicked] = React.useState("");
  const kind = KINDS.find((k) => k.key === key)!, o = useObjects(kind, q.trim(), p);
  const cur = o.rows.find((x) => x.fqn === picked) || o.rows[0], r: Row = (cur && cur.row) || {};
  const sizes = useTableSizes(cur && kind.key === "table" ? [cur.fqn] : [], p.filters, p.findingsById), sz = cur ? sizes.map.get(sizeKey(cur.fqn)) : undefined;
  const total = sz ? num(sz.storage_gb) : num(r.storage_gb), owner = r.object_owner || r.table_owner || r.app_owner || r.stream_owner || null;
  const go = (n: string) => openProfile(p.goTo, "table", n);
  return (
    <SubTab p={p} title={o.loading ? "…" : cur ? `${kind.label}: ${shortName(cur.fqn)}` : `${kind.label}: none to show`}>
      <div className="k-lookbar">
        <Seg label="Kind" value={key} onPick={(k) => { setKey(k); setPicked(""); }} options={KINDS.map((k) => [k.key, k.label] as [string, string])} />
        <input className="k-inp" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Part of the name`} aria-label={`Find in ${kind.label.toLowerCase()}`} />
      </div>
      {!o.present ? <Gone title={`${kind.label} are not shown`} why="the check that lists them is not in this export" /> : o.loading ? <LoadingRows rows={8} /> : !cur ? <p className="k-sm k-mut k-none">{o.why || (q ? "No name like that." : `This export lists none. The role that made it may not see them.`)}</p> : (
        <div className="k-look">
          <LookList label={kind.label} value={cur.fqn} onPick={setPicked} groups={[{ title: q ? "Found" : kind.label, unit: o.total > o.rows.length ? `first ${fmtInt(o.rows.length)}, type to find more` : fmtInt(o.rows.length), n: 20, rows: o.rows.map((x) => ({ key: x.fqn, name: shortName(x.fqn), note: [x.fqn.split(".").slice(0, -1).join("."), x.note].filter(Boolean).join(", ") })) }]} />
          <LookStory title={shortName(cur.fqn)} sub={[cur.fqn.split(".").slice(0, -1).join("."), owner ? `owner role ${owner}` : null].filter(Boolean).join(", ")} acts={<button type="button" className="k-btn k-p" onClick={() => openProfile(p.goTo, kind.opens, cur.fqn)}>Full story</button>}>
            <div className="k-facts">
              {(r.last_active_at !== undefined || r.last_read_at !== undefined) && <Fact k="Last used" v={dayOf(r.last_active_at || [r.last_read_at, r.last_write_at].filter(Boolean).map(String).sort().pop()) || "not recorded"} n={[dayOf(r.last_read_at) ? `read ${dayOf(r.last_read_at)}` : null, dayOf(r.last_write_at) ? `written ${dayOf(r.last_write_at)}` : null, dayOf(r.last_run_at) ? `run ${dayOf(r.last_run_at)}` : null].filter(Boolean).join(", ") || undefined} />}
              {(r.created || r.created_on) && <Fact k="Made" v={dayOf(r.created || r.created_on)} />}
              {num(r.dependents) != null && <Fact k="Built on it" v={fmtInt(num(r.dependents)!)} />}
              {total ? <Fact k="Its size" v={gb(total)} n={SIZE_PARTS.map((x) => [x.label, partGb(sz || r, x)] as const).filter(([, v]) => v != null).map(([l, v]) => `${l} ${v ? gb(v) : "0"}`).join(", ") || undefined} /> : null}
              {r.source_fqn && <Fact k="Of table" v={shortName(r.source_fqn)} n={r.is_stale ? "lost: it cannot be read any more" : undefined} />}
              {r.query_warehouse && <Fact k="Runs on" v={String(r.query_warehouse)} n={r.granted_roles ? `open to ${r.granted_roles}` : undefined} />}
            </div>
            <h3 className="k-tk-h3">What feeds it and what it feeds</h3>
            <LineageOf p={p} name={cur.fqn} onPick={go} />
            <h3 className="k-tk-h3">Who uses it, with what, and what it costs</h3>
            <UsedBy key={cur.fqn} name={cur.fqn} p={p} />
          </LookStory>
        </div>
      )}
    </SubTab>
  );
}
