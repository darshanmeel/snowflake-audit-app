// web/src/screens/look_parts.tsx -- "look one up": the list on the left, the story of the marked name on the right.
import React from "react";
import { getJson } from "../api";
import { fmtInt } from "../format";
import type { Row } from "../types";
import "./look.css";

export interface LookRow { key: string; name: string; value?: React.ReactNode; note?: React.ReactNode }
/** `n` rows are drawn before "other M". */
export interface LookGroup { title: string; unit?: string; rows: LookRow[]; n?: number }

export function LookList({ groups, value, onPick, label }: { groups: LookGroup[]; value: string; onPick: (key: string) => void; label: string }) {
  const [more, setMore] = React.useState<Record<string, number>>({});
  return (
    <nav className="k-list" aria-label={label}>
      {groups.filter((g) => g.rows.length).map((g) => {
        const n = more[g.title] || g.n || 5, rest = g.rows.length - n;
        return (
          <div key={g.title}>
            <div className="k-lk"><span>{g.title}</span><small>{g.unit}</small></div>
            {g.rows.slice(0, n).map((r) => (
              <button key={r.key} type="button" className="k-li" title={r.key} aria-current={r.key === value ? "true" : undefined} onClick={() => onPick(r.key)}>
                <b>{r.name}</b><span className="k-ga">{r.value}</span>{r.note && <small>{r.note}</small>}
              </button>
            ))}
            {rest > 0 && <button type="button" className="k-textlink" style={{ padding: "6px 0" }} onClick={() => setMore((m) => ({ ...m, [g.title]: n + 25 }))}>{`other ${fmtInt(rest)}`}</button>}
          </div>
        );
      })}
    </nav>
  );
}

export function LookStory({ title, sub, acts, children }: { title: React.ReactNode; sub?: React.ReactNode; acts?: React.ReactNode; children?: React.ReactNode }) {
  return <section className="k-story"><div className="k-sh"><div><h2>{title}</h2>{sub && <p>{sub}</p>}</div>{acts}</div><div className="k-sb">{children}</div></section>;
}

/** A name box with the first names that match; Enter takes the first one. */
export function LookFind({ names, onPick, label }: { names: { key: string; name?: string; note?: string }[]; onPick: (key: string) => void; label: string }) {
  const [q, setQ] = React.useState(""), t = q.trim().toUpperCase(), text = (x: { key: string; name?: string }) => x.name || x.key;
  const hits = t ? names.filter((x) => text(x).toUpperCase().includes(t)).sort((a, b) => Number(text(b).toUpperCase() === t) - Number(text(a).toUpperCase() === t)).slice(0, 12) : [];
  const take = (k: string) => { setQ(""); onPick(k); };
  return (
    <div className="ax-pick">
      <input className="k-inp" type="search" autoComplete="off" value={q} placeholder={label} aria-label={label} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && hits[0]) take(hits[0].key); }} />
      {hits.length > 0 && <div className="cx-pick-list" role="listbox" aria-label={label}>{hits.map((h) => <button key={h.key} type="button" role="option" aria-selected={false} onClick={() => take(h.key)}>{text(h)}{h.note && <span className="k-xs k-mut">{` ${h.note}`}</span>}</button>)}</div>}
      {t && !hits.length && <span className="k-xs k-mut">No name like that here.</span>}
    </div>
  );
}
export function Seg<T extends string>({ value, options, onPick, label }: { value: T; options: [T, string][]; onPick: (v: T) => void; label: string }) {
  return <div className="k-seg" role="group" aria-label={label}>{options.map(([k, t]) => <button key={k} type="button" aria-pressed={k === value} onClick={() => onPick(k)}>{t}</button>)}</div>;
}

/** The same box over every object name of the export, searched on the server. */
export function LookSearch({ windowDays, onPick, label }: { windowDays: number; onPick: (fqn: string) => void; label: string }) {
  const [q, setQ] = React.useState(""), [hits, setHits] = React.useState<Row[] | null>(null), s = q.trim();
  React.useEffect(() => {
    setHits(null);
    if (s.length < 2) return undefined;
    let gone = false;
    const t = setTimeout(() => { getJson("/api/profile/search", { q: s, window: windowDays }).then((d: Row) => { if (!gone) setHits((d.matches || []).filter((m: Row) => m.kind === "table" || m.kind === "object")); }).catch(() => { if (!gone) setHits([]); }); }, 200);
    return () => { gone = true; clearTimeout(t); };
  }, [s, windowDays]);
  const take = (id: string) => { setQ(""); onPick(id); };
  return (
    <div className="ax-pick">
      <input className="k-inp" type="search" autoComplete="off" value={q} placeholder={label} aria-label={label} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && hits && hits[0]) take(String(hits[0].id)); }} />
      {hits && hits.length > 0 && <div className="cx-pick-list" role="listbox" aria-label={label}>{hits.slice(0, 12).map((h) => <button key={String(h.id)} type="button" role="option" aria-selected={false} onClick={() => take(String(h.id))}>{String(h.name)}<span className="k-xs k-mut">{` ${h.sub || ""}`}</span></button>)}</div>}
      {s.length >= 2 && hits && !hits.length && <span className="k-xs k-mut">No object by that name.</span>}
    </div>
  );
}
