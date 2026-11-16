// "Run in Snowflake": the read-only SQL behind a screen, ready to paste into a worksheet, ending at
// the export date, today, or a picked day. The app itself never runs it.
import React from "react";
import { createPortal } from "react-dom";
import { Api } from "../api";
import { getCheckLabel } from "./labels";

type Mode = "export" | "now" | "pick";
type Sql = { phase: string; text: string; steps: number; daysNow: number | null; error: string | null };

const DAYS = [7, 30, 90, 365];
// the viewer's own calendar day, not UTC
const todayIso = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

// No import from guide.tsx: it imports primitives.tsx, which draws this button.
function copyText(text: string, done: () => void) {
  const clip = window.navigator && window.navigator.clipboard;
  const fallback = () => {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); done(); } catch (e) { /* nothing more to try */ } finally { document.body.removeChild(ta); }
  };
  if (clip && clip.writeText) clip.writeText(text).then(done).catch(fallback);
  else fallback();
}

// `pageDays` is the page's window, so "At the export" matches what the page shows.
export function RunInSnowflakePanel({ ids, title, pageDays, onClose }: { ids: string[]; title?: string; pageDays?: number; onClose: () => void }) {
  const [id, setId] = React.useState(ids[0]);
  const [mode, setMode] = React.useState<Mode>("export");
  const [end, setEnd] = React.useState(todayIso());
  // null: the check's own window (the page's, or its own look-back) until a days back is picked
  const [days, setDays] = React.useState<number | null>(null);
  const [sql, setSql] = React.useState<Sql>({ phase: "loading", text: "", steps: 1, daysNow: null, error: null });
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    // capture and stop, so one Escape closes only this panel and not the check drawer under it
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  React.useEffect(() => {
    let live = true;
    setSql((s) => ({ ...s, phase: "loading" }));
    const opts = mode === "now" ? { live: true } : mode === "pick" ? { end, days: days ?? undefined } : {};
    Api.guideSql(id, { ...opts, window: pageDays })
      .then((d) => {
        if (!live) return;
        const all = [d.session, ...(d.pre || []), d.sql].filter(Boolean).map((s: string) => `${String(s).trim()};`);
        setSql({ phase: "ready", text: all.join("\n\n"), steps: all.length, daysNow: d.days_param ? Number(d.params[d.days_param]) : null, error: null });
      })
      .catch((e) => live && setSql({ phase: "error", text: "", steps: 1, daysNow: null, error: e.message || String(e) }));
    return () => { live = false; };
  }, [id, mode, end, days, pageDays]);

  const copy = () => copyText(sql.text, () => { setCopied(true); setTimeout(() => setCopied(false), 1200); });
  const label = (q: string) => getCheckLabel(q).title;
  const shownDays = days ?? sql.daysNow;
  const dayChoices = shownDays != null && !DAYS.includes(shownDays) ? [...DAYS, shownDays].sort((a, b) => a - b) : DAYS;
  const oldPick = mode === "pick" && (Date.now() - new Date(end).getTime()) / 86400000 + (shownDays ?? 0) > 365;

  return (
    <React.Fragment>
      <div className="jrp-backdrop" onClick={onClose}></div>
      <div className="jrp-panel ris-panel" role="dialog" aria-modal="true" aria-label="Run in Snowflake">
        <div className="jrp-head">
          <div className="jrp-head-row">
            <h2 className="jrp-title">Run in Snowflake</h2>
            <button type="button" className="jrp-close" title="Close" onClick={onClose}>{"✕"}</button>
          </div>
          {title && <div className="jrp-sub">{title}</div>}
        </div>
        <div className="jrp-body ris-body">
          <div className="ris-intro">
            <p>The audit's own read-only queries for this screen. Paste one into a Snowsight worksheet to see the answer for another day or a longer window than the export.</p>
            <ul>
              <li>Use a role that can read <code>SNOWFLAKE.ACCOUNT_USAGE</code>, such as the audit role.</li>
              <li>A query that starts with <code>SHOW</code> has steps: run them all at once (Run all), in order. The last step reads the <code>SHOW</code> results with <code>RESULT_SCAN</code>.</li>
              <li>The views lag up to several hours (organization billing up to 3 days) and keep 365 days. A window that starts earlier returns fewer rows, with no error.</li>
              <li>The answer comes back as rows, not as the page's charts. Dollars use the prices in this export.</li>
            </ul>
            <p className="muted gd-small">The first statement sets the worksheet to UTC, the page's days, and to the audit's query tag, so the run counts as the audit's own cost.</p>
          </div>
          {ids.length > 1 && (
            <label className="ris-field">
              <span>{`Query (${ids.length} on this screen)`}</span>
              <select value={id} onChange={(e) => setId(e.target.value)}>
                {ids.map((q) => <option key={q} value={q}>{label(q)}</option>)}
              </select>
            </label>
          )}
          <div className="ris-field">
            <span>Window ends</span>
            <div className="cx-seg" role="group" aria-label="Window ends">
              {([["export", "At the export"], ["now", "Today"], ["pick", "On a day"]] as [Mode, string][]).map(([m, w]) => (
                <button key={m} type="button" className={mode === m ? "on" : ""} aria-pressed={mode === m} onClick={() => setMode(m)}>{w}</button>
              ))}
            </div>
          </div>
          {mode === "pick" && (
            <div className="ris-row">
              <label className="ris-field"><span>End day</span>
                <input type="date" value={end} max={todayIso()} onChange={(e) => e.target.value && setEnd(e.target.value)} />
              </label>
              <label className="ris-field"><span>Days back</span>
                <select value={shownDays ?? ""} onChange={(e) => setDays(Number(e.target.value))} disabled={sql.phase === "ready" && sql.daysNow == null}>
                  {shownDays == null && <option value="">–</option>}
                  {dayChoices.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </label>
            </div>
          )}
          {mode === "now" && <p className="muted gd-small">Today is partial: the latest hours are not in the views yet.</p>}
          {oldPick && <p className="muted gd-small">This window starts more than 365 days ago, so the oldest days come back empty.</p>}
          {mode === "pick" && sql.phase === "ready" && sql.daysNow == null && <p className="muted gd-small">Days back does not apply here: this query has no window, or a fixed look-back of its own.</p>}
          {sql.phase === "loading" && <p className="muted">…</p>}
          {sql.phase === "error" && <p className="muted gd-small">{`The SQL for this check is not available: ${sql.error}`}</p>}
          {sql.phase === "ready" && (
            <div>
              <div className="ris-copy">
                <span className="muted gd-small">{sql.steps > 1 ? `${sql.steps} statements, run all in order` : "1 statement"}</span>
                <button type="button" className="ck-link" onClick={copy}>{copied ? "Copied" : "Copy SQL"}</button>
              </div>
              <pre className="mono gd-small ris-sql">{sql.text}</pre>
            </div>
          )}
        </div>
      </div>
    </React.Fragment>
  );
}

export function RunInSnowflakeButton({ ids, title, pageDays }: { ids: string[]; title?: string; pageDays?: number }) {
  const [open, setOpen] = React.useState(false);
  const close = React.useCallback(() => setOpen(false), []);
  if (!ids.length) return null;
  return (
    <React.Fragment>
      <button type="button" className="ris-btn" onClick={() => setOpen(true)} title="The read-only SQL behind this screen, to run in a Snowflake worksheet">
        Run in Snowflake
      </button>
      {/* on the page body, so the check drawer's stacking never puts the top bar over it */}
      {open && createPortal(<RunInSnowflakePanel ids={ids} title={title} pageDays={pageDays} onClose={close} />, document.body)}
    </React.Fragment>
  );
}
