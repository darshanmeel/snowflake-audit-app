// web/src/screens/today_data.ts -- what Today reads from the checks, as pure functions of rows: the dated items (a stream
// that goes stale, a monitor near or past its quota, the contract, an MFA bypass), what is broken, the waits, the failover
// copies and the people who sign in with a password only. Nothing is typed here that a column does not carry; a list cut by
// the export gives no total.
import { fmtDayShort } from "../format";
import type { Row } from "../types";

export const isFlagged = (r: Row) => r.status === "CRITICAL" || r.status === "WARN";
export const isOn = (v: unknown) => v === true || v === "true" || v === 1;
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
  /** A monitor: the warehouses it would stop (null when the coverage check was not read). */
  stops?: number | null;
}

/** How a stream was last read, from its own columns: a date, "not read in N days", or "reads not recorded". */
export function lastReadText(r: Row): string {
  const idle = num(r.idle_days), reads = num(r.read_queries);
  if (r.last_read_at) return `last read ${fmtDayShort(day10(r.last_read_at))}${reads != null ? `, ${Math.round(reads)} reads in ${idle != null ? Math.round(idle) : "the"} days` : ""}`;
  if (/not read in/i.test(String(r.reasons || ""))) return idle != null ? `never read in the last ${Math.round(idle)} days` : "never read in the check's window";
  return "reads not recorded";
}

export function streamItems(rows: Row[] | null): DateItem[] {
  return (rows || []).filter(isFlagged).map((r) => {
    const d = num(r.days_to_stale), lost = isOn(r.is_stale) || (d != null && d <= 0);
    return {
      key: `stream|${r.stream_fqn || r.stream_name}`, kind: "lost" as DateKind, name: String(r.stream_name || r.stream_fqn), id: r.stream_fqn ? String(r.stream_fqn) : null,
      days: lost ? null : d, passed: false, lost, when: day10(r.stale_after),
      detail: lastReadText(r), check: "sf_stream_stale", col: "stream_fqn", val: String(r.stream_fqn || r.stream_name), row: r,
    };
  });
}

/** A monitor already at or past its quota is passed whatever its status: the projection check reads OK there on purpose. */
export const isPassedMonitor = (r: Row) => { const u = num(r.used_pct), d = num(r.days_to_quota); return (u != null && u >= 100) || (d != null && d <= 0 && u != null); };

function monitorItem(r: Row, stops: number | null): DateItem {
  const d = num(r.days_to_quota), used = num(r.used_pct), passed = isPassedMonitor(r);
  const quota = num(r.credit_quota), credits = num(r.used_credits);
  const where = stops == null ? "" : stops === 0 ? ", no warehouse attached" : stops === 1 ? ", stops 1 warehouse" : `, stops ${stops} warehouses`;
  return {
    key: `monitor|${r.monitor_name}`, kind: "limit", name: String(r.monitor_name), id: String(r.monitor_name), days: passed ? 0 : d, passed, lost: false, when: day10(r.next_reset), stops,
    detail: `${credits != null && quota != null ? `${Math.round(credits).toLocaleString("en-US")} of ${Math.round(quota).toLocaleString("en-US")} credits used` : used != null ? `${Math.round(used)}% used` : "use not recorded"}${isOn(r.has_suspend) ? `, suspends at its limit${where}` : ", only notifies at its limit"}`,
    check: "sf_cost_resource_monitor_projection", col: "monitor_name", val: String(r.monitor_name), row: r,
  };
}

/**
 * The monitors the screens count, in one place. A monitor is hot when it is past its quota (whatever its status) or flagged
 * with a date. `items` are the hot ones that would stop a warehouse; `idle` are hot ones that only notify or have no
 * warehouse attached: they are not a deadline. `of` counts the monitors the check judged, `notJudged` the others.
 */
export function monitorsOf(proj: Row[] | null, cov: Row[] | null): { items: DateItem[]; idle: DateItem[]; of: number; notJudged: number } | null {
  if (!proj) return null;
  const judged = proj.filter((r) => r.status !== "NOT_ASSESSED");
  const stopsBy = new Map<string, Set<string>>();
  (cov || []).filter((r) => r.monitor_name != null && isOn(r.has_suspend) && r.status !== "NOT_ASSESSED").forEach((r) => {
    const m = String(r.monitor_name);
    if (!stopsBy.has(m)) stopsBy.set(m, new Set());
    stopsBy.get(m)!.add(`${r.account_id}|${r.warehouse_id ?? r.warehouse_name}`);
  });
  const hot = judged.filter((r) => isPassedMonitor(r) || (isFlagged(r) && num(r.days_to_quota) != null));
  const items: DateItem[] = [], idle: DateItem[] = [];
  hot.forEach((r) => {
    const stops = cov ? (stopsBy.get(String(r.monitor_name))?.size ?? 0) : null;
    const it = monitorItem(r, stops);
    if (!isOn(r.has_suspend) || stops === 0) idle.push(it); else items.push(it);
  });
  return { items: rankDates(items), idle: rankDates(idle), of: judged.length, notJudged: proj.length - judged.length };
}

export function bypassItems(rows: Row[] | null, cutoff: string | null): DateItem[] {
  const base = cutoff ? Date.parse(`${cutoff}T00:00:00Z`) + DAY : null;
  return (rows || []).filter((r) => isOn(r.mfa_bypass_active) && r.mfa_bypass_until).map((r) => {
    const raw = String(r.mfa_bypass_until), until = Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(raw) ? raw : `${raw.replace(" ", "T")}Z`);
    const d = base != null && Number.isFinite(until) ? (until - base) / DAY : null;
    return {
      key: `bypass|${r.user_name}`, kind: "bypass" as DateKind, name: String(r.user_name), id: String(r.user_name), days: d, passed: d != null && d <= 0, lost: false, when: day10(r.mfa_bypass_until),
      detail: `MFA bypass runs to ${fmtDayShort(day10(r.mfa_bypass_until))}`, check: "sf_secx_user_auth_state", col: "user_name", val: String(r.user_name), row: r,
    };
  }).sort((a, b) => (a.days ?? 1e9) - (b.days ?? 1e9) || a.name.localeCompare(b.name));
}

/** Already lost first, then passed, then the nearest. A tie goes by name. */
export function rankDates(items: DateItem[]): DateItem[] {
  const at = (x: DateItem) => (x.lost ? -1e6 : x.passed ? -1e5 : x.days ?? 1e9);
  return [...items].sort((a, b) => at(a) - at(b) || a.name.localeCompare(b.name));
}

// ─────────── Broken
export interface BrokenItem {
  key: string; sort: number; crit: boolean; kind: "task" | "pipe" | "load" | "stopped"; name: string; id: string | null; detail: string;
  failed: number | null; runs: number | null; partial: number; row: Row; check: string; col: string; val: string;
}
const ago = (t: unknown) => (t ? String(t).slice(0, 16).replace("T", " ") : null);

/** A failing task that has not run for a week, beside the newest run of any: it is stopped. */
export function isStopped(r: Row, newest: number): boolean { const t = Date.parse(String(r.last_run_time || "")); return Number.isFinite(t) && newest - t > 7 * 864e5; }
export function taskItems(rows: Row[] | null): BrokenItem[] {
  const newest = Math.max(0, ...(rows || []).map((r) => Date.parse(String(r.last_run_time || ""))).filter(Number.isFinite));
  return (rows || []).filter(isFlagged).map((r) => {
    const failed = num(r.failed_runs), runs = num(r.runs), row = num(r.consecutive_failures), worked = r.last_state === "SUCCEEDED" && !row, code = r.last_error_code ? String(r.last_error_code) : null;
    return {
      key: `task|${r.task_full_name}`, // A task whose last run worked fails in part; it is not broken now.
      sort: (r.status === "CRITICAL" && !worked ? 1e6 : 0) + (row ?? 0) * 1000 + (num(r.failure_rate_pct) ?? 0), crit: r.status === "CRITICAL" && !worked, kind: "task" as const,
      name: String(r.task_name || r.task_full_name), id: r.task_full_name ? String(r.task_full_name) : null, failed, runs, partial: 0,
      detail: [failed != null && runs != null ? `${failed} of ${runs} runs failed` : null, isStopped(r, newest) ? `stopped, last ran ${ago(r.last_run_time)}` : null, row ? `${row} in a row` : worked ? "the last run worked" : null, code ? `error ${code}` : null, r.last_success_time ? `last good ${ago(r.last_success_time)}` : "no good run in the window"].filter(Boolean).join(", "),
      row: r, check: "sf_task_failures", col: "task_full_name", val: String(r.task_full_name),
    };
  }).sort((a, b) => b.sort - a.sort || a.name.localeCompare(b.name));
}

/** A pipe has a pipe name; a bulk COPY into a table has none and is counted apart as a load. Failed and partial files are two counts. */
export function pipeItems(rows: Row[] | null): BrokenItem[] {
  const by = new Map<string, { r: Row; failed: number; partial: number; files: number; crit: boolean; pipe: boolean }>();
  (rows || []).filter(isFlagged).forEach((r) => {
    const pipe = !!r.pipe_full_name && r.load_kind !== "bulk_copy";
    const k = `${pipe ? "pipe" : "load"}|${String(pipe ? r.pipe_full_name : r.table_full_name || "")}`;
    const cur = by.get(k) || { r, failed: 0, partial: 0, files: 0, crit: false, pipe };
    cur.failed += num(r.failed_files) ?? 0; cur.partial += num(r.partial_files) ?? 0; cur.files += num(r.files) ?? 0; cur.crit = cur.crit || r.status === "CRITICAL";
    by.set(k, cur);
  });
  return [...by.entries()].map(([k, v]) => {
    const id = k.slice(k.indexOf("|") + 1);
    const files = v.files ? ` of ${v.files.toLocaleString("en-US")} files` : " files";
    return {
      key: `${v.pipe ? "pipe" : "load"}|${id}`, sort: v.failed * 1000 + v.partial, crit: v.crit, kind: v.pipe ? "pipe" as const : "load" as const, name: id ? id.split(".").pop()! : "table not recorded", id: id || null,
      failed: v.failed, runs: v.files || null, partial: v.partial,
      detail: `${v.failed.toLocaleString("en-US")} failed${v.partial ? ` and ${v.partial.toLocaleString("en-US")} partly loaded` : ""}${files}${v.r.last_error_time ? `, last ${ago(v.r.last_error_time)}` : ""}`,
      row: v.r, check: "sf_load_copy_errors", col: v.pipe ? "pipe_full_name" : "table_full_name", val: id,
    };
  }).sort((a, b) => b.sort - a.sort || a.name.localeCompare(b.name));
}

/** What fails now (the check's CRITICAL rows) and what fails in part, counted apart per kind. */
export function brokenCounts(tasks: BrokenItem[], pipes: BrokenItem[]) {
  const c = (l: BrokenItem[], k: BrokenItem["kind"], crit: boolean) => l.filter((x) => x.kind === k && x.crit === crit).length;
  return { tasks: c(tasks, "task", true), pipes: c(pipes, "pipe", true), loads: c(pipes, "load", true), tasksPart: c(tasks, "task", false), pipesPart: c(pipes, "pipe", false), loadsPart: c(pipes, "load", false) };
}

/** Failed runs of root tasks that notify nobody: only the rows the check calls silent failures, from a list the export did not cut. */
export function silentOf(rows: Row[] | null): { roots: number; runs: number; worst: Row | null } | null {
  if (!rows) return null;
  const f = rows.filter((r) => r.finding === "silent_failures" || (r.finding == null && (num(r.failed_runs_in_graph) ?? 0) > 0 && !isOn(r.has_error_integration) && !isOn(r.has_finalizer) && isFlagged(r)));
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

// ─────────── Failover and replication copies
export type FailoverKind = "no_copy" | "failed" | "behind";
export interface FailoverItem { name: string; kind: FailoverKind; lag: number | null; schedule: number | null; over: number | null; row: Row }
/** "10 MINUTE" is 10 minutes; a cron schedule or nothing is not compared. Hours, or null. */
export function scheduleHours(v: unknown): number | null {
  const m = /^\s*(\d+)\s*(MINUTES?|HOURS?|DAYS?)?\s*$/i.exec(String(v ?? ""));
  if (!m) return null;
  const n = Number(m[1]), u = (m[2] || "MINUTE").toUpperCase();
  return u.startsWith("HOUR") ? n : u.startsWith("DAY") ? n * 24 : n / 60;
}
/**
 * The copies that need a repair: a secondary with no completed copy, one whose latest refresh failed, or one behind its own
 * schedule (lag over the check's limit and over the schedule). A copy inside its schedule is on plan. Null when every row is
 * not assessed; the worst comes first.
 */
export function failoverOf(rows: Row[] | null): { bad: FailoverItem[]; judged: number } | null {
  if (!rows) return null;
  const judged = rows.filter((r) => r.status !== "NOT_ASSESSED" && (r.kind == null || r.kind === "GROUP"));
  if (rows.length && !judged.length) return null;
  const bad: FailoverItem[] = [];
  judged.forEach((r) => {
    const lag = num(r.lag_hours), sched = scheduleHours(r.replication_schedule), reasons = String(r.reasons || "");
    const secondary = isOn(r.is_secondary);
    const noCopy = secondary && (num(r.completed_refreshes) === 0 || /no completed refresh/.test(reasons));
    const failed = /FAILED|CANCEL/i.test(String(r.last_phase || ""));
    const late = secondary && lag != null && /h behind/.test(reasons) && (sched == null || lag > sched);
    const kind: FailoverKind | null = noCopy ? "no_copy" : failed ? "failed" : late ? "behind" : null;
    if (kind) bad.push({ name: String(r.group_name), kind, lag, schedule: sched, over: lag != null ? lag - (sched ?? 0) : null, row: r });
  });
  const rank = { no_copy: 0, failed: 1, behind: 2 } as const;
  bad.sort((a, b) => rank[a.kind] - rank[b.kind] || (b.over ?? 0) - (a.over ?? 0) || a.name.localeCompare(b.name));
  return { bad, judged: judged.length };
}

// ─────────── People who sign in with a password only
export interface PeopleT { people: number | null; noMfa: number | null; withPassword: number; passwordOnly: number; admins: number; names: string[] }
/** `auth` holds every user with has_mfa; `noMfa` lists the people without a second factor with their sign-in counts. */
export function peopleOf(auth: Row[] | null, noMfa: Row[] | null): PeopleT | null {
  if (!noMfa) return null;
  const persons = noMfa.filter((r) => kindOfUser(r.user_type, r.user_name) === "person" && r.has_mfa !== true && r.has_mfa !== "true");
  const withPw = persons.filter((r) => isOn(r.has_password));
  const only = withPw.filter((r) => (num(r.password_only_logins) ?? 0) > 0);
  const admins = only.filter((r) => String(r.admin_roles || "").trim() !== "");
  const people = auth ? auth.filter((r) => kindOfUser(r.user_type, r.user_name) === "person") : null;
  const hasCol = !!people && people.length > 0 && people.every((r) => r.has_mfa != null);
  return {
    people: people ? new Set(people.map((r) => String(r.user_name))).size : null,
    noMfa: hasCol ? new Set(people!.filter((r) => !isOn(r.has_mfa)).map((r) => String(r.user_name))).size : null,
    withPassword: withPw.length, passwordOnly: only.length, admins: admins.length,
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
