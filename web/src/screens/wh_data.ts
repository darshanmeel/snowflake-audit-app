// web/src/screens/wh_data.ts -- one verdict per warehouse: the first problem in a written order, from the checks' own rows. Pure.
import { num } from "./today_data";
import { usd } from "./topic_kit";
import type { Row } from "../types";

export type Verdict = "idle" | "memory" | "full" | "locks" | "size" | "unknown" | "ok";
export const VERDICTS: [Verdict, string][] = [["idle", "Runs idle"], ["memory", "Spills to disk"], ["full", "No free slot at peak"], ["locks", "Locks"], ["size", "Wrong size"], ["unknown", "Settings unknown"], ["ok", "No problem seen"]];
export interface Wh { id: string; name: string; usd: number | null; idle: number | null; idlePct: number | null; verdict: Verdict; spillGb: number | null; localGb: number | null; spillPct: number | null; waitH: number | null; lockH: number | null; saving: number | null; size: string | null; queries: number | null; stopMin: number | null; row: Row }
const flagged = (r: Row | undefined) => !!r && (r.status === "CRITICAL" || r.status === "WARN");
const map = (rows: Row[] | null, k = "warehouse_id") => new Map((rows || []).map((r) => [String(r[k]), r]));
/** An hour of waiting on locks is worth a look; less is not a problem of the warehouse. */
export const LOCK_MIN_H = 1;
/** Idle for most of its spend comes before every other problem; less idle than that comes after them. */
export const IDLE_MOST = 50;

/** Every warehouse the cover, idle or config check lists, with its spend, its first problem and the figures behind it. */
export function warehousesOf(i: { idle: Row[] | null; pressure: Row[] | null; over: Row[] | null; under: Row[] | null; cover: Row[] | null; config: Row[] | null; spend: Map<string, number> | null }): Wh[] {
  const idle = map(i.idle), pr = map(i.pressure), over = map(i.over), under = map(i.under), cover = map(i.cover), conf = map(i.config);
  const ids = [...new Set([...idle.keys(), ...cover.keys(), ...(i.spend ? i.spend.keys() : [])])].filter((x) => x && x !== "null" && x !== "0");
  return ids.map((id): Wh => {
    const d = idle.get(id), p = pr.get(id), o = over.get(id), u = under.get(id), c = cover.get(id), f = conf.get(id);
    const lockH = p ? (num(p.blocked_s_sum) ?? 0) / 3600 : null;
    const hidden = (!!c && c.not_assessed_reason === "not_in_show_warehouses") || (!!d && /unknown/i.test(String(d.warehouse_kind)));
    const idleUsd = d ? usd(d, "est_wasted_usd_list") : null;
    const verdict: Verdict = flagged(d) && (num(d!.idle_share_pct) ?? 0) >= IDLE_MOST ? "idle" : (flagged(p) && String(p!.pressure).startsWith("MEMORY")) || flagged(u) ? "memory" : flagged(p) && p!.pressure === "CAPACITY" ? "full"
      : lockH != null && lockH >= LOCK_MIN_H ? "locks" : flagged(o) ? "size" : flagged(d) ? "idle" : hidden ? "unknown" : "ok";
    return {
      id, name: String((c && c.warehouse_name) || (f && f.warehouse_name) || id), usd: i.spend ? i.spend.get(id) ?? null : null, idle: idleUsd, idlePct: d ? num(d.idle_share_pct) : null, verdict,
      spillGb: u ? num(u.remote_spill_gb) : null, localGb: p ? num(p.spilled_local_gb_sum) : u ? num(u.local_spill_gb) : null, spillPct: p ? num(p.spill_time_pct) : u ? num(u.spill_time_pct) : null, waitH: p ? (num(p.waiting_at_capacity_s_sum) ?? 0) / 3600 : null, lockH, saving: o ? usd(o, "est_saving_usd_list") : null,
      size: (f && f.warehouse_size) || (d && d.warehouse_size) || null, queries: p ? num(p.query_count) : null, stopMin: f ? num(f.auto_stop_minutes) : null, row: d || c || {},
    };
  }).sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || a.name.localeCompare(b.name));
}
