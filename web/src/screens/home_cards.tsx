// web/src/screens/home_cards.tsx -- the cards of the home page (data engineer and CTO): how queries run, what warehouses do, storage, and
// last what is broken. Each figure is its own page's, and the card opens that page.
import React from "react";
import { fmtInt } from "../format";
import { numOrZero, useFindingData } from "../components/hooks";
import { ObjectLink } from "../components/kit";
import { ChangeBars, kindColour } from "../components/pics";
import { openProfile } from "../components/profile";
import { shapeNameOf, useShapeNames } from "../components/shapes";
import { gbText, mixOf } from "../components/storage_mix";
import { serviceWords } from "../tabs/tab_cost";
import { Dash, Fact, PicTake } from "./cost_kit";
import { DUR, durBy, from } from "./query_dur";
import { ALSO as DUR_ALSO } from "./query_dur";
import { srcOf, useAgg, useSrc } from "./totals";
import { cash, hrs, n1, pct, shortName, totalOf, usd } from "./topic_kit";
import type { MixRow } from "../components/storage_mix";
import type { TodayT } from "./today_hooks";
import type { ScreenProps } from "./registry";
import type { Row } from "../types";

interface Item { key: string; name: React.ReactNode; value: number; text: string }
interface Card { label: string; go: [string, string?]; value: string; note: React.ReactNode; items: Item[]; none?: string; more?: number; /** Nothing major in it: the page names it in one line instead of a card. */ quiet?: boolean; /** Not run: the line says why. */ why?: string }
const TOP = 3;
/** What counts as major: hours, shares of the spend or the storage, dollars. Under these a card is one word in the last line. */
const MAJOR = { waitH: 1, slowGb: 1, localGb: 100, startsADay: 5, shortRuns: 10, scanPct: 25, oldPct: 20, clonePct: 2, usd: 10, spendPct: 1 };

export function HomeCards({ p, t }: { p: ScreenProps; t: TodayT }) {
  const f = p.filters, by = p.findingsById, MIX = "sf_storage_monthly_by_type";
  useShapeNames(f.window, f.accountIds);
  const st = useFindingData(by[MIX] ? MIX : null, f.window, f.accountIds, 5000, null, true, ["row_kind:schema"]), mix = srcOf(MIX, st, !!by[MIX]);
  const dur = useAgg(DUR, f, by, ["warehouse_name"], "queries", DUR_ALSO), run = useSrc("sf_wh_started_by", f, by, 200), runAll = useAgg("sf_wh_started_by", f, by, ["warehouse_name"], "starts", ["short_runs"]);
  const pat = useSrc("sf_query_shape_names", f, by, 5000), kind = useSrc("sf_query_cost_by_statement_type", f, by), dt = useSrc("sf_dt_cost", f, by), prof = useSrc("sf_dt_refresh_profile", f, by);
  const load = useAgg("sf_qry_daily_by_warehouse", f, by, ["warehouse_name"], "blocked_s", ["queued_overload_s", "queued_provisioning_s", "compilation_s"]), disk = useAgg("sf_qry_daily_by_warehouse", f, by, ["warehouse_name"], "bytes_spilled_remote", ["bytes_spilled_local", "queries_spilling_remote"]);
  const scan = useAgg("sf_perf_table_scan_selectivity", f, by, ["table_name"], "exec_hours", ["partitions_scanned", "partitions_pruned", "queries"]);
  const over = useSrc("sf_wh_oversized", f, by), under = useSrc("sf_wh_undersized", f, by), fit = useSrc("sf_wh_adaptive_fit", f, by);
  const unread = useSrc("sf_storage_unused_tables", f, by), filled = useSrc("sf_storage_unread_table_writes", f, by);
  const sens = useSrc("sf_gov_sensitive_data_access", f, by);
  const wh = (name: string) => <ObjectLink kind="warehouse" id={name} name={name} goTo={p.goTo} />;
  const big = (v: number) => v >= MAJOR.usd && (t.spend.total.value == null || (100 * v) / Math.max(1, t.spend.total.value) >= MAJOR.spendPct);
  const none = (why: string | null) => ({ value: "–", note: why || "not in this export", items: [] as Item[], why: why || "not in this export" });

  const storage = (): Omit<Card, "label" | "go"> => {
    if (!mix.rows) return none(mix.why);
    const m = mixOf(mix.rows, mix.disc), gb = m.all.a + m.all.t + m.all.f + m.all.c, kept = m.all.t + m.all.f;
    return { value: m.all.usd != null ? `${cash(m.all.usd)} a month` : gbText(gb), note: `${gbText(gb)}; ${gb ? pct((100 * kept) / gb) : "0%"} of it Time Travel and Fail-safe`, none: "no stored data", more: m.dbs.length - TOP,
      items: m.dbs.slice(0, TOP).map((x) => { const g = x.a + x.t + x.f + x.c; return { key: x.name, name: <ObjectLink kind="database" id={x.name} name={x.name} goTo={p.goTo} />, value: g, text: x.usd != null ? cash(x.usd) : gbText(g) }; }) };
  };
  const lengths = (): Omit<Card, "label" | "go"> => {
    if (!dur.groups) return none(dur.why);
    const all = [...durBy(dur.groups, () => "x").values()][0], per = [...durBy(dur.groups, (g) => String(g.key[0] ?? ""))].filter(([, x]) => from(x, "5")).sort((a, b) => from(b[1], "30") - from(a[1], "30") || from(b[1], "5") - from(a[1], "5"));
    if (!all) return { quiet: true, value: "0", note: "no query ran on a warehouse", items: [] };
    return { quiet: !from(all, "30"), value: n1(from(all, "30"), "query", "queries"), note: `ran 30 minutes or more; ${fmtInt(from(all, "60"))} over an hour, ${fmtInt(from(all, "5"))} over 5 minutes`, none: "no query ran 5 minutes", more: per.length - TOP,
      items: per.slice(0, TOP).map(([k, x]) => ({ key: k, name: wh(k), value: from(x, "30") || from(x, "5"), text: from(x, "30") ? `${fmtInt(from(x, "30"))} over 30 min` : `${fmtInt(from(x, "5"))} over 5 min` })) };
  };
  const starts = (): Omit<Card, "label" | "go"> => {
    if (!run.rows || !runAll.groups) return none(run.why || runAll.why);
    const n = runAll.groups.reduce((a, g) => a + numOrZero(g.value), 0), short = runAll.groups.reduce((a, g) => a + numOrZero(g.also && g.also.short_runs), 0);
    const top = [...run.rows].sort((a, b) => numOrZero(b.starts) - numOrZero(a.starts)).slice(0, TOP);
    return { quiet: short < MAJOR.shortRuns && n < MAJOR.startsADay * t.dates.days, value: n1(n, "start"), note: `of ${n1(runAll.groups.length, "warehouse")}${short ? `; ${fmtInt(short)} ran under a minute, billed as one` : ""}`, none: "no start recorded", more: Math.max(0, run.total - TOP),
      items: top.map((r, i) => { const h = String(r.query_parameterized_hash || ""); return { key: String(i), value: numOrZero(r.starts), text: `${fmtInt(numOrZero(r.starts))} (${pct(numOrZero(r.start_share_pct))})`,
        name: <>{wh(String(r.warehouse_name))}{" by "}{r.user_name ? <ObjectLink kind="user" id={String(r.user_name)} name={String(r.user_name)} goTo={p.goTo} /> : "a user not recorded"}{h ? <>{", "}<button type="button" className="k-ob" onClick={() => openProfile(p.goTo, "shape", h)}>{shapeNameOf(h, r, f.window).name}</button></> : null}</> }; }) };
  };
  const queries = (): Omit<Card, "label" | "go"> => {
    const total = totalOf(kind, (r) => usd(r, "est_attributed_usd_list"));
    if (!pat.rows) return none(pat.why);
    const l = [...pat.rows].filter((r) => (usd(r, "est_usd_list") ?? 0) > 0).sort((a, b) => usd(b, "est_usd_list")! - usd(a, "est_usd_list")!);
    return { quiet: !l.length, value: total != null ? cash(total) : "–", note: "spend of all queries, idle time not in it", none: "no query with a spend", more: Math.max(0, pat.total - TOP),
      items: l.slice(0, TOP).map((r) => { const h = String(r.query_parameterized_hash || ""); return { key: h, name: <button type="button" className="k-ob" onClick={() => openProfile(p.goTo, "shape", h)}>{shapeNameOf(h, r, f.window).name}</button>, value: usd(r, "est_usd_list")!, text: cash(usd(r, "est_usd_list")!) }; }) };
  };
  const dynamic = (): Omit<Card, "label" | "go"> => {
    if (!dt.rows) return none(dt.why);
    if (!dt.rows.length) return { quiet: true, value: "0", note: "no dynamic table refreshed in this period", items: [] };
    const total = totalOf(dt, (r) => usd(r, "est_dt_usd_list")), of = new Map((prof.rows || []).map((r) => [String(r.dt_full_name), r])), hours = prof.rows ? prof.rows.reduce((a, r) => a + numOrZero(r.run_hours), 0) : null;
    const l = [...dt.rows].filter((r) => (usd(r, "est_dt_usd_list") ?? 0) > 0).sort((a, b) => usd(b, "est_dt_usd_list")! - usd(a, "est_dt_usd_list")!);
    return { quiet: total != null && !big(total), value: total != null ? cash(total) : "–", note: `refreshes of ${n1(dt.rows.length, "dynamic table")}${hours != null ? `, ${fmtInt(Math.round(hours))} h` : ""}`, none: "no refresh with a spend", more: l.length - TOP,
      items: l.slice(0, TOP).map((r) => { const x = of.get(String(r.dt_full_name)); return { key: String(r.dt_full_name), name: <><ObjectLink kind="table" id={String(r.dt_full_name)} name={shortName(r.dt_full_name)} goTo={p.goTo} />{x ? <small className="k-mut">{` ${fmtInt(numOrZero(x.refreshes_per_day))} a day`}</small> : null}</>, value: usd(r, "est_dt_usd_list")!, text: cash(usd(r, "est_dt_usd_list")!) }; }) };
  };
  const broken = (): Omit<Card, "label" | "go"> => {
    if (!t.tasks.rows && !t.copy.rows) return none(t.tasks.why || t.copy.why);
    if (t.tasks.cut || t.copy.cut) return none("the export cut the list");
    const c = t.counts, now = c.tasks + c.pipes + c.loads, part = c.tasksPart + c.pipesPart + c.loadsPart, lost = t.stream.filter((x) => x.lost).length;
    const list = [...t.taskList, ...t.pipeList].filter((x) => x.crit);
    return { quiet: !now && !lost, value: now ? `${n1(now, "thing")} ${now === 1 ? "fails" : "fail"}` : "0", note: [`${n1(c.tasks, "task")}, ${n1(c.pipes, "pipe")}`, part ? `${fmtInt(part)} more in part` : null, lost ? `${n1(lost, "stream")} lost data` : null].filter(Boolean).join("; "), none: "nothing fails now", more: list.length - TOP,
      items: list.slice(0, TOP).map((x) => ({ key: x.key, name: <><b>{x.name}</b> <small className="k-mut">{x.detail}</small></>, value: 0, text: "" })) };
  };
  const waits = (): Omit<Card, "label" | "go"> => {
    if (!load.groups) return none(load.why);
    const h = (g: Row, k: string) => (k === "blocked_s" ? numOrZero(g.value) : numOrZero(g.also && g.also[k])) / 3600;
    const l = load.groups.map((g) => ({ name: String(g.key[0] ?? ""), lock: h(g, "blocked_s"), slot: h(g, "queued_overload_s"), start: h(g, "queued_provisioning_s"), comp: h(g, "compilation_s") })).map((x) => ({ ...x, all: x.lock + x.slot + x.start })).filter((x) => x.all + x.comp > 0).sort((a, b) => b.all - a.all);
    const sum = (k: "lock" | "slot" | "start" | "comp" | "all") => l.reduce((a, x) => a + x[k], 0), w = (x: { lock: number; slot: number; start: number; comp: number }) => [x.lock >= 0.1 && `lock ${hrs(x.lock)}`, x.slot >= 0.1 && `slot ${hrs(x.slot)}`, x.start >= 0.1 && `start ${hrs(x.start)}`, x.comp >= 0.1 && `compile ${hrs(x.comp)}`].filter(Boolean).join(", ");
    return { quiet: sum("all") < MAJOR.waitH, value: hrs(sum("all")), note: `queries waited: locks ${hrs(sum("lock"))}, a free slot ${hrs(sum("slot"))}, the start ${hrs(sum("start"))}; compile ${hrs(sum("comp"))} apart`, none: "no query waited", more: l.length - TOP,
      items: l.slice(0, TOP).map((x) => ({ key: x.name, name: <>{wh(x.name)} <small className="k-mut">{w(x)}</small></>, value: x.all, text: hrs(x.all) })) };
  };
  const spill = (): Omit<Card, "label" | "go"> => {
    if (!disk.groups) return none(disk.why);
    const l = disk.groups.map((g) => ({ name: String(g.key[0] ?? ""), slow: numOrZero(g.value) / 1024 ** 3, local: numOrZero(g.also && g.also.bytes_spilled_local) / 1024 ** 3, n: numOrZero(g.also && g.also.queries_spilling_remote) })).filter((x) => x.slow + x.local > 0).sort((a, b) => b.slow - a.slow || b.local - a.local);
    const slow = l.reduce((a, x) => a + x.slow, 0), local = l.reduce((a, x) => a + x.local, 0), n = l.reduce((a, x) => a + x.n, 0);
    return { quiet: slow < MAJOR.slowGb && local < MAJOR.localGb, value: gbText(slow), note: `did not fit in memory and went to slow disk, ${n1(n, "query", "queries")}; ${gbText(local)} more to local disk`, none: "no query ran out of memory", more: l.length - TOP,
      items: l.slice(0, TOP).map((x) => ({ key: x.name, name: <>{wh(x.name)} <small className="k-mut">{`${gbText(x.local)} local`}</small></>, value: x.slow || x.local, text: x.slow ? gbText(x.slow) : `${gbText(x.local)} local` })) };
  };
  const scans = (): Omit<Card, "label" | "go"> => {
    if (!scan.groups) return none(scan.why);
    const l = scan.groups.map((g) => { const read = numOrZero(g.also && g.also.partitions_scanned), cut = numOrZero(g.also && g.also.partitions_pruned); return { name: String(g.key[0] ?? "").replace(/ \(\d+\)$/, ""), h: numOrZero(g.value), read, all: read + cut, q: numOrZero(g.also && g.also.queries) }; }).filter((x) => x.read > 0).sort((a, b) => b.h - a.h);
    const read = l.reduce((a, x) => a + x.read, 0), all = l.reduce((a, x) => a + x.all, 0);
    return { quiet: !all || (100 * read) / all < MAJOR.scanPct, value: all ? pct((100 * read) / all) : "–", note: "of the partitions of the tables that queries touched were read; the rest was skipped", none: "no scan recorded", more: l.length - TOP,
      items: l.slice(0, TOP).map((x) => ({ key: x.name, name: <><b>{x.name}</b> <small className="k-mut">{`${pct((100 * x.read) / x.all)} of it read`}</small></>, value: x.h, text: `${hrs(x.h)}` })) };
  };
  const sizes = (): Omit<Card, "label" | "go"> => {
    if (!over.rows && !under.rows) return none(over.why || under.why);
    const bad = (rows: Row[] | null) => (rows || []).filter((r) => r.status === "CRITICAL" || r.status === "WARN"), o = bad(over.rows), u = bad(under.rows), a = (fit.rows || []).filter((r) => r.verdict === "test_adaptive");
    const row = (r: Row, word: string, v: number, text: string) => ({ key: `${word}${r.warehouse_id}`, name: <>{wh(String(r.warehouse_name))} <small className="k-mut">{word}</small></>, value: v, text });
    const l = [...o.map((r) => row(r, `too large${r.suggested_size ? `, ${r.suggested_size} next` : ""}`, usd(r, "est_saving_usd_list") ?? 0, usd(r, "est_saving_usd_list") != null ? `saves ${cash(usd(r, "est_saving_usd_list")!)}` : "")).sort((x, y) => y.value - x.value).slice(0, 2),
      ...[...u].sort((x, y) => numOrZero(y.remote_spill_gb) - numOrZero(x.remote_spill_gb)).slice(0, 2).map((r) => row(r, "too small, spills", 0, gbText(numOrZero(r.remote_spill_gb)))),
      ...[...a].sort((x, y) => numOrZero(y.compute_credits) - numOrZero(x.compute_credits)).slice(0, 2).map((r) => row(r, "test as adaptive", 0, usd(r, "est_compute_usd_list") != null ? `${cash(usd(r, "est_compute_usd_list")!)} spend` : ""))];
    return { quiet: !l.length, value: n1(o.length + u.length, "warehouse"), note: `${fmtInt(o.length)} too large, ${fmtInt(u.length)} too small${fit.rows ? `; ${fmtInt(a.length)} worth a test as adaptive` : ""}`, none: "every judged size fits", items: l };
  };
  const table = (r: Row) => String(r.table_fqn || [r.database_name, r.schema_name, r.table_name].filter(Boolean).join("."));
  const top3 = (src: typeof unread, k: string, note: string, unit: string): Omit<Card, "label" | "go"> => {
    if (!src.rows) return none(src.why);
    const total = totalOf(src, (r) => usd(r, k)), l = [...src.rows].filter((r) => (usd(r, k) ?? 0) > 0).sort((a, b) => usd(b, k)! - usd(a, k)!);
    return { quiet: !l.length || (total != null && total < MAJOR.usd), value: src.rows.length && total == null ? "–" : `${cash(total ?? 0)}${unit}`, note: `${n1(src.total, "table")}, ${note}`, none: "none found", more: src.total - TOP, items: l.slice(0, TOP).map((r, i) => ({ key: String(i), name: <ObjectLink kind="table" id={table(r)} name={shortName(table(r))} goTo={p.goTo} />, value: usd(r, k)!, text: cash(usd(r, k)!) })) };
  };
  /** The schemas that hold the most of one part of storage, with what it costs a month. */
  const part = (k: "c" | "tf", note: string): Omit<Card, "label" | "go"> => {
    if (!mix.rows) return none(mix.why);
    const m = mixOf(mix.rows, mix.disc), of = (x: MixRow) => (k === "c" ? x.c : x.t + x.f), size = (x: MixRow) => x.a + x.t + x.f + x.c, money = (x: MixRow) => (x.usd != null && size(x) ? (x.usd * of(x)) / size(x) : null);
    const l = m.schemas.filter((x) => of(x) > 0).sort((a, b) => of(b) - of(a)), total = money(m.all);
    return { quiet: !l.length || !size(m.all) || (100 * of(m.all)) / size(m.all) < (k === "c" ? MAJOR.clonePct : MAJOR.oldPct), value: total != null ? `${cash(total)} a month` : gbText(of(m.all)), note: `${gbText(of(m.all))}; ${note}`, none: "none", more: l.length - TOP, items: l.slice(0, TOP).map((x) => ({ key: x.name, name: <ObjectLink kind="schema" id={x.name} name={x.name} goTo={p.goTo} />, value: of(x), text: money(x) != null ? cash(money(x)!) : gbText(of(x)) })) };
  };
  const sensitive = (): Omit<Card, "label" | "go"> => {
    if (!sens.rows) return none(sens.why);
    if (sens.cut) return none("the export cut the list");
    const open = sens.rows.filter((r) => String(r.unmasked_columns || "").trim() !== "" && String(r.user_name).toUpperCase() !== "SYSTEM"), by = new Map<string, number>();
    open.forEach((r) => by.set(String(r.table_fqn), (by.get(String(r.table_fqn)) || 0) + numOrZero(r.queries)));
    const l = [...by].sort((a, b) => b[1] - a[1]), reads = l.reduce((a, x) => a + x[1], 0);
    return { quiet: !reads, value: n1(reads, "read"), note: `of real sensitive values, in ${n1(l.length, "table")}, by ${n1(new Set(open.map((r) => r.user_name)).size, "user")}`, none: "no read of an unmasked sensitive column", more: l.length - TOP, items: l.slice(0, TOP).map(([k, v]) => ({ key: k, name: <ObjectLink kind="table" id={k} name={shortName(k)} goTo={p.goTo} />, value: v, text: fmtInt(v) })) };
  };
  const signIns = (): Omit<Card, "label" | "go"> => {
    if (!t.people) return none(t.noMfa.why);
    const l = [...(t.noMfa.rows || [])].filter((r) => r.status === "CRITICAL" || r.status === "WARN").sort((a, b) => Number(b.status === "CRITICAL") - Number(a.status === "CRITICAL"));
    return { quiet: !t.people.passwordOnly, value: n1(t.people.passwordOnly, "person", "people"), note: `sign in with only a password; ${fmtInt(t.people.admins)} are admins`, none: "nobody", more: l.length - TOP, items: l.slice(0, TOP).map((r) => ({ key: String(r.user_name), name: <ObjectLink kind="user" id={String(r.user_name)} name={String(r.user_name)} goTo={p.goTo} />, value: 0, text: "" })) };
  };
  const aiSpend = (): Omit<Card, "label" | "go"> => {
    const svc = t.change.movers ? t.change.movers.all.filter((x) => x.svc === "AI_SERVICES").concat(t.change.movers.all.filter((x) => x.svc === "AI_INFERENCE")).slice(0, 1) : null, more = t.change.movers ? t.change.movers.all.filter((x) => /CORTEX/.test(x.svc) && x.cur > 0) : [];
    if (!svc) return none(t.change.why);
    const now = svc.reduce((a, x) => a + x.cur, 0), was = svc.reduce((a, x) => a + x.prev, 0);
    return { quiet: !big(now) && !big(Math.abs(now - was)), value: cash(now), note: `AI services, ${now >= was ? "+" : "−"}${cash(Math.abs(now - was))} on the period before`, none: "no AI service was billed", items: [...svc, ...more].sort((a, b) => b.cur - a.cur).slice(0, TOP).filter((x) => x.cur > 0).map((x) => ({ key: x.svc, name: serviceWords(x.svc), value: x.cur, text: cash(x.cur) })) };
  };
  const limits = (): Omit<Card, "label" | "go"> => {
    const ns = t.lim.noStop;
    if (ns.n == null) return none(ns.usd.why);
    const l = ns.names.filter((x) => x.flagged).sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0));
    return { quiet: !ns.n, value: n1(ns.n, "warehouse"), note: `of ${fmtInt(ns.of || 0)} have no limit that stops them${ns.usd.value != null ? `; ${cash(ns.usd.value)} of spend` : ""}`, none: "a limit stops every one", more: l.length - TOP, items: l.slice(0, TOP).map((x) => ({ key: x.id, name: wh(x.name), value: x.usd ?? 0, text: x.usd != null ? cash(x.usd) : "" })) };
  };
  const role = p.role, cards: (Card & { loading: boolean })[] = [
    { label: "How long queries ran", go: ["compute-queries", "dur"], loading: dur.loading, ...lengths() },
    { label: "What queries waited for", go: ["compute-waiting"], loading: load.loading, ...waits() },
    { label: "Memory: spilled to disk", go: role === "cto" ? ["compute-warehouses"] : ["compute-slow"], loading: disk.loading, ...spill() },
    { label: "What starts warehouses", go: role === "cto" ? ["compute-warehouses"] : ["compute-warehouses", "starts"], loading: run.loading || runAll.loading, ...starts() },
    { label: "Warehouse size", go: role === "cto" ? ["compute-warehouses"] : ["compute-warehouses", "size"], loading: over.loading || under.loading || fit.loading, ...sizes() },
    { label: "Costliest queries", go: ["compute-queries"], loading: pat.loading || kind.loading, ...queries() },
    { label: "Storage", go: ["obj-storage"], loading: mix.loading, ...storage() },
    { label: "Time Travel & Fail-safe", go: ["obj-storage", role === "cto" ? undefined : "hist"], loading: mix.loading, ...part("tf", "old versions and the 7 fixed days after them") },
    { label: "Kept for clones", go: ["obj-storage", role === "cto" ? undefined : "rew"], loading: mix.loading, ...part("c", "deleted, but a clone still holds it") },
    { label: "Stored, nobody reads", go: role === "cto" ? ["cost-waste"] : ["obj-cleanup", "unread"], loading: unread.loading, ...top3(unread, "est_storage_usd_month", "storage of every unread table", " a month") },
    { label: "Loaded, nobody reads", go: role === "cto" ? ["cost-waste"] : ["obj-cleanup", "fill"], loading: filled.loading, ...top3(filled, "est_write_usd_list", "compute that writes them", "") },
    { label: "Tables scanned", go: role === "cto" ? ["compute-queries"] : ["compute-slow"], loading: scan.loading, ...scans() },
    { label: "Sensitive data read", go: ["gov-sensitive"], loading: sens.loading, ...sensitive() },
    { label: "Who can get in", go: ["acc-users"], loading: false, ...signIns() },
    { label: "Nothing stops the spend", go: ["cost-contract"], loading: t.lim.noStop.usd.loading, ...limits() },
    { label: "AI", go: role === "cto" ? ["compute-overview"] : ["compute-ai"], loading: false, ...aiSpend() },
    { label: "Dynamic tables", go: ["pipe-dynamic", "spend"], loading: dt.loading || prof.loading, ...dynamic() },
    { label: "Broken now", go: ["today", "broken"], loading: false, ...broken() },
  ];
  const groups: [string, number][] = [["Queries and warehouses", 0], ["Storage", 6], ["Sensitive data, access, AI, limits and pipelines", 12]];
  const on = (c: (typeof cards)[0]) => c.loading || (!c.quiet && !c.why), quiet = cards.filter((c) => !c.loading && c.quiet && !c.why), gone = cards.filter((c) => !c.loading && c.why);
  return <>{groups.map(([title, from0]) => (cards.slice(from0, from0 + 6).some(on) ? (
    <section className="k-sec" key={title}>
      <div className="k-take"><div><h2>{title}</h2></div></div>
      <div className="k-wcards">{cards.slice(from0, from0 + 6).filter(on).map((c, at) => {
        const max = Math.max(1, ...c.items.map((x) => x.value));
        return (
          <article className="k-wcard" key={c.label} style={{ borderTopColor: kindColour(at) }}>
            <button type="button" className="k-wt" onClick={() => p.goTo({ tab: c.go[0], subtab: c.go[1] })}>{c.label} →</button>
            <div className="k-wv"><b>{c.loading ? "…" : c.value}</b><small>{c.loading ? "" : c.note}</small></div>
            {!c.loading && <ul>{c.items.map((x, i) => <li key={x.key}><span className="k-wn">{x.name}</span><b>{x.text}</b>{x.value > 0 && <i style={{ width: `${Math.max(2, (100 * x.value) / max)}%`, background: kindColour(at + i * 3) }} />}</li>)}
              {!c.items.length && c.none && c.value !== "–" && <li className="k-xs k-mut">{c.none}</li>}
              {c.items.length > 0 && (c.more || 0) > 0 && <li className="k-xs k-mut">{`${fmtInt(c.more!)} more`}</li>}</ul>}
          </article>
        );
      })}</div>
    </section>
  ) : null))}
  {(quiet.length > 0 || gone.length > 0) && <p className="k-sm k-mut">{[quiet.length ? `Nothing major: ${quiet.map((c) => c.label).join(", ")}.` : "", gone.length ? `Not shown: ${gone.map((c) => `${c.label} (${c.why})`).join(", ")}.` : ""].filter(Boolean).join(" ")}</p>}</>;
}

/** What moved the spend: the largest changes per service, before and now. */
export function Moved({ p, t }: { p: ScreenProps; t: TodayT }) {
  const mv = t.change.movers;
  if (!mv) return null;
  const l = [...mv.all].filter((g) => Math.abs(g.delta) >= 0.5).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 6);
  if (!l.length) return null;
  return (
    <section className="k-sec">
      <PicTake title={`${serviceWords(l[0].svc)} moved the spend most: ${l[0].delta >= 0 ? "+" : "−"}${cash(Math.abs(l[0].delta))}`} of={`${t.dates.days} days against the ${t.dates.days} before`} />
      <ChangeBars rows={[...l].sort((a, b) => Math.max(b.cur, b.prev) - Math.max(a.cur, a.prev)).map((g) => ({ key: g.svc, name: serviceWords(g.svc), before: g.prev, now: g.cur, hot: g === l[0] }))} fmt={cash} words={["before", "now"]} label="Spend per service, before and now" />
      <button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "cost-change" })}>Spend &amp; change</button>
    </section>
  );
}

/** The two performance figures at the top of the home page. */
export function SpeedFacts({ p }: { p: ScreenProps }) {
  const load = useAgg("sf_qry_daily_by_warehouse", p.filters, p.findingsById, ["warehouse_name"], "blocked_s", ["queued_overload_s", "queued_provisioning_s"]), dur = useAgg(DUR, p.filters, p.findingsById, ["warehouse_name"], "queries", DUR_ALSO);
  const h = (k: string) => (load.groups || []).reduce((a, g) => a + (k === "blocked_s" ? numOrZero(g.value) : numOrZero(g.also && g.also[k])), 0) / 3600, lock = h("blocked_s"), slot = h("queued_overload_s"), start = h("queued_provisioning_s");
  const all = [...durBy(dur.groups || [], () => "x").values()][0];
  return (
    <>
      <Fact k="Queries waited" scope="acct" v={load.loading ? "…" : load.groups ? hrs(lock + slot + start) : <Dash why={load.why} />} n={load.groups ? `a free slot ${hrs(slot)}, locks ${hrs(lock)}, the start ${hrs(start)}` : undefined} onClick={() => p.goTo({ tab: "compute-waiting" })} />
      <Fact k="Ran 30 minutes or more" scope="acct" v={dur.loading ? "…" : dur.groups ? n1(all ? from(all, "30") : 0, "query", "queries") : <Dash why={dur.why} />} n={all ? `${fmtInt(from(all, "60"))} over an hour` : undefined} onClick={() => p.goTo({ tab: "compute-queries", subtab: p.role === "cto" ? undefined : "dur" })} />
    </>
  );
}
