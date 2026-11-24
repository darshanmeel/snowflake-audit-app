// web/src/components/frame_find.tsx -- Find, in the top bar: names first (from the export), then the menu's
// pages and the checks. Typing shows the first 7; Enter opens the marked one.
import React from "react";
import { getJson } from "../api";
import { fmtInt } from "../format";
import { openProfile } from "./profile";
import type { ProfileKind } from "./profile";
import { tagName } from "./shapes";
import { getCheckLabel } from "./labels";
import { homeForQuery } from "./tab_registry";
import { areaOfTopic, areasForRole } from "./frame_nav";
import type { Finding, GoToFn, Row } from "../types";

interface Hit { key: string; kind: string; name: string; note?: string; open: () => void }
const TOP = 7;

function Marked({ text, q }: { text: string; q: string }) {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  return i < 0 ? <>{text}</> : <>{text.slice(0, i)}<span className="k-hit">{text.slice(i, i + q.length)}</span>{text.slice(i + q.length)}</>;
}

export interface FindProps { windowDays: number; role: string; findings: Finding[] | null; goTo: GoToFn; still?: boolean; inputId?: string }

export function Find({ windowDays, role, findings, goTo, still, inputId }: FindProps) {
  const [q, setQ] = React.useState("");
  const [res, setRes] = React.useState<{ q: string; matches: Row[]; more: number; failed?: boolean } | null>(null);
  const [open, setOpen] = React.useState(false);
  const [cur, setCur] = React.useState(0);
  const box = React.useRef<HTMLDivElement>(null);
  const listId = React.useId();
  const s = q.trim();
  React.useEffect(() => {
    setCur(0);
    if (s.length < 2) { setRes(null); return undefined; }
    let gone = false;
    const t = setTimeout(() => {
      getJson("/api/profile/search", { q: s, window: windowDays })
        .then((d: Row) => { if (!gone) setRes({ q: s, matches: d.matches || [], more: d.more || 0 }); })
        .catch(() => { if (!gone) setRes({ q: s, matches: [], more: 0, failed: true }); });
    }, 200);
    return () => { gone = true; clearTimeout(t); };
  }, [s, windowDays]);
  React.useEffect(() => {
    const onDoc = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const low = s.toLowerCase(), ready = !!res && res.q === s;
  const names: Hit[] = ready ? res!.matches.map((m) => ({
    key: `${m.kind}|${m.id}`, kind: m.kind === "shape" ? "query" : m.kind === "tag" ? "query tag" : String(m.sub || "object"),
    name: m.kind === "tag" ? tagName(String(m.name)) : String(m.name), note: m.kind === "shape" || m.kind === "tag" ? String(m.sub || "") : undefined,
    open: () => openProfile(goTo, m.kind as ProfileKind, String(m.id)),
  })) : [];
  const pages: Hit[] = s.length < 2 ? [] : areasForRole(role).flatMap((a) => a.topics).filter((t) => t.label.toLowerCase().includes(low))
    .map((t) => ({ key: `page|${t.id}`, kind: "page", name: t.label, note: areaOfTopic(t.id).label, open: () => goTo({ tab: t.id }) }));
  const checks: Hit[] = s.length < 2 ? [] : (findings || []).map((f) => ({ f, title: getCheckLabel(f.query_id, f.title).title }))
    .filter((x) => x.title.toLowerCase().includes(low) || x.f.query_id.toLowerCase() === low)
    .map(({ f, title }) => ({ key: `check|${f.query_id}`, kind: "check", name: title, open: () => goTo({ ...homeForQuery(f), focusQueryId: f.query_id }) }));
  const all = [...names, ...pages, ...checks], hits = all.slice(0, TOP);
  const total = all.length + (ready ? res!.more : 0);
  const pick = (h: Hit) => { setOpen(false); setQ(""); h.open(); };
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setCur((c) => Math.min(hits.length - 1, c + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setCur((c) => Math.max(0, c - 1)); }
    // Names come first: Enter waits for them, so it never opens a page that a name is about to replace.
    else if (e.key === "Enter" && ready && hits[cur]) { e.preventDefault(); pick(hits[cur]); }
    else if (e.key === "Escape") { setOpen(false); e.currentTarget.blur(); }
  };
  const show = open && s.length >= 2;
  const says = !ready ? "Searching names…" : res!.failed ? "Names could not be read; pages and checks are searched."
    : !hits.length ? `Nothing in this export is named like “${s}”.`
      : total > hits.length ? `First ${fmtInt(hits.length)} of ${fmtInt(total)}: type more of the name.` : `${fmtInt(hits.length)} found.`;
  return (
    <div className={still ? "" : "k-find"} ref={box} role="search">
      {!still && <label htmlFor={inputId}>Find</label>}
      <input id={inputId} className="k-inp" type="search" autoComplete="off" value={q} style={still ? { width: "100%" } : undefined}
        placeholder="Warehouse, table, user, role, query tag" aria-label="Find a name, a page or a check"
        role="combobox" aria-expanded={show} aria-controls={listId} aria-activedescendant={show && hits[cur] ? `${listId}-${cur}` : undefined}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
      {!still && <span className="k-kbd" aria-hidden="true">/</span>}
      {show && (
        <div className={still ? "k-found k-still" : "k-found"}>
          <div id={listId} role="listbox" aria-label="Found">
            {hits.map((h, i) => (
              <button key={h.key} id={`${listId}-${i}`} type="button" role="option" aria-selected={i === cur} tabIndex={-1} onClick={() => pick(h)}>
                <span className="k-xs k-mut k-ell">{h.kind}</span>
                <span className="k-ob k-ell" title={h.name}><Marked text={h.name} q={s} /></span>
                <span className="k-xs k-mut k-ell">{h.note}</span>
              </button>
            ))}
          </div>
          <p className="k-xs k-mut" role="status">{says}</p>
        </div>
      )}
    </div>
  );
}
