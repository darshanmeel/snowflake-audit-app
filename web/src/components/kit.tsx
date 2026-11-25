// web/src/components/kit.tsx -- the design system's parts in React (styles: styles/css/kit.css): chips,
// kinds, status, names, states and the action row. Each writes the kit's own classes and nothing else.
import React from "react";
import { fmtInt, plainText } from "../format";

import { openProfile } from "./profile";
import type { ProfileKind } from "./profile";
import type { GoToFn } from "../types";

export function Btn({ primary, small, on, children, ...rest }: { primary?: boolean; small?: boolean; on?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...rest} className={["k-btn", primary && "k-p", small && "k-sm2", on && "k-on"].filter(Boolean).join(" ")}>{children}</button>;
}

// ─────────── Kinds: three words for money, two marks that are not money.
export type KindKey = "save" | "cut" | "ask" | "deadline" | "risk";
export const KIND_WORD: Record<KindKey, string> = { save: "save", cut: "stop waste", ask: "ask / decide", deadline: "deadline", risk: "risk" };
export const KIND_SAYS: Record<KindKey, string> = {
  save: "a change cuts this", cut: "paid, with nothing run for it", ask: "spend to explain or a limit to set, not a saving",
  deadline: "stops or is lost on a date", risk: "data, readers or access, not money",
};
export const NOT_ADDED = "Kinds are not added: the same money can be in two rows.";

/** The kind of a check's money (app/core/finding_columns.py); null for a figure that is context only. */
export function kindOfMoney(kind: string | null | undefined): KindKey | null {
  switch (kind) {
    case "saving": case "saving_month": return "save";
    case "waste": return "cut";
    case "spend": case "spend_month": case "change": case "gap": case "balance": return "ask";
    default: return null;
  }
}
export const Kind = ({ kind }: { kind: KindKey }) => <span className={`k-kc k-${kind}`} title={KIND_SAYS[kind]}>{KIND_WORD[kind]}</span>;

export function KindLegend({ kinds }: { kinds: KindKey[] }) {
  const seen = (Object.keys(KIND_WORD) as KindKey[]).filter((k) => kinds.includes(k));
  const money = seen.filter((k) => k !== "deadline" && k !== "risk").length;
  return (
    <div className="k-klegend">
      {seen.map((k) => <span key={k}><Kind kind={k} /> {KIND_SAYS[k]}</span>)}
      {money > 1 && <span>{NOT_ADDED}</span>}
    </div>
  );
}

// ─────────── Status, gaps, basis, trust, scope
const STATUS: Record<string, [string, string]> = {
  CRITICAL: ["crit", "Critical"], WARN: ["warn", "Warning"], OK: ["ok", "OK"], NOT_ASSESSED: ["na", "Not assessed"], ERROR: ["na", "Failed"],
  INVENTORY: ["ref", "Reference"], RANKED: ["ref", "Ranked"],
};
export function Status({ band, word }: { band: string; word?: string }) {
  const [cls, text] = STATUS[band] || ["na", band];
  return <span className={`k-st k-${cls}`}>{word || text}</span>;
}
/** What no check knows: "not recorded", "not mapped", "no price". Never a blank. */
export const Gap = ({ children = "not recorded", why }: { children?: React.ReactNode; why?: string }) => <span className="k-chip" title={why}>{children}</span>;
export const Basis = ({ children }: { children: React.ReactNode }) => <span className="k-chip k-s">{children}</span>;
export const Trust = ({ part, children }: { part?: boolean; children: React.ReactNode }) => <span className={part ? "k-trust k-part" : "k-trust"}>{children}</span>;
export const Scope = ({ org, children }: { org?: boolean; children: React.ReactNode }) => <span className={org ? "k-scope k-org" : "k-scope"}>{children}</span>;
export const FromTo = ({ from, to }: { from: React.ReactNode; to: React.ReactNode }) => <span className="k-ft">{from} <i>to</i> <b>{to}</b></span>;
export const Term = ({ children, says }: { children: React.ReactNode; says: string }) => <span className="k-term" tabIndex={0} data-tip={says}>{children}</span>;

/** USERS.TYPE as people read it; an unset type is said, never guessed from the name. */
export function userKind(type: string | null | undefined, name?: string | null): string {
  if (String(name || "").toUpperCase() === "SYSTEM") return "Snowflake";
  const t = String(type || "").toUpperCase();
  if (t === "PERSON") return "person";
  if (t === "SERVICE" || t === "LEGACY_SERVICE") return "service";
  return "kind not recorded";
}
export function UserName({ name, type, plain }: { name: string; type?: string | null; plain?: boolean }) {
  const k = userKind(type, name);
  return <>{plain ? <span className="k-ob">{name}</span> : <ObjectLink kind="user" name={name} />} <span className={`k-uk k-${k.split(" ")[0]}`}>{k}</span></>;
}

// ─────────── Object link: opens the object's page when it has one; a name without a page is plain text.
const PROFILE_OF: Record<string, ProfileKind> = {
  table: "table", view: "table", "dynamic table": "table", "external table": "table", "iceberg table": "table", "materialized view": "table",
  stage: "object", pipe: "object", stream: "object", procedure: "object", function: "object", "streamlit app": "object", notebook: "object",
  object: "object", query: "shape", tag: "tag", warehouse: "warehouse", task: "task", database: "database", user: "user", role: "role",
};
/** `id` is the full name (database.schema.name) or the key; the short name alone never opens a page. */
export function ObjectLink({ kind, id, name, gone, goTo }: { kind: string; id?: string | null; name: string; gone?: boolean; goTo?: GoToFn | null }) {
  const full = id || name;
  if (gone) return <span className="k-ob k-gone" title={`${full}: dropped`}>{name}</span>;
  const p = PROFILE_OF[kind];
  // A warehouse, user or role opens by its name.
  if (!id && ["warehouse", "user", "role"].includes(kind) && /^[^(\s–][^(]*$/.test(name) && name.toUpperCase() !== "SYSTEM" && !name.startsWith("not ")) id = name;
  if (!p || !id) return <span className="k-ob" title={full}>{name}</span>;
  return <button type="button" className="k-ob" title={full} onClick={(e) => { e.stopPropagation(); openProfile(goTo, p, id); }}>{name}</button>;
}

// ─────────── Headings
export function Take({ title, of, go, level = 2 }: { title: React.ReactNode; of?: React.ReactNode; go?: React.ReactNode; level?: 2 | 3 }) {
  const H = level === 2 ? "h2" : "h3";
  return <div className="k-take"><div><H>{title}</H>{of && <p className="k-of">{of}</p>}</div>{go && <div className="k-go">{go}</div>}</div>;
}
export function Sec({ title, of, go, children }: { title: React.ReactNode; of?: React.ReactNode; go?: React.ReactNode; children?: React.ReactNode }) {
  return <section className="k-sec"><div className="k-h"><h2>{title}</h2>{of && <span className="k-of">{of}</span>}{go && <span className="k-go">{go}</span>}</div>{children}</section>;
}

// ─────────── States: what happened, one line, what to do next.
export type StateTone = "good" | "warn" | "error" | "plain";
const TONE: Record<StateTone, string> = { good: " k-g", warn: " k-w", error: " k-e", plain: "" };
export function State({ tone = "plain", title, children, acts }: { tone?: StateTone; title: React.ReactNode; children?: React.ReactNode; acts?: React.ReactNode }) {
  return (
    <div className={`k-state${TONE[tone]}`}>
      <h3>{title}</h3>
      {children && <div className="k-sm">{children}</div>}
      {acts && <div className="k-acts">{acts}</div>}
    </div>
  );
}
/** Rows still loading: the table's own columns, drawn as bars. */
export function LoadingRows({ columns = "26px 1fr 80px 70px", rows = 3, label = "Loading" }: { columns?: string; rows?: number; label?: string }) {
  const n = columns.trim().split(/\s+(?![^(]*\))/).length;
  return (
    <div aria-busy="true" style={{ borderTop: "1px solid var(--ink)" }}>
      <span className="k-sr">{label}</span>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} style={{ display: "grid", gridTemplateColumns: columns, gap: 16, alignItems: "center", height: 42, borderBottom: "1px solid var(--line)" }}>
          {Array.from({ length: n }, (_x, c) => <span key={c} className="k-sk" style={{ width: c === 1 ? `${82 - ((r * 18) % 30)}%` : "100%" }} />)}
        </div>
      ))}
    </div>
  );
}
const LOAD_SHAPE = [40, 42, 55, 52, 58, 62, 70, 50, 48, 66, 72, 60, 58, 60, 44, 64, 58, 66, 62, 70, 58, 48, 72, 66, 68, 64, 66, 60, 48, 50];
/** A day chart still loading: it keeps its axis. */
export function LoadingBars({ days = 30, label = "Loading" }: { days?: number; label?: string }) {
  return (
    <div aria-busy="true">
      <span className="k-sr">{label}</span>
      <div className="k-loadbars" aria-hidden="true">{Array.from({ length: days }, (_, i) => <i key={i} style={{ height: LOAD_SHAPE[i % LOAD_SHAPE.length] }} />)}</div>
    </div>
  );
}

// ─────────── Paging
/** Pages from the server: where one is, and the pages near it. */
export function Pager({ total, size, page, onPage }: { total: number; size: number; page: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  const at = Math.min(page, pages - 1);
  const first = Math.max(0, Math.min(at - 1, pages - 3));
  const near = Array.from({ length: Math.min(3, pages) }, (_, i) => first + i);
  return (
    <div className="k-pg" style={{ padding: "6px 0 0" }}>
      <span>{total ? `${fmtInt(at * size + 1)} to ${fmtInt(Math.min(total, (at + 1) * size))} of ${fmtInt(total)}` : "0 rows"}</span>
      <div>
        <Btn small disabled={at === 0} onClick={() => onPage(at - 1)}>Previous</Btn>
        {near.map((p) => <Btn key={p} small on={p === at} aria-current={p === at ? "page" : undefined} onClick={() => onPage(p)}>{fmtInt(p + 1)}</Btn>)}
        {near[near.length - 1] < pages - 1 && <span>{`… ${fmtInt(pages)}`}</span>}
        <Btn small disabled={at === pages - 1} onClick={() => onPage(at + 1)}>Next</Btn>
      </div>
    </div>
  );
}

// ─────────── The action row: what to do · why · worth or at stake · kind · effort · steps.
export interface Action {
  key: string;
  group?: string;
  do: React.ReactNode;
  /** The evidence in one line: a size, a rate, a count or a 30-day strip. A row without it is not an action. */
  why: React.ReactNode;
  amount: React.ReactNode;
  basis?: React.ReactNode;
  kind: KindKey;
  effort?: string | null;
  /** What the fix changes, as the check tags it; shown when no effort is recorded. */
  change?: string | null;
  steps: React.ReactNode[];
  sql?: string | null;
  never?: React.ReactNode;
  proof?: React.ReactNode;
  acts?: React.ReactNode;
  done?: boolean;
}

export function ActionRow({ n, a, name }: { n: number; a: Action; name: string }) {
  const [copied, setCopied] = React.useState(false);
  const copy = () => { if (navigator.clipboard && a.sql) navigator.clipboard.writeText(a.sql).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }).catch(() => {}); };
  return (
    <details className={a.done ? "k-win k-done" : "k-win"} {...{ name }}>
      <summary>
        <span className="k-rk">{n}</span>
        <span className="k-do">{a.do}</span>
        <span className="k-wy">{typeof a.why === "string" ? plainText(a.why) : a.why}</span>
        <span className="k-ga">{a.amount}{a.basis && <small>{a.basis}</small>}</span>
        <span className="k-ki"><Kind kind={a.kind} /></span>
        <span className="k-sm k-ef">{a.effort ? `Effort ${a.effort}` : a.change ? <span title="From the check; no time is recorded for this fix">{a.change}</span> : <Gap why="No effort is recorded for this fix">effort not set</Gap>}</span>
        <span className="k-op" />
      </summary>
      <div className="k-fix">
        <div>
          <ol className="k-steps">{a.steps.map((s, i) => <li key={i}><span>{s}</span></li>)}</ol>
          {a.sql && <code className="k-sql">{a.sql}</code>}
          {a.never && <p className="k-never">{a.never}</p>}
          {(a.sql || a.acts) && <div className="k-acts">{a.sql && <Btn primary onClick={copy}>{copied ? "Copied" : "Copy SQL"}</Btn>}{a.acts}</div>}
        </div>
        <div>{a.proof}</div>
      </div>
    </details>
  );
}

/** At most `top` rows, in the order the caller's rule gives; `rule` prints that rule above the list. */
export function ActionList({ actions, rule, go, worth = "Worth", top = 5, groups, empty, dataTo }: {
  actions: Action[]; rule: string; go?: React.ReactNode; worth?: "Worth" | "At stake" | "Waited"; top?: number;
  /** What a group's amounts are counted in, beside its name. */
  groups?: Record<string, string>;
  empty?: React.ReactNode; dataTo?: string | null;
}) {
  const name = React.useId();
  if (!actions.length) return <State tone="good" title="Nothing to do here">{empty || (dataTo ? `No rule fired on the data to ${dataTo}.` : "No rule fired.")}</State>;
  const shown = actions.slice(0, top);
  return (
    <div>
      <div className="k-rule k-top" title={`Order: ${rule}`}><span>{shown.filter((a) => a.kind !== "deadline" && a.kind !== "risk").length > 1 ? "Not added up" : ""}</span>{go && <span className="k-go">{go}</span>}</div>
      <div className="k-wins k-w7">
        <div className="k-wh"><span /><span>What to do</span><span>Why</span><span className="k-r">{worth}</span><span>Kind</span><span /><span /></div>
        {shown.map((a, i) => (
          <React.Fragment key={a.key}>
            {a.group && (i === 0 || shown[i - 1].group !== a.group) && <div className="k-wg"><b>{a.group}</b>{groups && groups[a.group]}</div>}
            <ActionRow n={i + 1} a={a} name={name} />
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}
