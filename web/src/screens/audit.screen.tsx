// web/src/screens/audit.screen.tsx -- Audit: Events, Admins, Changes, Who did what. A check that cannot name a cause says so.
import { fmtDayShort, fmtInt } from "../format";
import { CxTable } from "../components/cx";
import { DayBars } from "../components/pics";
import { DrawerBus } from "../components/drawer";
import { LoadingRows } from "../components/kit";
import { numOrZero } from "../components/hooks";
import { Gone } from "./cost_kit";
import { missing } from "./headline";
import { datesOf, useAgg, useSrc, windowDayList } from "./totals";
import { B, MainTab, GoPart, Section, SubTab, checksPart, idsOf, n1, say, shortName, sumOf, tab } from "./topic_kit";
import type { Block, Col } from "./topic_kit";
import { explorerPart } from "./obj_parts";
import { bars, countFact, flagged, mainPart } from "./main_part";
import { Fact, money } from "./cost_kit";
import { isOn, kindOfUser, num } from "./today_data";
import type { Screen, ScreenProps } from "./registry";
import type { Row } from "../types";

const U: Col = { k: "user_name", label: "Who", link: "user" };
const WHY: Col = { k: "reasons", label: "To know", width: "minmax(180px, 2fr)" };
const ROLE: Col = { k: "role_name", label: "Role", link: "role" };
const openTo = (id: string, col: string, val: unknown, label?: string) => () => DrawerBus.open({ id, col, val: String(val), label: label || String(val) } as any);
const day = (v: unknown) => (v ? String(v).slice(0, 10) : null);

// ─────────── Admins
const HOLD = "sf_sec_admin_role_holders";
const A_SIGN: Block[] = [
  { id: "sf_audit_admin_signins", noun: ["admin", "admins"], sort: "password_only_logins", cols: [U, { k: "admin_roles", label: "Admin roles" }, { k: "logins", label: "Sign-ins" }, { k: "failures", label: "Failed" }, { k: "password_only_logins", label: "Password only" }, { k: "night_logins", label: "At night" }, { k: "ips", label: "Addresses" }, { k: "client_types", label: "From" }, { k: "last_login", label: "Last" }, WHY] },
  { id: "sf_audit_admin_sessions", noun: ["session", "sessions"], sort: "longest_open_hours", cols: [U, { k: "authentication_method", label: "Signed in with" }, { k: "sessions", label: "Sessions" }, { k: "open_sessions", label: "Open now" }, { k: "longest_open_hours", label: "Longest open" }, { k: "abandoned", label: "Left open" }, { k: "client_apps", label: "From" }, { k: "last_session", label: "Last" }, WHY] },
];
const A_WORK: Block[] = [{ id: "sf_govx_admin_role_daily_use", noun: ["user and role", "users and roles"], sort: "queries", cols: [U, { k: "user_type", label: "Kind" }, ROLE, { k: "work_kind", label: "Work" }, { k: "queries", label: "Queries" }, { k: "active_days", label: "Days" }, { k: "elapsed_hours", label: "Run time" }, { k: "query_types", label: "What", width: "minmax(160px, 1.6fr)" }, { k: "last_query", label: "Last", kind: "day" }, WHY] }];
const A_ALL: Block[] = [{ id: HOLD, noun: ["holder", "holders"], n: 40, keep: (r) => !isOn(r.is_disabled), cols: [U, { k: "user_type", label: "Kind" }, { k: "admin_role", label: "Admin role", link: "role" }, { k: "grant_path", label: "Through", width: "minmax(160px, 1.6fr)" }, { k: "default_role_is_admin", label: "Works as admin by default" }, { k: "has_mfa", label: "Has MFA" }, { k: "password_without_mfa", label: "Password, no MFA" }, { k: "days_since_login", label: "Days since sign-in" }, { k: "is_disabled", label: "Disabled" }, WHY], title: (rows) => `${n1(new Set(rows.map((r) => r.user_name)).size, "user")} hold admin power` }];
const A_IDS = idsOf(A_ALL, A_SIGN, A_WORK);
const admins: Screen = {
  topic: "audit-admins",
  parts: [mainPart("audit-admins", [HOLD, "sf_audit_admin_signins", "sf_govx_admin_role_daily_use"], A_IDS, (rd) => {
    const h = rd(HOLD), si = rd("sf_audit_admin_signins"), wk = rd("sf_govx_admin_role_daily_use"), rows = (h.rows || []).filter((r) => !isOn(r.is_disabled)), users = [...new Set(rows.map((r) => String(r.user_name)))], pw = rows.filter((r) => isOn(r.password_without_mfa)), full = pw.filter((r) => r.admin_role === "ACCOUNTADMIN"), one = full[0] || pw[0], s = [...(si.rows || [])].sort((a, b) => (num(b.logins) ?? 0) - (num(a.logins) ?? 0)), data = flagged(wk.rows).filter((r) => kindOfUser(r.user_type, r.user_name) !== "system");
    const pwU = new Set(pw.map((r) => r.user_name)), aa = new Set(rows.filter((r) => r.admin_role === "ACCOUNTADMIN").map((r) => r.user_name)).size;
    return {
      h: !h.rows ? missing("Who has admin power", h.why) : one ? say(kindOfUser(one.user_type, one.user_name) === "person" ? "Person " : "User ", B(String(one.user_name)), full.length ? " has full admin rights and " : ` has ${one.admin_role} and `, B("only a password"), ...(pwU.size > 1 ? [`; ${fmtInt(pwU.size)} admins in all`] : []), ".") : say(B(n1(users.length, "user")), " hold admin power, each with a second step."),
      facts: [{ k: "Hold full admin (ACCOUNTADMIN)", v: countFact(h, aa), n: `${n1(users.length, "user")} hold any admin role`, part: "all" }, { k: "Admins with a password and no MFA", v: countFact(h, pwU.size), part: "all" }, { k: "Work on data with admin rights", v: countFact(wk, new Set(data.map((r) => r.user_name)).size, "users"), n: wk.rows ? `${fmtInt(sumOf(data, (r) => num(r.queries)) ?? 0)} queries` : undefined, part: "work" }],
      title: s[0] ? `${s[0].user_name} signed in most: ${fmtInt(num(s[0].logins) ?? 0)} times` : "How admins sign in", of: "Striped: some sign-ins with only a password", go: ["signins", "How they sign in"],
      picture: bars(s.slice(0, 8).map((r) => ({ key: String(r.user_name), label: String(r.user_name), value: num(r.logins) ?? 0, valueText: n1(num(r.logins) ?? 0, "sign-in"), share: `${fmtInt(num(r.password_only_logins) ?? 0)} password only, ${fmtInt(num(r.night_logins) ?? 0)} at night; ${r.admin_roles || ""}`, tone: (num(r.password_only_logins) ?? 0) > 0 ? "hatch" as const : "c1" as const, onClick: openTo("sf_audit_admin_signins", "user_name", r.user_name) })), "Admin sign-ins", si, 200),
    };
  }), tab("signins", "How they sign in", A_SIGN), tab("work", "Work as an admin", A_WORK), tab("all", "Everyone with admin power", A_ALL), checksPart("audit-admins", A_IDS)],
  replaces: { "audit.admins": "main" },
};

// ─────────── Changes
const GRANT = "sf_sec_privileged_grant_changes", CONF = "sf_sec_security_config_changes", DDL = "sf_audit_object_ddl_timeline", GACT = "sf_audit_grant_activity";
const C_WHO: Block[] = [
  { id: CONF, noun: ["user and change", "users and changes"], sort: "statements", cols: [U, ROLE, { k: "change_kind", label: "Changed" }, { k: "statements", label: "Times" }, { k: "query_types", label: "How" }, { k: "first_change", label: "First", kind: "day" }, { k: "last_change", label: "Last", kind: "day" }, WHY] },
  { id: GACT, noun: ["row", "rows"], sort: "grants", keyCol: "granted_by", cols: [{ k: "granted_by", label: "By" }, { k: "change_kind", label: "Change" }, { k: "privilege", label: "Right" }, { k: "granted_on", label: "On" }, { k: "grantee_name", label: "To" }, { k: "grants", label: "Grants" }, { k: "with_grant_option", label: "May pass on" }, { k: "last_change", label: "Last", kind: "day" }, WHY] },
];
const C_ALL: Block[] = [
  { id: GRANT, noun: ["change", "changes"], sort: "change_time", n: 40, keyCol: "grantee", cols: [{ k: "change_time", label: "When", kind: "text" }, { k: "change_type", label: "Change" }, { k: "change_kind", label: "Kind" }, { k: "grantee", label: "Given to" }, { k: "privilege", label: "Right" }, { k: "object_name", label: "On" }, { k: "granted_by_role", label: "By role", link: "role" }, WHY], title: (rows) => { const g = rows.filter((r) => r.change_type === "GRANTED"); return `${n1(g.length, "strong right")} given, ${fmtInt(rows.length - g.length)} taken back`; } },
  { id: DDL, noun: ["row", "rows"], sort: "usage_date", n: 40, cols: [{ k: "usage_date", label: "Day" }, U, ROLE, { k: "operation", label: "Did" }, { k: "object_domain", label: "To" }, { k: "objects", label: "Objects" }, { k: "statements", label: "Statements" }, { k: "sample_objects", label: "For example", width: "minmax(160px, 1.6fr)" }, WHY] },
];
const C_IDS = idsOf(C_WHO, C_ALL);
/** A strong right that was given and, as far as the rows say, not taken back afterwards. */
export function stillOpen(rows: Row[]): Row[] {
  return rows.filter((r) => r.change_type === "GRANTED" && !rows.some((x) => x.change_type === "REVOKED" && x.grantee === r.grantee && x.privilege === r.privilege && (x.object_name ?? "") === (r.object_name ?? "") && String(x.change_time) > String(r.change_time)));
}
function ChangesMain(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, g = useSrc(GRANT, f, by), c = useSrc(CONF, f, by), d = useSrc(DDL, f, by), dates = datesOf(p.meta, f.window);
  const crit = (g.rows || []).filter((r) => r.status === "CRITICAL" && r.change_type === "GRANTED"), open = stillOpen(g.rows || []).filter((r) => r.status === "CRITICAL"), off = flagged(c.rows), pub = (g.rows || []).filter((r) => String(r.grantee).toUpperCase() === "PUBLIC"), pubOpen = stillOpen(pub);
  const drops = new Map<string, number>(), dropper = new Map<string, Map<string, number>>();
  (d.rows || []).filter((r) => r.operation === "DROP").forEach((r) => { const k = day(r.usage_date)!, n = num(r.objects) ?? 0; drops.set(k, (drops.get(k) || 0) + n); if (!dropper.has(k)) dropper.set(k, new Map()); const m = dropper.get(k)!; m.set(String(r.user_name), (m.get(String(r.user_name)) || 0) + n); });
  const marks = [...crit.map((r) => ({ d: day(r.change_time), t: `${r.grantee}: ${r.privilege || r.change_kind}${r.object_name ? ` on ${shortName(r.object_name)}` : ""}`, id: GRANT, col: "grantee", val: r.grantee, bad: open.includes(r) })), ...off.filter((r) => r.status === "CRITICAL").map((r) => ({ d: day(r.last_change), t: `${r.user_name}: ${String(r.change_kind).toLowerCase().replace(/_/g, " ")}`, id: CONF, col: "user_name", val: r.user_name, bad: true }))].filter((m) => m.d).sort((a, b) => a.d!.localeCompare(b.d!));
  const topDay = [...drops].sort((a, b) => b[1] - a[1])[0], all = d.rows && !d.cut ? sumOf(d.rows, (r) => num(r.objects)) : null;
  const h = !g.rows ? missing("What changed", g.why) : crit.length ? say(B(`${fmtInt(open.length)} of ${fmtInt(crit.length)}`), ` new critical admin right${crit.length === 1 ? "" : "s"} ${open.length === 1 ? "is" : "are"} `, B("still open"), ".") : say("No critical admin right was given in this period", ...(off.length ? ["; ", B(n1(off.length, "protection change")), " to look at"] : []), ".");
  return (
    <MainTab p={p} topic="audit-changes" ids={C_IDS} h={h} loading={g.loading || c.loading || d.loading} rule="critical first, then warning."
      facts={<>
        <Fact k="Changes to protections" v={c.rows ? fmtInt(off.length) : money(null, c.why)} n={off[0] ? `most by ${[...new Set(off.map((r) => r.user_name))].slice(0, 2).join(", ")}` : undefined} onClick={() => p.goTo({ tab: "audit-changes", subtab: "who" })} />
        <Fact k="Open to everyone, given in this period" v={g.rows ? n1(pubOpen.length, "grant") : money(null, g.why)} n={pub.length ? `${fmtInt(pub.length)} changes of role PUBLIC` : undefined} onClick={() => p.goTo({ tab: "audit-changes", subtab: "all" })} />
        <Fact k={`Changes to objects, ${dates.days} days`} v={all != null ? fmtInt(all) : money(null, d.why || "the list is cut")} n={topDay ? `${fmtInt([...drops.values()].reduce((a, x) => a + x, 0))} dropped` : undefined} onClick={() => p.goTo({ tab: "audit-changes", subtab: "days" })} />
      </>}
      title={marks.length ? `${n1(marks.length, "critical change")}${marks.length > 1 ? ` between ${fmtDayShort(marks[0].d!)} and ${fmtDayShort(marks[marks.length - 1].d!)}` : ""}` : "No critical change"} go={<GoPart p={p} topic="audit-changes" part="days">Every kind, per day</GoPart>}
      picture={<>
        {marks.length > 0 && <CxTable ariaLabel="Critical changes" noun="changes" n={8} cols={[{ label: "Day", width: "90px" }, { label: "Who and what", width: "minmax(260px, 3fr)" }, { label: "Now" }]} rows={marks.map((m, i) => ({ key: String(i), status: "critical", onOpen: openTo(m.id, m.col, m.val), cells: [fmtDayShort(m.d!), m.t, m.bad ? "still open" : "taken back"] }))} />}
        {drops.size > 0 && <><h3 className="k-tk-h3">{topDay ? `Objects dropped: most on ${fmtDayShort(topDay[0])}, ${fmtInt(topDay[1])} by ${[...dropper.get(topDay[0])!].sort((a, b) => b[1] - a[1])[0][0]}` : "Objects dropped"}</h3><DayBars days={windowDayList(p.meta, f.window, drops.keys()).map((x) => ({ day: x, value: drops.get(x) || 0 }))} unit="objects dropped" partial={dates.partialDay} label="Objects dropped a day" height={60} /></>}
        {!marks.length && !drops.size && (g.rows ? <p className="k-sm k-mut k-none">The checks ran and found none.</p> : <Gone title="Changes are not shown" why={g.why} />)}</>} />
  );
}
function Days(p: ScreenProps) {
  const a = useAgg(DDL, p.filters, p.findingsById, ["usage_date", "operation"], "objects"), dates = datesOf(p.meta, p.filters.window), ops = [...new Set((a.groups || []).map((g) => String(g.key[1])))].sort(), m = new Map((a.groups || []).map((g) => [`${day(g.key[0])}|${g.key[1]}`, numOrZero(g.value)])), days = windowDayList(p.meta, p.filters.window, (a.groups || []).map((g) => day(g.key[0])!));
  return (
    <SubTab p={p} title={a.loading ? "…" : !a.groups ? "Changes by day are not shown" : `${fmtInt([...m.values()].reduce((x, y) => x + y, 0))} objects changed, by what was done`}>
      {a.loading ? <LoadingRows rows={4} /> : !a.groups ? <Gone title="Not shown" why={a.why} /> : ops.map((o) => <Section key={o} title={`${o.charAt(0)}${o.slice(1).toLowerCase()}: ${fmtInt(days.reduce((x, d) => x + (m.get(`${d}|${o}`) || 0), 0))}`}><DayBars days={days.map((d) => ({ day: d, value: m.get(`${d}|${o}`) || 0 }))} unit="objects" partial={dates.partialDay} label={`${o} a day`} height={60} /></Section>)}
    </SubTab>
  );
}
const changes: Screen = { topic: "audit-changes", parts: [{ key: "main", label: "Overview", View: ChangesMain }, { key: "days", label: "Per day", View: Days }, tab("who", "Who", C_WHO), tab("all", "All rows", C_ALL), checksPart("audit-changes", C_IDS)], replaces: { "audit.changes": "main" } };

// ─────────── Events: everything above in one list of what happened when
interface Ev { d: string | null; until: string | null; who: string; what: string; crit: boolean; id: string; col: string; val: string }
function useEvents(p: ScreenProps) {
  const f = p.filters, by = p.findingsById, a = useSrc("sf_secx_user_auth_state", f, by), g = useSrc(GRANT, f, by), c = useSrc(CONF, f, by), n = useSrc("sf_sec_new_login_sources", f, by), l = useSrc("sf_sec_failed_logins", f, by), m = useSrc("sf_sec_data_movement_violations", f, by);
  const list: Ev[] = [
    ...(a.rows || []).filter((r) => isOn(r.mfa_bypass_active)).map((r): Ev => ({ d: null, until: day(r.mfa_bypass_until), who: String(r.user_name), what: "skips the second sign-in step (MFA)", crit: r.status === "CRITICAL", id: a.id || "sf_secx_user_auth_state", col: "user_name", val: String(r.user_name) })),
    ...flagged(g.rows).map((r): Ev => ({ d: day(r.change_time), until: null, who: String(r.grantee), what: grantWords(r), crit: r.status === "CRITICAL", id: GRANT, col: "grantee", val: String(r.grantee) })),
    ...flagged(c.rows).map((r): Ev => ({ d: day(r.last_change), until: null, who: String(r.user_name), what: `changed ${String(r.change_kind).toLowerCase().replace(/_/g, " ")}`, crit: r.status === "CRITICAL", id: CONF, col: "user_name", val: String(r.user_name) })),
    ...flagged(n.rows).map((r): Ev => ({ d: day(r.first_seen), until: null, who: String(r.user_name), what: `signed in from a new address, ${n1(num(r.logins) ?? 0, "time")}`, crit: r.status === "CRITICAL", id: "sf_sec_new_login_sources", col: "user_name", val: String(r.user_name) })),
    ...flagged(l.rows).map((r): Ev => ({ d: day(r.last_failure), until: null, who: String(r.user_name), what: `${n1(num(r.failed_logins) ?? 0, "failed sign-in")}${isOn(r.success_after_failures) ? ", then one worked" : ""}`, crit: r.status === "CRITICAL", id: "sf_sec_failed_logins", col: "user_name", val: String(r.user_name) })),
    ...flagged(m.rows).map((r): Ev => ({ d: day(r.last_seen), until: null, who: String(r.user_name), what: `tried to move data: ${String(r.movement_type).toLowerCase().replace(/_/g, " ")}`, crit: r.status === "CRITICAL", id: "sf_sec_data_movement_violations", col: "user_name", val: String(r.user_name) })),
  ].sort((x, y) => Number(!!y.until) - Number(!!x.until) || Number(y.crit) - Number(x.crit) || String(y.d).localeCompare(String(x.d)) || x.who.localeCompare(y.who));
  const srcs: [string, ReturnType<typeof useSrc>][] = [["Who skips MFA", a], ["Strong rights given", g], ["Protections changed", c], ["New sign-in addresses", n], ["Failed sign-ins", l], ["Blocked data moves", m]];
  return { list, srcs, loading: srcs.some(([, s]) => s.loading) };
}
/** The one named is the one who got the right or lost it, never the one who gave it. */
export const grantWords = (r: Row): string => `${r.change_type === "REVOKED" ? "lost" : "was given"} ${r.privilege || String(r.change_kind).replace(/_/g, " ")}${r.object_name ? ` on ${shortName(r.object_name)}` : ""}${r.granted_by_role ? ` by ${r.granted_by_role}` : ""}`;
const EvTable = ({ list, n }: { list: Ev[]; n: number }) => <CxTable ariaLabel="Events" noun="events" n={n} empty="The checks ran and flag nothing." cols={[{ label: "Day", width: "110px" }, { label: "Who", width: "minmax(160px, 1fr)" }, { label: "What happened", width: "minmax(280px, 3fr)" }]} rows={list.map((e, i) => ({ key: String(i), status: e.crit ? "critical" : "warn", onOpen: openTo(e.id, e.col, e.val), cells: [e.until ? `until ${fmtDayShort(e.until)}` : e.d ? fmtDayShort(e.d) : "now", <b key="w">{e.who}</b>, e.what] }))} />;
const E_IDS = [GRANT, CONF, "sf_secx_user_auth_state", "sf_sec_new_login_sources", "sf_sec_failed_logins", "sf_sec_data_movement_violations"];
function EventsMain(p: ScreenProps) {
  const e = useEvents(p), by = e.list.find((x) => x.until), crit = e.list.filter((x) => x.crit), ran = e.srcs.filter(([, s]) => s.rows).length, m = new Map<string, number>(); e.list.forEach((x) => m.set(x.who, (m.get(x.who) || 0) + 1)); const top = [...m].sort((a, b) => b[1] - a[1])[0];
  const h = !ran ? missing("What happened", e.srcs[0][1].why) : by ? say("User ", B(by.who), " skips the second sign-in step until ", B(fmtDayShort(by.until!)), ".") : crit.length ? say(B(n1(crit.length, "critical event")), "; the latest: ", B(crit[0].who), ` ${crit[0].what}.`) : say("No critical event in this period.");
  return <MainTab p={p} topic="audit-events" ids={E_IDS} h={h} loading={e.loading} rule="critical first, then warning."
    facts={<><Fact k="Critical events" v={ran ? fmtInt(crit.length) : money(null, "not in this export")} n={`${fmtInt(e.list.length)} events in all`} onClick={() => p.goTo({ tab: "audit-events", subtab: "all" })} /><Fact k="Most events of one name" v={top ? fmtInt(top[1]) : "none"} n={top ? top[0] : undefined} /><Fact k="Kinds of event recorded" v={`${fmtInt(ran)} of ${fmtInt(e.srcs.length)}`} n="what is missing is under What is not recorded" onClick={() => p.goTo({ tab: "audit-events", subtab: "gaps" })} /></>}
    title={crit.length ? `${n1(crit.length, "critical event")}, then warnings, the latest first` : "Events, the latest first"} go={<GoPart p={p} topic="audit-events" part="all">All events</GoPart>} picture={<EvTable list={e.list.slice(0, 10)} n={10} />} />;
}
function EventsAll(p: ScreenProps) { const e = useEvents(p); return <SubTab p={p} title={e.loading ? "…" : `${n1(e.list.length, "event")} worth a look`}><section className="k-sec">{e.loading ? <LoadingRows rows={6} /> : <EvTable list={e.list} n={50} />}</section></SubTab>; }
function Gaps(p: ScreenProps) {
  const e = useEvents(p);
  return <SubTab p={p} title={e.loading ? "…" : `${fmtInt(e.srcs.filter(([, s]) => !s.rows).length)} of ${fmtInt(e.srcs.length)} kinds of event are not in this export`}><section className="k-sec"><CxTable ariaLabel="What is recorded" noun="kinds" cols={[{ label: "Kind of event" }, { label: "Rows", num: true }, { label: "Flagged", num: true }, { label: "Why missing", width: "minmax(240px, 2fr)" }]} rows={e.srcs.map(([k, s]) => ({ key: k, cells: [k, s.rows ? fmtInt(s.total || s.rows.length) : "–", s.rows ? fmtInt(flagged(s.rows).length) : "–", s.rows ? "" : s.why || ""] }))} /></section></SubTab>;
}
const events: Screen = { topic: "audit-events", parts: [{ key: "main", label: "Overview", View: EventsMain }, { key: "all", label: "All events", View: EventsAll }, { key: "gaps", label: "What is not recorded", View: Gaps }, checksPart("audit-events", E_IDS)], replaces: { "audit.summary": "main" } };

// ─────────── Who did what
const W_SENS: Block[] = [{ id: "sf_gov_sensitive_data_access", noun: ["user and table", "users and tables"], sort: "queries", n: 40, cols: [U, ROLE, { k: "table_fqn", label: "Sensitive table", link: "table", width: "minmax(180px, 2fr)" }, { k: "queries", label: "Reads" }, { k: "unmasked_columns", label: "Not masked" }, { k: "first_read", label: "First" }, { k: "last_read", label: "Last" }], title: (rows) => `${n1(new Set(rows.map((r) => r.user_name)).size, "user")} touched a sensitive table` }];
const W_OFF: Block[] = [{ id: "sf_use_access_hours", noun: ["row", "rows"], sort: "queries", n: 40, keep: (r) => isOn(r.is_off_hours), cols: [{ k: "usage_date", label: "Day" }, { k: "hour_utc", label: "Hour, UTC", kind: "int" }, U, { k: "object_fqn", label: "Object", link: "object", width: "minmax(180px, 2fr)" }, ROLE, { k: "client", label: "Tool" }, { k: "statement_type", label: "Did" }, { k: "queries", label: "Queries" }], title: (rows, s) => `${s.cut ? "At least " : ""}${n1(new Set(rows.map((r) => r.user_name)).size, "user")} worked outside working hours (UTC)` }];
const W_APP: Block[] = [
  { id: "sf_use_streamlit_access", noun: ["row", "rows"], sort: "queries", n: 30, keyCol: "app_name", cols: [{ k: "app_name", label: "App" }, { k: "usage_date", label: "Day" }, U, { k: "user_type", label: "Kind" }, { k: "queries", label: "Queries" }, { k: "sessions", label: "Sessions" }, { k: "client_ips", label: "Addresses" }, { k: "last_at", label: "Last" }] },
  { id: "sf_acc_streamlit_shares", noun: ["share", "shares"], keyCol: "app_name", cols: [{ k: "app_name", label: "App" }, { k: "privilege", label: "Right" }, { k: "grantee_name", label: "To" }, { k: "granted_by", label: "By" }, { k: "granted_at", label: "Since", kind: "day" }, { k: "revoked_at", label: "Taken back", kind: "day" }] },
];
const W_IDS = ["sf_use_access_log", "sf_govx_admin_role_daily_use", ...idsOf(W_SENS, W_OFF, W_APP)];
const whoDid: Screen = {
  topic: "audit-who",
  parts: [mainPart("audit-who", ["sf_govx_admin_role_daily_use", "sf_gov_sensitive_data_access", "sf_use_streamlit_access"], W_IDS, (rd) => {
    const w = rd("sf_govx_admin_role_daily_use"), s = rd("sf_gov_sensitive_data_access"), st = rd("sf_use_streamlit_access"), f = flagged(w.rows).filter((r) => kindOfUser(r.user_type, r.user_name) !== "system"), kinds = (k: string) => new Set(f.filter((r) => kindOfUser(r.user_type, r.user_name) === k).map((r) => r.user_name)).size, ppl = kinds("person"), svc = kinds("service"), other = new Set(f.map((r) => r.user_name)).size - ppl - svc;
    const m = new Map<string, number>(); f.forEach((r) => m.set(String(r.user_name), (m.get(String(r.user_name)) || 0) + (num(r.queries) ?? 0))); const l = [...m].sort((a, b) => b[1] - a[1]), parts = [ppl ? n1(ppl, "person", "people") : null, svc ? n1(svc, "service") : null, other > 0 ? `${fmtInt(other)} of no recorded kind` : null].filter(Boolean) as string[];
    return {
      h: !w.rows ? missing("Work with admin rights", w.why) : parts.length ? say(...parts.flatMap((x, i) => [...(i ? [" and "] : []), B(x)]), " worked on data with ", B("admin rights"), ".") : say("Nobody worked on data with admin rights."),
      facts: [{ k: "Their flagged queries", v: countFact(w, sumOf(f, (r) => num(r.queries)) ?? 0), n: "SYSTEM is not counted", part: "log" }, { k: "Users on sensitive tables", v: countFact(s, new Set((s.rows || []).map((r) => r.user_name)).size), part: "sens" }, { k: "Apps that were opened", v: countFact(st, new Set((st.rows || []).map((r) => r.app_name)).size), part: "apps" }],
      title: l[0] ? `${l[0][0]} did the most: ${n1(l[0][1], "query", "queries")} with admin rights` : "Work with admin rights", go: ["log", "The whole log"],
      picture: bars(l.slice(0, 8).map(([k, v]) => { const r = f.find((x) => x.user_name === k)!; return { key: k, label: k, value: v, valueText: n1(v, "query", "queries"), share: `${r.role_name}; ${String(r.work_kind || "").toLowerCase().replace(/_/g, " ")}`, onClick: openTo("sf_govx_admin_role_daily_use", "user_name", k) }; }), "Work with admin rights", w, 200),
    };
  }), explorerPart("log", "The access log", "accesslog", "log", "Who read or changed what, when and with which tool"), tab("off", "Off hours", W_OFF), tab("sens", "Sensitive tables", W_SENS), tab("apps", "Apps", W_APP), checksPart("audit-who", W_IDS)],
  replaces: { "accesslog.log": "log" },
};

export const screens: Screen[] = [events, admins, changes, whoDid];
