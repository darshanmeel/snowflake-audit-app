// web/src/components/frame_menu.ts -- the mark and the one fact beside each area in the menu, from the
// findings already loaded. A rule, not text: the worst check gives the fact and its status the mark.
import { fmtInt } from "../format";
import { bandOf, ranCountsOf } from "./primitives";
import { getCheckLabel } from "./labels";
import { areasForRole, checkIdsOfArea } from "./frame_nav";
import { homeForQuery } from "./tab_registry";
import type { Finding, Meta } from "../types";

export interface AreaFact { mark: "act" | "look" | null; fact: string | null; /** Flagged checks: critical, warning. */ crit?: number; warn?: number }
export const MARK_WORD = { act: "act: broken, lost, open or dated", look: "look: money or time to check" };
// Their checks are about money and time: worth a look, whatever the status.
const MONEY_AREAS = ["cost", "compute", "performance", "objects"];

const flaggedOf = (f: Finding) => Number((f.affected && f.affected.flagged) || 0);
const titleOf = (f: Finding) => getCheckLabel(f.query_id, f.title).title;
// The share flagged; a check that lists only what it flags has no total to share.
const shareOf = (f: Finding) => { const a = f.affected; return a && a.total > 0 && !a.listed_only ? a.flagged / a.total : 0; };

// Money that a change would stop or save; a bill or a balance is no finding.
const ACTIONABLE = ["waste", "saving", "saving_month"];
const usdOf = (f: Finding) => (f.money && ACTIONABLE.includes(String(f.money.kind)) ? Math.abs(Number(f.money.usd) || 0) : 0);

// Critical first, then the larger waste or saving (kinds are only ordered, never added), then the larger share flagged, then
// the larger count, then by title.
export function worstOf(list: Finding[]): Finding | null {
  const rank = (f: Finding) => (bandOf(f) === "CRITICAL" ? 0 : 1);
  return [...list].sort((x, y) => rank(x) - rank(y) || usdOf(y) - usdOf(x) || shareOf(y) - shareOf(x) || flaggedOf(y) - flaggedOf(x) || titleOf(x).localeCompare(titleOf(y)))[0] || null;
}

/** "Warehouses with no monitor: 12 of 48 warehouses". */
export function factOf(f: Finding): string {
  const a = f.affected;
  if (!a || !flaggedOf(f)) return titleOf(f);
  const n = a.listed_only || !a.total ? `${fmtInt(a.flagged)} ${a.noun}` : `${fmtInt(a.flagged)} of ${fmtInt(a.total)} ${a.noun}`;
  return `${titleOf(f)}: ${n}`;
}

function factFor(ids: string[], byId: Record<string, Finding>, money = false): AreaFact {
  const own = ids.map((id) => byId[id]).filter(Boolean);
  const ran = own.filter((f) => !["NOT_ASSESSED", "ERROR"].includes(bandOf(f)));
  if (!ran.length) return { mark: null, fact: "– no check ran in this export" };
  const top = worstOf(ran.filter((f) => ["CRITICAL", "WARN"].includes(bandOf(f))));
  const crit = ran.filter((f) => bandOf(f) === "CRITICAL").length, warn = ran.filter((f) => bandOf(f) === "WARN").length;
  if (!top) return { mark: null, fact: `nothing flagged, ${fmtInt(ran.length)} of ${fmtInt(ids.length)} checks ran` };
  return { mark: bandOf(top) === "CRITICAL" && !money ? "act" : "look", fact: factOf(top), crit, warn };
}

/** The mark and the fact of each page, by the same rule as its area's. */
export function topicFacts(role: string, findings: Finding[] | null): Record<string, AreaFact> {
  const out: Record<string, AreaFact> = {};
  if (!findings) return out;
  const byId: Record<string, Finding> = Object.fromEntries(findings.map((f) => [f.query_id, f])), homes = findings.map((f) => ({ id: f.query_id, h: homeForQuery(f) }));
  areasForRole(role).filter((a) => a.id !== "today" && a.id !== "trust").forEach((a) => a.topics.forEach((t) => {
    const ids = homes.filter(({ h }) => t.parts.some((p) => p.tab === h.tab && p.subtab === h.subtab)).map((x) => x.id);
    if (ids.length) out[t.id] = factFor(ids, byId, MONEY_AREAS.includes(a.id));
  }));
  return out;
}

export function areaFacts(role: string, findings: Finding[] | null, meta: Meta | null): Record<string, AreaFact> {
  const none: AreaFact = { mark: null, fact: null };
  const areas = areasForRole(role);
  const out: Record<string, AreaFact> = {};
  const ran = ranCountsOf(meta), notRan = ran ? ran.total - ran.assessed : 0;
  out.trust = !ran ? none : notRan ? { mark: "look", fact: `${fmtInt(notRan)} of ${fmtInt(ran.total)} ${ran.unit} did not run` } : { mark: null, fact: `all ${fmtInt(ran.total)} ${ran.unit} ran` };
  if (!findings) return out;
  const byId: Record<string, Finding> = Object.fromEntries(findings.map((f) => [f.query_id, f]));
  const all: string[] = [];
  areas.forEach((a) => {
    const ids = checkIdsOfArea(a);
    all.push(...ids);
    if (a.id !== "today" && a.id !== "trust") out[a.id] = factFor(ids, byId, MONEY_AREAS.includes(a.id));
  });
  // Today carries no mark: it is where the marks lead. Its fact is the worst check of the role's areas.
  out.today = { mark: null, fact: factFor(all, byId).fact };
  return out;
}
