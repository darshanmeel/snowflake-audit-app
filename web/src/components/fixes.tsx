// web/src/components/fixes.tsx -- fixes marked done (/api/fixes, kept on this machine): the Mark done button
// in an opened check, and the Fixes to track table on Cost > Before & after. Not offered when hosted.
import React from "react";
import { HOSTED, getJson } from "../api";
import { fmtDayShort, fmtInt, fmtMoney } from "../format";
import { getCheckLabel } from "./labels";
import { cellRefKind } from "./finding_detail";
import { resolveName } from "./names";
import type { Finding, Row } from "../types";

export interface Fix { id: string; check_id: string; title?: string; object?: string | null; object_column?: string | null; usd?: number | null; kind?: string | null; done_on: string; note?: string }

let fixes: Fix[] | null = null;
const subs = new Set<() => void>();
function reload() {
  getJson("/api/fixes").then((d: Row) => { fixes = d.fixes || []; subs.forEach((f) => f()); }).catch(() => { fixes = []; subs.forEach((f) => f()); });
}

export function useFixes(): Fix[] | null {
  const [, tick] = React.useReducer((x: number) => x + 1, 0);
  React.useEffect(() => { subs.add(tick); if (fixes === null && !HOSTED) reload(); return () => { subs.delete(tick); }; }, []);
  return fixes;
}

async function send(method: string, path: string, body?: unknown) {
  const res = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  reload();
}
export const unmarkFix = (id: string) => send("DELETE", `/api/fixes/${encodeURIComponent(id)}`);

const KIND: Record<string, string> = { waste: "possible waste", saving: "possible saving", saving_month: "saving a month", spend: "spend", spend_month: "storage a month" };

/** Mark the check's worst object fixed, on a date (today by default), with a note. */
export function MarkDone({ finding, asOf }: { finding: Finding; asOf?: string | null }) {
  const list = useFixes();
  const [form, setForm] = React.useState(false);
  const [on, setOn] = React.useState(() => new Date().toISOString().slice(0, 10));
  const [note, setNote] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  if (HOSTED) return null;
  const w = finding.affected && finding.affected.worst;
  const object = w ? String(w.name) : null;
  const mine = (list || []).filter((f) => f.check_id === finding.query_id && (f.object || null) === object);
  if (mine.length) {
    return <span className="fx-done">{`Fix marked done on ${fmtDayShort(mine[mine.length - 1].done_on)}`}{" · "}<button type="button" className="dr-link" onClick={() => unmarkFix(mine[mine.length - 1].id)}>Undo</button></span>;
  }
  const col = finding.affected ? finding.affected.column : null;
  const kind = col ? cellRefKind(col, "id") : null;
  const nm = object && kind ? resolveName(kind, null, object) : null;
  const label = nm && String(nm) !== object ? `${nm} (${object})` : object;
  if (!form) return <button type="button" className="dr-link" onClick={() => setForm(true)}>{label ? `Mark the fix on ${label} done` : "Mark fix done"}</button>;
  const save = () => {
    setErr(null);
    send("POST", "/api/fixes", {
      check_id: finding.query_id, title: getCheckLabel(finding.query_id, finding.title).title, object, object_column: finding.affected ? finding.affected.column : null,
      // Only the object's own $: the check's total would overstate what one fix is worth.
      usd: w && w.usd != null ? w.usd : null, kind: finding.money ? finding.money.kind : null, done_on: on, note,
    }).then(() => setForm(false)).catch((e: Error) => setErr(e.message));
  };
  return (
    <span className="fx-form">
      <label>Done on <input type="date" value={on} max={asOf || undefined} onChange={(e) => setOn(e.target.value)} /></label>
      <input type="text" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
      <button type="button" className="dr-link" onClick={save}>Save</button>
      <button type="button" className="dr-link" onClick={() => setForm(false)}>Cancel</button>
      {err && <span className="muted">{err}</span>}
    </span>
  );
}

/** Before & after: each fix marked done, with how many days of data there are after it. */
export function FixesToTrack({ days, onCompare }: { days: string[]; onCompare: (f: Fix) => void }) {
  const list = useFixes();
  if (HOSTED) return null;
  return (
    <div className="card fx-card">
      <div className="card-title">Fixes to track</div>
      <div className="pf-sub">Mark a fix done from an opened check. The days before it are set against the days after, on the same measure, once 7 days of data follow it.</div>
      {list === null ? <div className="muted">…</div> : !list.length ? (
        <div className="muted fx-empty">No fix is marked done yet, so there is nothing to compare.</div>
      ) : (
        <div className="pf-grid" role="table" style={{ ["--pf-cols" as any]: "minmax(200px, 2fr) minmax(90px, .7fr) minmax(130px, 1fr) minmax(150px, 1.2fr) 60px" } as React.CSSProperties}>
          <div className="pf-tr pf-th" role="row"><span>Fix</span><span>Marked done</span><span>At stake</span><span>Result</span><span /></div>
          {list.map((f) => {
            const after = days.filter((d) => d > f.done_on).length;
            return (
              <div key={f.id} className="pf-tr" role="row">
                <span data-label="Fix">{f.title || f.check_id}{f.object ? <span className="muted">{` · ${f.object}`}</span> : null}{f.note ? <span className="pf-bar-sub">{f.note}</span> : null}</span>
                <span data-label="Marked done">{fmtDayShort(f.done_on)}</span>
                <span data-label="At stake">{f.usd != null ? `${fmtMoney(Number(f.usd), 0)} ${KIND[String(f.kind)] || ""}` : "–"}</span>
                <span data-label="Result">{after < 7 ? `Too early: ${fmtInt(after)} day${after === 1 ? "" : "s"} of data after the fix` : <button type="button" className="pf-link" onClick={() => onCompare(f)}>Compare before and after →</button>}</span>
                <span><button type="button" className="dr-link" onClick={() => unmarkFix(f.id)} aria-label="Unmark this fix">Undo</button></span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
