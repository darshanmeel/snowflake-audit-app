// web/src/screens/fix_kit.tsx -- the fixes the existing catalog finds (tabs/tab_actions.tsx), as kit action rows with the
// kind chip, the evidence in one line and the steps. One unit per row: a priced fix says what its dollars are, an unpriced one
// says "not priced" and counts what it flagged. Nothing is added across rows.
import { fmtInt, fmtMoney } from "../format";
import { Btn, Gap } from "../components/kit";
import type { Action as KitAction, KindKey } from "../components/kit";
import { DrawerBus } from "../components/drawer";
import { actionBaseText, effortMinutes, splitFix } from "../tabs/tab_actions";
import type { Action } from "../tabs/tab_actions";

export type Bucket = "alive" | "risk" | "time" | "saving" | "waste" | "ask" | "storage";
export const BUCKET_LABEL: Record<Bucket, string> = { alive: "Keep alive", risk: "Risk", time: "Time", saving: "Save", waste: "Stop waste", ask: "Ask or decide", storage: "Storage" };
export const BUCKET_NOUN: Record<Bucket, string> = { alive: "keep-alive", risk: "risk", time: "time", saving: "saving", waste: "waste", ask: "ask-or-decide", storage: "storage" };
export const BUCKET_ORDER: Bucket[] = ["alive", "risk", "time", "saving", "waste", "ask", "storage"];
export interface FixItem extends KitAction { bucket: Bucket; mins: number | null; usd: number | null; critical: boolean;
  /** Days left when the fix has a date: 0 or less is passed or lost; null when it has none. */
  dated: number | null;
  /** The checks the fix comes from: a catalog fix is dropped when a per-object fix of the same check is listed. */
  checks?: string[] }

const ALIVE = new Set(["failed_tasks", "stale_tasks"]);
const TIME = new Set(["warehouse_pressure"]);
/** Which list a catalog fix belongs to: what it is worth decides it, and an unpriced one its own kind. */
export function bucketOf(a: Pick<Action, "key" | "kind" | "usd" | "unit">): Bucket {
  if (a.usd != null) return a.unit === "month" ? "storage" : a.unit === "waste" ? "waste" : "saving";
  if (ALIVE.has(a.key)) return "alive";
  if (TIME.has(a.key)) return "time";
  return a.kind === "risk" ? "risk" : a.kind === "policy" ? "ask" : "risk";
}
const KIND_OF: Record<Bucket, KindKey> = { alive: "risk", risk: "risk", time: "save", saving: "save", waste: "cut", ask: "ask", storage: "save" };

export function toKitActions(list: Action[], windowDays: number): FixItem[] {
  return list.map((a) => {
    const bucket = bucketOf(a), { sql, text } = splitFix(a.how), priced = a.usd != null;
    return {
      key: a.key, bucket, kind: KIND_OF[bucket], mins: effortMinutes(a.effort), usd: a.usd, critical: a.critical, dated: null, checks: a.checks,
      do: a.label, why: actionBaseText(a) || <Gap>not recorded</Gap>,
      amount: priced ? fmtMoney(a.usd!, 0) : a.n != null ? `${fmtInt(a.n)}` : "not priced",
      basis: priced ? (a.unit === "month" ? "a month" : `${windowDays} days`) : a.n != null ? "flagged, not priced" : "not priced",
      effort: a.effort, steps: [text || a.how], sql,
      acts: <Btn onClick={() => DrawerBus.open({ id: a.main.query_id } as any)}>Open the check</Btn>,
    };
  });
}

/** A fix with a date first, the nearest first; then critical, then the largest dollars, an unpriced one after the priced. Ties by title. */
export function byWorth(a: FixItem, b: FixItem): number {
  const da = a.dated, db = b.dated;
  if (da != null || db != null) return (da ?? 1e9) - (db ?? 1e9) || Number(b.critical) - Number(a.critical) || String(a.do).localeCompare(String(b.do));
  return Number(b.critical) - Number(a.critical) || (b.usd ?? -1) - (a.usd ?? -1) || String(a.do).localeCompare(String(b.do));
}
