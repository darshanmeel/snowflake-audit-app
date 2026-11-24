// web/src/screens/main_part.tsx -- a main tab as a function of the rows its checks gave: headline, at most three facts, one picture, the fixes.
import React from "react";
import { CxBars } from "../components/cx";
import type { CxBarItem } from "../components/cx";
import { fmtInt } from "../format";
import type { Action } from "../components/kit";
import { Fact, Gone, money } from "./cost_kit";
import { useSrc } from "./totals";
import type { Src } from "./totals";
import type { Headline } from "./headline";
import { GoPart, MainTab, checksPart } from "./topic_kit";
import type { ScreenPart, ScreenProps } from "./registry";
import type { Row } from "../types";

export const flagged = (rows: Row[] | null): Row[] => (rows || []).filter((r) => r.status === "CRITICAL" || r.status === "WARN");
export interface FactDef { k: string; v: React.ReactNode; n?: React.ReactNode; part?: string; tab?: string }
export interface MainDef { h: Headline; facts: FactDef[]; title: React.ReactNode; of?: string; picture: React.ReactNode; go?: [string, string]; rule?: string; first?: Action[] }
export type Rd = (id: string) => Src;

/** A count of a check's rows as a fact: "–" and why when it did not run, never 0. */
export const countFact = (s: Src, n: number | null, word?: string): React.ReactNode => (s.rows ? (n == null ? "–" : `${fmtInt(n)}${word ? ` ${word}` : ""}`) : money(null, s.why));
export const bars = (items: CxBarItem[], label: string, s: Src, labelWidth = 260, foot?: React.ReactNode): React.ReactNode => (!s.rows ? <Gone title={`${label} is not shown`} why={s.why} /> : <CxBars ariaLabel={label} layout="grid" labelWidth={labelWidth} n={8} items={items} emptyText="The check ran and found nothing here." foot={foot} />);

/** The main tab, its checks read in a fixed order. */
export function mainPart(topic: string, reads: string[], ids: string[], build: (rd: Rd, p: ScreenProps) => MainDef): ScreenPart {
  function Main(p: ScreenProps) {
    const src: Record<string, Src> = {};
    reads.forEach((id) => { src[id] = useSrc(id, p.filters, p.findingsById); }); // eslint-disable-line react-hooks/rules-of-hooks
    const loading = Object.values(src).some((s) => s.loading), m = loading ? null : build((id) => src[id], p);
    return (
      <MainTab p={p} topic={topic} ids={ids} loading={loading} h={m ? m.h : null} rule={m ? m.rule : undefined} first={m ? m.first : undefined} title={m ? m.title : "…"} of={m ? m.of : undefined} picture={m ? m.picture : null}
        go={m && m.go ? <GoPart p={p} topic={topic} part={m.go[0]}>{m.go[1]}</GoPart> : undefined}
        facts={m ? <>{m.facts.slice(0, 3).map((f, i) => <Fact key={i} k={f.k} v={f.v} n={f.n} onClick={f.part || f.tab ? () => p.goTo({ tab: f.tab || topic, subtab: f.part }) : undefined} />)}</> : undefined} />
    );
  }
  return { key: "main", label: "Overview", View: Main };
}
export { checksPart };
