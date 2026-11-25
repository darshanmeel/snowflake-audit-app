// web/src/screens/cost_kit.tsx -- parts the cost screens share: the band (headline and facts), a fact, "–" with its
// reason, the check list of a topic, a check link and money with its kind. Nothing here fetches or adds a total.
import React from "react";
import { createPortal } from "react-dom";
import { BandSlot } from "../components/frame_band";
import { InJoin } from "./merge_parts";
import { fmtInt, fmtMoney } from "../format";
import { DrawerBus } from "../components/drawer";
import { ChecksList } from "../components/checks_list";
import { PageIntro } from "../components/primitives";
import { Basis, Kind, Scope, State } from "../components/kit";
import type { KindKey } from "../components/kit";
import type { Headline } from "./headline";
import type { Figure, Src } from "./totals";
import type { ScreenProps } from "./registry";
import type { Finding } from "../types";
import "./cost.css";

export const HeadlineText = ({ h }: { h: Headline }) => <>{h.parts.map((x, i) => (x.b ? <b key={i}>{x.t}</b> : <React.Fragment key={i}>{x.t}</React.Fragment>))}</>;

/** The band: the headline (44 px where it fits in two lines) or, on a sub-tab, its takeaway, and on the main tab at most three facts. */
export function Band({ h, text, facts, sub }: { h?: Headline | null; text?: React.ReactNode; facts?: React.ReactNode; sub?: string | null }) {
  const slot = React.useContext(BandSlot), inJoin = React.useContext(InJoin);
  if (inJoin) return <div className="k-take"><div><h2>{h ? <HeadlineText h={h} /> : text}</h2></div></div>;
  const len = h ? h.parts.reduce((a, x) => a + x.t.length, 0) : typeof text === "string" ? text.length : 0;
  if (!slot) return <PageIntro verdict={h ? <HeadlineText h={h} /> : text} snapshot={sub || undefined} action={facts ? <div className="k-facts k-bandx">{facts}</div> : undefined} />;
  return createPortal(
    <>
      <h1 className={!h || len > 84 ? "k-m" : undefined}>{h ? <HeadlineText h={h} /> : text}</h1>
      {sub && <p className="k-sub">{sub}</p>}
      {facts && <div className="k-facts k-bandx">{facts}</div>}
    </>, slot);
}
export function Fact({ k, v, n, scope, onClick }: { k: React.ReactNode; v: React.ReactNode; n?: React.ReactNode; scope?: "acct" | "org"; onClick?: () => void }) {
  const body = (
    <>
      <span className="k-k">{k}{scope && <> <Scope org={scope === "org"}>{scope === "org" ? "Whole organization" : "This account"}</Scope></>}</span>
      <span className="k-v">{v}</span>{n && <span className="k-n">{n}</span>}
    </>
  );
  return onClick ? <button type="button" className="k-fact k-factbtn" onClick={onClick}>{body}</button> : <div className="k-fact">{body}</div>;
}

/** A figure that is not there: "–" and why. */
export const Dash = ({ why }: { why?: string | null }) => <><span>–</span>{why ? <span className="k-xs k-mut">{` ${why}`}</span> : null}</>;
export const money = (v: number | null | undefined, why?: string | null): React.ReactNode => (v == null ? <Dash why={why} /> : fmtMoney(v, Math.abs(v) < 10 && v !== 0 ? 2 : 0));
export const moneyOf = (f: Figure): React.ReactNode => (f.loading ? "…" : money(f.value, f.why));
export const signed = (v: number) => `${v >= 0 ? "+" : "−"}${fmtMoney(Math.abs(v), Math.abs(v) < 10 ? 2 : 0)}`;
export const share = (v: number) => (v > 0 && v < 0.1 ? "<0.1%" : `${v < 10 ? v.toFixed(1) : Math.round(v)}%`);
export const days = (v: number) => (Math.abs(v) < 10 ? v.toFixed(1) : fmtInt(Math.round(v)));

/** An amount, its kind and what it counts. */
export function Amount({ v, kind, basis, why }: { v: number | null; kind: KindKey; basis: string; why?: string | null }) {
  return <span><b className="k-num">{money(v, why)}</b> <Kind kind={kind} /> <Basis>{basis}</Basis></span>;
}

/** A check's page opens in full over this one. */
export const CheckLink = ({ id, children, col, val, label }: { id: string; children: React.ReactNode; col?: string; val?: string; label?: string }) =>
  <button type="button" className="k-textlink" onClick={() => DrawerBus.open({ id, col, val, label } as any)}>{children}</button>;

/** "n of m rows" when the screen holds a cut list, or "cut at N by the export": no total comes from it. */
export const CutNote = ({ s }: { s: Src }) => (s.cut ? <p className="k-xs k-mut k-cutnote">{s.truncatedAt != null ? `The export cut this check at ${fmtInt(s.truncatedAt)} rows, so no total is taken from this list. The whole check is in its own page.` : `${fmtInt(s.shown)} of ${fmtInt(s.total)} rows are listed; no total is taken from this list. The whole check is in its own page.`}</p> : null);

/** The title of a main-tab picture: the finding. Its scope and method are a hover, not a grey paragraph. */
export function PicTake({ title, of, go }: { title: React.ReactNode; of?: string; go?: React.ReactNode }) {
  return <div className="k-take" title={of}><div><h2>{title}</h2></div>{go && <div className="k-go">{go}</div>}</div>;
}

/** "Not in this export", "needs Enterprise edition" and the rest, as a state. */
export const Gone = ({ title, why }: { title: string; why: string | null }) => <State tone="warn" title={title}>{`Not a clean result, and not $0: ${(why || "the check did not run").replace(/\.+$/, "")}.`}</State>;

/** "3 critical, 5 warnings, of 18 checks". */
export function checksTitle(list: Finding[]): string {
  const has = (f: Finding, k: string) => Number((f.status_counts && f.status_counts[k]) || 0) > 0, c = list.filter((f) => has(f, "CRITICAL")).length, w = list.filter((f) => !has(f, "CRITICAL") && has(f, "WARN")).length;
  return c + w ? `${[c ? `${fmtInt(c)} critical` : "", w ? `${fmtInt(w)} ${w === 1 ? "warning" : "warnings"}` : ""].filter(Boolean).join(", ")}, of ${fmtInt(list.length)} checks` : `Nothing flagged by ${fmtInt(list.length)} checks`;
}

/** The last part of a topic: every check behind it, with its own status. */
export function ChecksPart({ ids, p, title = "What Crosshire checked for this page" }: { ids: string[]; p: ScreenProps; title?: string }) {
  const list = ids.map((id) => p.findingsById[id]).filter(Boolean);
  const missing = ids.filter((id) => !p.findingsById[id]);
  return (
    <div>
      <Band text={checksTitle(list)} />
      <ChecksList findings={list} filters={p.filters} meta={p.meta} goTo={p.goTo} title={title} />
      {missing.length > 0 && <p className="k-xs k-mut k-cutnote">{`Not in this export: ${missing.join(", ")}.`}</p>}
    </div>
  );
}

/** What is partial or cut on the page. What its dollars are is in the footer, once. */
export const BasisFoot = ({ basis, partial, cut }: { basis: string; partial?: string | null; cut?: string | null }) => (
  partial || cut ? <p className="k-xs k-mut k-basisfoot" title={`Basis: ${basis}`}>{[partial ? `${partial} is partial` : "", cut || ""].filter(Boolean).join(". ")}</p> : null
);
