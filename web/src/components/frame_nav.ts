// web/src/components/frame_nav.ts -- the menu: 10 areas, their topics and each topic's parts (sub-tabs).
// A part shows one page, addressed by the (tab, subtab) pair links have always used, so every saved link
// and every goTo() in the app resolves to its place here. The role decides which areas the menu lists.
import { AREA_REGISTRY, OLD_SUBTAB_REDIRECTS, OLD_TAB_REDIRECTS, visibleSubtabs } from "./tab_registry";
import { SCREENS } from "../screens/registry";
import type { Finding } from "../types";

/** The page a part shows. `roles`: the menu lists it for these roles only; a link opens it for anyone. */
export interface Part { tab: string; subtab: string | null; label?: string; roles?: string[] }
export interface Topic { id: string; label: string; parts: Part[] }
export interface Area { id: string; label: string; topics: Topic[] }
export interface Page { tab: string; subtab: string | null }

export const ROLES = ["finops", "data_engineer", "governance", "cto", "cfo"];
export const ROLE_LABEL: Record<string, string> = { finops: "FinOps", data_engineer: "Data engineer", governance: "Governance", cto: "CTO", cfo: "CFO" };
/** The role menu, in its order, with the line that says what the role sees. */
export const ROLE_MENU: [string, string][] = [
  ["data_engineer", "Every page"], ["finops", "Cost, compute, storage, organization"],
  ["governance", "Access, data and the trail"], ["cto", "An overview of every area"], ["cfo", "Bill, contract, waste, trust"],
];

const P = (tab: string, subtab: string | null = null, label?: string, roles?: string[]): Part => ({ tab, subtab, label, roles });
const T = (id: string, label: string, ...parts: Part[]): Topic => ({ id, label, parts });
const of = (tab: string, ...subtabs: string[]): Part[] => subtabs.map((s) => P(tab, s));

// A Summary sub-tab exists only for areas with checks on two or more sub-tabs (tab_registry); partsOf
// skips one that does not exist.
export const AREAS: Area[] = [
  { id: "today", label: "Today", topics: [
    T("today", "Now", P("overview", null, "Overview", ["finops", "data_engineer", "governance", "cto"]), P("money", null, "Money", ["cfo", "data_engineer"])),
    T("fix-first", "Fix first", P("actions", null, "All fixes")),
  ] },
  { id: "cost", label: "Cost", topics: [
    T("cost-change", "Spend & change", ...of("cost", "summary", "trend", "service")),
    T("cost-who", "Who pays", ...of("cost", "chargeback", "who"), P("tags", null, "Required tags")),
    T("cost-contract", "Contract & limits", ...of("cost", "contract", "budgets")),
    T("cost-waste", "Waste & saving", ...of("waste", "priced", "unpriced", "method")),
    T("cost-before-after", "Before & after", ...of("cost", "before")),
  ] },
  { id: "compute", label: "Compute", topics: [
    T("compute-overview", "Summary"),
    T("compute-warehouses", "Warehouses", ...of("warehouses", "summary", "idle", "sizing", "load")),
    T("compute-serverless", "Serverless", ...of("serverless", "summary", "feature", "clustering", "mvso")),
    T("compute-ai", "AI", ...of("ai", "summary", "cortex")),
    T("compute-containers", "Containers", ...of("ai", "apps", "serving")),
  ] },
  { id: "performance", label: "Performance", topics: [
    T("perf-overview", "Summary"),
    T("compute-queries", "Queries", ...of("queries", "summary", "heavy", "team")),
    T("compute-waiting", "Waiting & load", ...of("queries", "waiting", "trend")),
    T("compute-slow", "Slow queries", ...of("queries", "efficiency")),
  ] },
  { id: "pipelines", label: "Pipelines", topics: [
    T("pipe-broken", "Broken now", P("failures", null, "All failures"), P("tasks", "failures", "Tasks"), P("queries", "failures", "Queries")),
    T("pipe-tasks", "Tasks", ...of("tasks", "summary", "cost", "hygiene")),
    T("pipe-dynamic", "Dynamic tables & streams", ...of("tasks", "dynamic")),
    T("pipe-loading", "Loading", ...of("loading", "summary", "pipes", "copy")),
  ] },
  { id: "objects", label: "Objects", topics: [
    T("obj-find", "Find", P("profile", null, "Look one up"), ...of("activity", "lastactive", "objects", "databases", "schemas")),
    T("obj-activity", "Activity", ...of("activity", "summary", "tables", "users")),
    T("obj-lineage", "Lineage", ...of("lineage", "summary", "explorer", "dependencies")),
    T("obj-cost", "Cost", ...of("cost", "objects")),
    T("obj-storage", "Storage", ...of("storage", "summary", "growth", "retention", "backups")),
    T("obj-cleanup", "Clean up", ...of("storage", "unused")),
  ] },
  { id: "access", label: "Access", topics: [
    T("acc-roles", "Roles & grants", ...of("access", "summary", "roles")),
    T("acc-users", "Users & sign-ins", ...of("access", "users")),
    T("acc-perimeter", "Perimeter", ...of("access", "perimeter")),
    T("acc-explorer", "Who can access what", ...of("access", "explorer")),
  ] },
  { id: "governance", label: "Governance", topics: [
    T("gov-sensitive", "Sensitive data & policies", ...of("pii", "summary", "sensitive", "policies")),
    T("gov-reads", "Reads & data leaving", ...of("pii", "reads")),
    T("gov-tags", "Tags", ...of("pii", "tags")),
    T("gov-quality", "Quality", ...of("pii", "quality")),
  ] },
  { id: "audit", label: "Audit", topics: [
    T("audit-events", "Events", ...of("audit", "summary")),
    T("audit-admins", "Admins", ...of("audit", "admins")),
    T("audit-changes", "Changes", ...of("audit", "changes")),
    T("audit-who", "Who did what", ...of("accesslog", "log")),
  ] },
  { id: "organization", label: "Organization", topics: [
    T("org-accounts", "Accounts", ...of("sharing", "summary", "accounts")),
    T("org-spend", "Spend", ...of("sharing", "spend")),
    T("org-shares", "Shares", ...of("sharing", "shares")),
    T("org-replication", "Replication", ...of("sharing", "replication")),
  ] },
  { id: "trust", label: "Trust", topics: [
    T("trust", "Can I trust this", ...of("coverage", "sources", "couldnt", "limits")),
    T("findings", "All findings", P("findings", null, "Overview"), P("findings-all", null, "All checks"), P("findings-object", null, "By object"), P("findings-kinds", null, "Area by kind")),
    T("guide", "How it works", P("guide", null, "Guide"), P("states", null, "States (examples)")),
  ] },
];

const ALL = AREAS.map((a) => a.id);
export const ROLE_AREA_IDS: Record<string, string[]> = {
  data_engineer: ALL, cto: ALL,
  finops: ["today", "cost", "compute", "performance", "objects", "organization", "trust"],
  governance: ["today", "objects", "access", "governance", "audit", "organization", "trust"],
  cfo: ["today", "cost", "organization", "trust"],
};

// What a role's menu lists inside its areas: topic -> its parts. A topic with "*" lists all its parts; an area with no
// topic named here lists everything. A link to anything else still opens: the menu is shorter, nothing is locked.
const EVERY = "*", MAIN = ["main"];
const ROLE_PAGES: Record<string, Record<string, string[] | typeof EVERY>> = {
  cto: {
    "fix-first": MAIN, "cost-change": ["main", "why"], "cost-who": MAIN, "cost-contract": MAIN, "cost-waste": ["main", "idle", "storage"],
    "compute-overview": MAIN, "compute-warehouses": MAIN, "perf-overview": MAIN, "compute-queries": ["main", "dur", "trend"], "compute-waiting": ["main", "hour"],
    "pipe-broken": MAIN, "obj-find": MAIN, "obj-storage": ["main", "why"], "acc-roles": MAIN, "acc-users": MAIN, "gov-sensitive": MAIN,
    "audit-events": MAIN, "audit-admins": MAIN, "org-accounts": MAIN, "org-spend": MAIN, "org-replication": MAIN, trust: ["main", "bill"], guide: EVERY, today: EVERY,
  },
  cfo: {
    today: EVERY, "fix-first": MAIN, "cost-change": ["main", "month"], "cost-who": MAIN, "cost-contract": ["main", "inv", "rates"], "cost-waste": MAIN,
    "org-spend": MAIN, trust: ["main", "bill"], guide: EVERY,
  },
  finops: { "compute-queries": ["main", "dur", "all", "trend", "who"], "obj-storage": EVERY, "obj-cost": EVERY, "obj-cleanup": EVERY },
  governance: { "obj-lineage": EVERY, "obj-activity": EVERY, "org-shares": EVERY },
};

export const TOPICS: Topic[] = AREAS.flatMap((a) => a.topics);
const AREA_OF_TOPIC: Record<string, Area> = Object.fromEntries(AREAS.flatMap((a) => a.topics.map((t) => [t.id, a])));
export const areaOfTopic = (topicId: string): Area => AREA_OF_TOPIC[topicId] || AREAS[0];

// A redesigned screen's part: the page is the topic, the sub-tab the part's key (screens/registry.ts).
const NEW = "screen:";
export const screenOf = (p: Page) => (p.tab.startsWith(NEW) ? SCREENS[p.tab.slice(NEW.length)] || null : null);
const cache = new WeakMap<object, Part[]>();
function allParts(topic: Topic): Part[] {
  const s = SCREENS[topic.id];
  if (!s) return topic.parts;
  if (!cache.has(s)) {
    cache.set(s, [...s.parts.map((p) => ({ tab: NEW + topic.id, subtab: p.key, label: p.label, roles: p.roles })),
      ...topic.parts.filter((p) => (s.keeps || []).includes(partKey(p)))]);
  }
  return cache.get(s)!;
}
/** Where an old page of a redesigned topic went. */
function movedTo(topic: Topic, old: Part): Part {
  const s = SCREENS[topic.id], parts = allParts(topic);
  if (!s || parts.includes(old)) return old;
  const key = (s.replaces || {})[partKey(old)];
  return parts.find((p) => p.subtab === key && p.tab.startsWith(NEW)) || parts[0];
}

export const partKey = (p: Page): string => (p.tab.startsWith(NEW) ? p.subtab || "" : p.subtab ? `${p.tab}.${p.subtab}` : p.tab);
export function partLabel(p: Part): string {
  if (p.label) return p.label;
  const s = AREA_REGISTRY[p.tab] && AREA_REGISTRY[p.tab].subtabs.find((x) => x.key === p.subtab);
  return (s && s.label) || p.tab;
}

function listedParts(topic: Topic, role: string | null): string[] | typeof EVERY {
  const pages = role ? ROLE_PAGES[role] : undefined;
  if (!pages || pages[topic.id]) return pages ? pages[topic.id] : EVERY;
  // Inside an area the role sees in part, a page opened by a link shows its Overview and the part it opened.
  const area = areaOfTopic(topic.id);
  return topic.id in SCREENS && area.topics.some((t) => pages[t.id]) ? MAIN : EVERY;
}

// The parts a topic lists: the role's own, without sub-tabs the registry hides (no organization access).
export function partsOf(topic: Topic, role: string | null, findings?: Finding[] | null): Part[] {
  const own = listedParts(topic, role);
  return allParts(topic).filter((p) => (own === EVERY || own.includes(partKey(p))) && (!p.roles || !role || p.roles.includes(role))
    && (!p.subtab || p.tab.startsWith(NEW) || visibleSubtabs(p.tab, findings).some((s) => s.key === p.subtab)));
}

// ─────────── Links. `#tab=` carries a topic id and `#subtab=` a part key; links from before the menu
// carry an area tab and its own sub-tab, and keep resolving.
const PLAIN = ["money", "tags", "profile", "guide", "states", "findings-all", "findings-object", "findings-kinds"];
export const isOldTab = (tab: string) => PLAIN.includes(tab) || tab in AREA_REGISTRY || tab in OLD_TAB_REDIRECTS;
// A topic that joined another: its saved links open the topic it joined, its parts keep their keys.
const MOVED_TOPICS: Record<string, string> = { "obj-databases": "obj-find" };
export const isKnownTab = (tab: string | null | undefined) => !!tab && (tab in AREA_OF_TOPIC || tab in MOVED_TOPICS || isOldTab(tab));

function oldPage(tab0: string, subtab0: string | null): Page {
  if (tab0.startsWith(NEW)) return { tab: tab0, subtab: subtab0 };
  let tab = tab0 in AREA_REGISTRY || PLAIN.includes(tab0) ? tab0 : OLD_TAB_REDIRECTS[tab0] || tab0;
  let subtab = subtab0;
  // Admin and change checks moved from Access to Audit; usage from Lineage to Activity; the access log out of Activity.
  if (tab === "access" && subtab === "admins") tab = "audit";
  if (tab === "lineage" && subtab === "usage") { tab = "activity"; subtab = "databases"; }
  if (tab === "activity" && subtab === "accesslog") { tab = "accesslog"; subtab = "log"; }
  const subs = AREA_REGISTRY[tab] ? AREA_REGISTRY[tab].subtabs : [];
  const has = (k: string) => subs.some((s) => s.key === k);
  if (subtab && !has(subtab)) subtab = OLD_SUBTAB_REDIRECTS[subtab] || subtab;
  // A key the area does not have opens the area itself.
  if (subtab && !has(subtab)) subtab = null;
  return { tab, subtab };
}

/** The page a link names, from its `tab` and `subtab`; null when the tab is unknown. */
export function pageForLink(tab0: string | null | undefined, subtab: string | null, role: string, findings?: Finding[] | null, view?: string | null): Page | null {
  const tab = tab0 && MOVED_TOPICS[tab0] ? MOVED_TOPICS[tab0] : tab0;
  if (!tab || !isKnownTab(tab)) return null;
  const topic = TOPICS.find((t) => t.id === tab);
  const part = topic && subtab ? allParts(topic).find((p) => partKey(p) === subtab) || topic.parts.find((p) => partKey(p) === subtab) : undefined;
  if (part) return { tab: part.tab, subtab: part.subtab };
  // A sub-tab that now shares one with its neighbour.
  const host = topic && subtab && SCREENS[topic.id] ? SCREENS[topic.id].parts.find((x) => (x.was || []).includes(subtab)) : undefined;
  if (host) return { tab: NEW + topic!.id, subtab: host.key };
  // A part key no topic lists yet (placeOf) names its page itself.
  const [t, sub] = (subtab || "").split(".");
  if (topic && sub && AREA_REGISTRY[t] && AREA_REGISTRY[t].subtabs.some((x) => x.key === sub)) return { tab: t, subtab: sub };
  // "findings" and "guide" are a topic and an old tab at once: the same page either way.
  if (topic && !isOldTab(tab)) {
    const first = partsOf(topic, role, findings)[0] || allParts(topic)[0];
    return { tab: first.tab, subtab: first.subtab };
  }
  // An old link to a filtered list of findings opens the list.
  if (tab === "findings" && !subtab && view) return { tab: "findings-all", subtab: null };
  return oldPage(tab, subtab);
}

/** Where a page sits. A page without a sub-tab opens on its area's first visible one; a sub-tab the
 * account cannot show opens its topic's first visible part (`hidden` when there is none). */
export function placeOf(page: Page, role: string, findings?: Finding[] | null): { area: Area; topic: Topic; part: Part; hidden: boolean } {
  const p = oldPage(page.tab, page.subtab);
  if (p.tab.startsWith(NEW)) {
    const topic = TOPICS.find((t) => t.id === p.tab.slice(NEW.length)) || TOPICS[0], parts = allParts(topic);
    const part = parts.find((x) => x.tab === p.tab && x.subtab === p.subtab) || partsOf(topic, role, findings)[0] || parts[0];
    return { area: areaOfTopic(topic.id), topic, part, hidden: false };
  }
  const subs = AREA_REGISTRY[p.tab] ? visibleSubtabs(p.tab, findings) : [];
  const subtab = p.subtab || (subs[0] ? subs[0].key : null);
  const listed = TOPICS.find((t) => t.parts.some((x) => x.tab === p.tab && x.subtab === subtab));
  const topic = listed || TOPICS.find((t) => t.parts.some((x) => x.tab === p.tab)) || TOPICS[0];
  // A sub-tab no topic lists yet (a new check's) still opens, beside its area's other pages.
  if (!listed && p.tab in AREA_REGISTRY) return { area: areaOfTopic(topic.id), topic, part: { tab: p.tab, subtab }, hidden: false };
  const own = topic.parts.find((x) => x.tab === p.tab && x.subtab === subtab) || topic.parts[0];
  if (SCREENS[topic.id]) return { area: areaOfTopic(topic.id), topic, part: movedTo(topic, own), hidden: false };
  const shown = partsOf(topic, null, findings);
  const part = shown.includes(own) ? own : partsOf(topic, role, findings)[0] || own;
  return { area: areaOfTopic(topic.id), topic, part, hidden: !shown.includes(part) };
}

// ─────────── Roles
/** The page a role lands on. */
export const homeForRole = (role: string): string => (role === "cfo" ? "money" : "overview");
const fullAreas = (role: string): Area[] => AREAS.filter((a) => (ROLE_AREA_IDS[role] || ROLE_AREA_IDS.finops).includes(a.id));
const menus: Record<string, Area[]> = {};
/** The role's areas, each with the topics its menu lists. */
export const areasForRole = (role: string): Area[] => menus[role] || (menus[role] = fullAreas(role).map((a) => {
  const pages = ROLE_PAGES[role] || {}, some = a.topics.filter((t) => pages[t.id]);
  return some.length ? { ...a, topics: some } : a;
}));
// The area tabs a role's menu reaches: Actions and All findings list these areas' checks. The CFO's
// money actions also cover AI spend.
const NOT_CONTENT = ["overview", "findings", "money", "tags", "guide", "profile", "states", "findings-all", "findings-object", "findings-kinds"];
export function roleAreasFor(role: string): string[] {
  const out: string[] = [];
  // The checks of the whole area: a shorter menu must not change a total.
  fullAreas(role).forEach((a) => a.topics.forEach((t) => t.parts.forEach((p) => { if (!out.includes(p.tab) && !NOT_CONTENT.includes(p.tab)) out.push(p.tab); })));
  if (role === "cfo") out.push("ai");
  return out;
}

/** A page's name in this role: "Actions" reads "Fix these first" (CFO: "What to do"). */
export function pageLabel(tab: string, role?: string | null): string {
  if (tab === "actions") return role === "cfo" ? "What to do" : "Fix these first";
  const own: Record<string, string> = { money: "Money", guide: "How it works", tags: "Tags", coverage: "Coverage & gaps", profile: "Object profile", states: "States" };
  return own[tab] || (AREA_REGISTRY[tab] && AREA_REGISTRY[tab].label) || tab;
}

// The checks behind an area's parts, for its mark and fact in the menu.
export function checkIdsOfArea(a: Area): string[] {
  return [...new Set((AREAS.find((x) => x.id === a.id) || a).topics.flatMap((t) => t.parts.flatMap((p) => {
    const s = AREA_REGISTRY[p.tab] && AREA_REGISTRY[p.tab].subtabs.find((x) => x.key === p.subtab);
    return s ? s.ids : [];
  })))];
}
