// web/src/screens/today_data.ts -- what Today reads from the checks, as pure functions of rows: the dated items (a stream
// that goes stale, a monitor near its quota, the contract, an MFA bypass), what is broken, the waits and the people who
// sign in with a password only. Nothing is typed here that a column does not carry; a list cut by the export gives no total.
import { fmtDayShort } from "../format";
import type { Row } from "../types";

export const isFlagged = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";
export const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
export const day10 = (v: unknown): string | null => (v ? String(v).slice(0, 10) : null);
const DAY = 86400000;

/** The user kinds the app counts apart; an unset one is "not recorded", never guessed from the name. */
export function kindOfUser(type: unknown, name?: unknown): "person" | "service" | "system" | "unknown" {
  if (String(name || "").toUpperCase() === "SYSTEM") return "system";
  const t = String(type || "").toUpperCase();
  if (t === "PERSON") return "person";
  if (t === "SERVICE" || t === "LEGACY_SERVICE") return "service";
  if (t === "SNOWFLAKE_SERVICE") return "system";
  return "unknown";
}

// ─────────── Dated items
export type DateKind = "lost" | "limit" | "contract" | "bypass";
export interface DateItem {
  key: string; kind: DateKind; name: string; id: string | null;
  /** Days from the data cut-off; null when it has no number (already lost). */
  days: number | null; passed: boolean; lost: boolean; when: string | null; detail: string;
  check: string; col?: string; val?: string; row: Row | null;
}

export function streamItems(rows: Row[] | null): DateItem[] {
  return (rows || []).filter(isFlagged).map((r) => {
    const d = num(r.days_to_stale), lost = r.is_stale === true || r.is_stale === "true" || (d != null && d <= 0);
    const idle = num(r.idle_days);
    return {
      key: `stream|${r.stream_fqn || r.stream_name}`, kind: "lost" as DateKind, name: String(r.stream_name || r.stream_fqn), id: r.stream_fqn ? String(r.stream_fqn) : null,
      days: lost ? null : d, passed: false, lost, when: day10(r.stale_after),
      detail: idle != null ? `not read for ${Math.round(idle)} days` : "reads not recorded", check: "sf_stream_stale", col: "stream_fqn", val: String(r.stream_fqn || r.stream_name), row: r,
    };
  });
}

export function monitorItems(rows: Row[] | null): DateItem[] {
  return (rows || []).filter((r) => isFlagged(r) && (num(r.days_to_quota) != null || (num(r.used_pct) ?? 0) >= 100)).map((r) => {
    const d = num(r.days_to_quota), used = num(r.used_pct), passed = (used != null && used >= 100) || (d != null && d <= 0);
    const quota = num(r.credit_quota), credits = num(r.used_credits);
    return {
      key: `monitor|${r.monitor_name}`, kind: "limit" as DateKind, name: String(r.monitor_name), id: String(r.monitor_name), days: passed ? 0 : d, passed, lost: false, when: day10(r.next_reset),
      detail: `${credits != null && quota != null ? `${Math.round(credits).toLocaleString("en-US")} of ${Math.round(quota).toLocaleString("en-US")} credits used` : used != null ? `${Math.round(used)}% used` : "use not recorded"}, ${r.has_suspend ? "suspends" : "only notifies"} at its limit`,
      check: "sf_cost_resource_monitor_projection", col: "monitor_name", val: String(r.monitor_name), row: r,
    };
  });
}

export function bypassItems(rows: Row[] | null, cutoff: string | null): DateItem[] {
  const base = cutoff ? Date.parse(`${cutoff}T00:00:00Z`) + DAY : null;
  return (rows || []).filter((r) => (r.mfa_bypass_active === true || r.mfa_bypass_active === "true") && r.mfa_bypass_until).map((r) => {
    const raw = String(r.mfa_bypass_until), until = Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(raw) ? raw : `${raw.replace(" ", "T")}Z`);
    const d = base != null && Number.isFinite(until) ? (until - base) / DAY : null;
    return {
      key: `bypass|${r.user_name}`, kind: "bypass" as DateKind, name: String(r.user_name), id: String(r.user_name), days: d, passed: d != null && d <= 0, lost: false, when: day10(r.mfa_bypass_until),
      detail: `MFA bypass runs to ${fmtDayShort(day10(r.mfa_bypass_until))}`, check: "sf_secx_user_auth_state", col: "user_name", val: String(r.user_name), row: r,
    };
  });
}

/** Already lost first, then passed, then the nearest. A tie goes by name. */
export function rankDates(items: DateItem[]): DateItem[] {
  const at = (x: DateItem) => (x.lost ? -1e6 : x.passed ? -1e5 : x.days ?? 1e9);
  return [...items].sort((a, b) => at(a) - at(b) || a.name.localeCompare(b.name));
}

// ─────────── Broken
export interface BrokenItem { key: string; sort: number; crit: boolean; kind: "task" | "pipe" | "stopped"; name: string; id: string | null; detail: string; failed: number | null; runs: number | null; row: Row; check: string; col: string; val: string }
const ago = (t: unknown) => (t ? String(t).slice(0, 16).replace("T", " ") : null);

export function taskItems(rows: Row[] | null): BrokenItem[] {
  return (rows || []).filter(isFlagged).map((r) => {
    const failed = num(r.failed_runs), runs = num(r.runs), row = num(r.consecutive_failures), code = r.last_error_code ? String(r.last_error_code) : null;
    return {
      key: `task|${r.task_full_name}`, sort: (r.status === "CRITICAL" ? 1e6 : 0) + (row ?? 0) * 1000 + (num(r.failure_rate_pct) ?? 0), crit: r.status === "CRITICAL", kind: "task" as const,
      name: String(r.task_name || r.task_full_name), id: r.task_full_name ? String(r.task_full_name) : null, failed, runs,
      detail: [failed != null && runs != null ? `${failed} of ${runs} runs failed` : null, row ? `${row} in a row` : null, code ? `error ${code}` : null, r.last_success_time ? `last good ${ago(r.last_success_time)}` : "no good run in the window"].filter(Boolean).join(", "),
      row: r, check: "sf_task_failures", col: "task_full_name", val: String(r.task_full_name),
    };
  }).sort((a, b) => b.sort - a.sort || a.name.localeCompare(b.name));
}

export function pipeItems(rows: Row[] | null): BrokenItem[] {
  const by = new Map<string, { r: Row; failed: number; files: number; crit: boolean }>();
  (rows || []).filter(isFlagged).forEach((r) => {
    const k = String(r.pipe_full_name || r.table_full_name || "");
    const cur = by.get(k) || { r, failed: 0, files: 0, crit: false };
    cur.failed += num(r.failed_files) ?? 0; cur.files += num(r.files) ?? 0; cur.crit = cur.crit || r.status === "CRITICAL";
    by.set(k, cur);
  });
  return [...by.entries()].map(([k, v]) => ({
    key: `pipe|${k}`, sort: v.failed, crit: v.crit, kind: "pipe" as const, name: k ? k.split(".").pop()! : "table not recorded", id: k || null, failed: v.failed, runs: v.files || null,
    detail: `${v.failed.toLocaleString("en-US")}${v.files ? ` of ${v.files.toLocaleString("en-US")}` : ""} files failed${v.r.last_error_time ? `, last ${ago(v.r.last_error_time)}` : ""}`,
    row: v.r, check: "sf_load_copy_errors", col: v.r.pipe_full_name ? "pipe_full_name" : "table_full_name", val: k,
  })).sort((a, b) => b.sort - a.sort || a.name.localeCompare(b.name));
}

/** Failed runs of root tasks that notify nobody: the sum of the flagged rows, from a list the export did not cut. */
export function silentOf(rows: Row[] | null): { roots: number; runs: number; worst: Row | null } | null {
  if (!rows) return null;
  const f = rows.filter(isFlagged);
  return { roots: f.length, runs: f.reduce((a, r) => a + (num(r.failed_runs_in_graph) ?? 0), 0), worst: [...f].sort((a, b) => (num(b.failed_runs_in_graph) ?? 0) - (num(a.failed_runs_in_graph) ?? 0))[0] || null };
}

// ─────────── Time lost waiting (query hours: several queries waiting at once count each)
export interface WaitsT { lock: number; full: number; start: number; compile: number; top: { lock: Row | null; full: Row | null; start: Row | null } }
export function waitsOf(rows: Row[] | null): WaitsT | null {
  if (!rows) return null;
  const sum = (k: string) => rows.reduce((a, r) => a + (num(r[k]) ?? 0), 0) / 3600;
  const top = (k: string) => [...rows].sort((a, b) => (num(b[k]) ?? 0) - (num(a[k]) ?? 0))[0] || null;
  return { lock: sum("blocked_s_sum"), full: sum("waiting_at_capacity_s_sum"), start: sum("waiting_for_compute_s_sum"), compile: sum("compile_s_sum"),
    top: { lock: top("blocked_s_sum"), full: top("waiting_at_capacity_s_sum"), start: top("waiting_for_compute_s_sum") } };
}

// ─────────── People who sign in with a password only
export interface PeopleT { people: number | null; noMfa: number; withPassword: number; passwordOnly: number; admins: number; names: string[] }
/** `auth` counts the people; `noMfa` lists the people without a second factor with their sign-in counts. */
export function peopleOf(auth: Row[] | null, noMfa: Row[] | null): PeopleT | null {
  if (!noMfa) return null;
  const persons = noMfa.filter((r) => kindOfUser(r.user_type, r.user_name) === "person" && r.has_mfa !== true && r.has_mfa !== "true");
  const withPw = persons.filter((r) => (r.has_password === true || r.has_password === "true"));
  const only = withPw.filter((r) => (num(r.password_only_logins) ?? 0) > 0);
  const admins = only.filter((r) => String(r.admin_roles || "").trim() !== "");
  const all = auth ? new Set(auth.filter((r) => kindOfUser(r.user_type, r.user_name) === "person").map((r) => String(r.user_name))).size : null;
  return {
    people: all, noMfa: persons.length, withPassword: withPw.length, passwordOnly: only.length, admins: admins.length,
    names: [...only].sort((a, b) => (String(b.admin_roles || "") ? 1 : 0) - (String(a.admin_roles || "") ? 1 : 0) || (num(b.password_only_logins) ?? 0) - (num(a.password_only_logins) ?? 0) || String(a.user_name).localeCompare(String(b.user_name))).map((r) => String(r.user_name)),
  };
}

// ─────────── Reads of sensitive data, people and services apart
export interface SensitiveT { reads: number; people: number; services: number; system: number; unknown: number; tables: number }
export function sensitiveOf(rows: Row[] | null, types: Map<string, string> | null): SensitiveT | null {
  if (!rows || !types) return null;
  const unmasked = rows.filter((r) => String(r.unmasked_columns || "").trim() !== "" && num(r.queries) != null);
  const out: SensitiveT = { reads: 0, people: 0, services: 0, system: 0, unknown: 0, tables: new Set(unmasked.map((r) => String(r.table_fqn))).size };
  unmasked.forEach((r) => {
    const q = num(r.queries) ?? 0, k = kindOfUser(types.get(String(r.user_name)), r.user_name);
    out.reads += q;
    if (k === "person") out.people += q; else if (k === "service") out.services += q; else if (k === "system") out.system += q; else out.unknown += q;
  });
  return out;
}
