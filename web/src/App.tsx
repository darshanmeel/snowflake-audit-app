// web/src/App.tsx -- root orchestrator: filters (window + account, ALL accounts selected by default), the
// role and where the reader is (the hash), and which page renders. The shell around the page (menu, band,
// sub-tabs) is frame.tsx; the menu's map from links to pages is frame_nav.ts.

// An account id no real account can equal: an attribute filter matching none of the currently
// picked accounts sends this rather than [] (this app's own "no filter = every account" convention).
import React from "react";
import { setAuditRange, setWindowCoverage } from "./range_store";
import { Api, acctId, BRAND_NAME, HOSTED } from "./api";
import { LOCALE, fmtInt, setDataYear } from "./format";
import { HashState } from "./components/hash_state";
import { setCanDrill } from "./components/names";
import { useDims } from "./components/hooks";
import { FirstRunScreen } from "./components/first_run";
import { AttributeFilters, DimFilters, OwnerFilter, useDimFilterKey } from "./components/filters";
import { SettingsGearButton } from "./components/settings_panel";
import { TagPicker, TagScopeBanner, narrowingTag } from "./components/tag_picker";
import { AREA_ORDER, QUERY_HOME, homeForQuery } from "./components/tab_registry";
import { AreaPage, ErrorBoundary, PageFooter, PageIntro, WindowCoverageNote, pageEyebrow, priceLabelOf, ranCountsOf, ranCountsText, printWholePage } from "./components/primitives";
import { Frame } from "./components/frame";
import type { WindowOpt } from "./components/frame";
import { ROLES, homeForRole, isKnownTab, pageForLink, partKey, placeOf, roleAreasFor, screenOf } from "./components/frame_nav";
import { State } from "./components/kit";
import { getCheckLabel, registerCheckTitles } from "./components/labels";
import { setCostCutoff, windowRangeLabel } from "./components/overview_tile";
import { TagsPage } from "./tabs/tab_tags";
import { MoneyTab } from "./tabs/tab_money";
import { PageCopyLink } from "./components/fixcopy_button";
import { ThingPage, thingTabs } from "./screens/thing_page";
import { THINGS } from "./screens/things";
import { ProfilePage, clearProfile, useTarget } from "./components/profile";
import { TaskPanelOverlay } from "./components/task_panel";
import { readNavHash } from "./components/nav_hash";
import { DrawerBus, useDrawer } from "./components/drawer";
import { FINDING_TABS, FindingActs, FindingPage, checksOfTopic } from "./components/finding_page";
import { GuideTab } from "./components/guide";
import { ChecksPage } from "./tabs/tab_checks";
import { StatesPage } from "./tabs/tab_states";
// Each tab module registers its sub-tab content into AreaContent when it loads; some export nothing else.
import { CtoOverview } from "./tabs/tab_overview";
import { DeOverview } from "./tabs/tab_overview_de";
import "./screens";
import "./tabs/tab_cost";
import "./tabs/tab_area";
import "./tabs/tab_waste";
import "./tabs/tab_actions";
import "./tabs/tab_coverage";
import type { Filters, Finding, GoTo, Meta, Row, TagFilter } from "./types";
import { setCsvAllowed } from "./components/csv";

interface RefreshStatus { running?: boolean; elapsed_s?: number | null; step?: string; error?: string | null; [key: string]: any }
interface NavState { tab: string; subtab: string | null; domain: string | null; focusQueryId: string | null }
type AttrFilters = Record<string, Set<string>>;

interface AccountPickerProps {
  accounts: Row[];
  selected: Set<string> | null;
  onToggle: (id: string) => void;
  onAll: () => void;
  onNone: () => void;
  onSetMany: (ids: string[]) => void;
}

/** What the Filters popover narrows by. */
interface FilterControlProps {
  meta: Meta | null;
  filtersWindow: number;
  accounts: Row[];
  pickerSelected: Set<string> | null;
  toggleAccount: (id: string) => void;
  selectAll: () => void;
  selectNone: () => void;
  setManyAccounts: (ids: string[]) => void;
  attrFilters: AttrFilters;
  onAttrChange: (key: string, next: Set<string>) => void;
  tagFilter: TagFilter | null;
  onTagChange: (value: TagFilter | null) => void;
  ownerFilter: string;
  onOwnerChange: (next: string) => void;
  accountIds: string[];
  /** "applies to N of M checks" while an owner filter is set, else null. */
  ownerReach?: string | null;
}

export const NO_ACCOUNT_MATCH = "__no_account_matches_filters__";

// Every content area (AREA_ORDER) minus "overview" and "findings".
export const CONTENT_AREAS = AREA_ORDER.filter((k) => k !== "overview" && k !== "findings");

// The role is a persona, never a permission: it picks the menu's areas and the landing page, and lives in
// the hash (role=) and localStorage.
export function getStoredRole() {
  try {
    const v = localStorage.getItem("role");
    return ROLES.includes(v as string) ? v : null;
  } catch (e) {
    return null; // localStorage unavailable -- Data engineer stays the default
  }
}

// "25 Sep 19:06" (direct export's real as-of instant) or "25 Sep" (a snapshot's as-of date, no
// time captured) -- day + short month first, 24h clock, always UTC (the value this app is given).
export function fmtSnapshotWhen(value: unknown) {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(String(value).trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0)));
  if (Number.isNaN(d.getTime())) return null;
  const datePart = d.toLocaleDateString(LOCALE, { day: "numeric", month: "short", timeZone: "UTC" });
  if (m[4] == null) return datePart;
  return `${datePart} ${d.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" })}`;
}

// ─────────── Snapshot status: the common rule's own line -- source, as-of and checks that ran, all
// visible (not hidden behind a hover), plus an amber dot when any model failed or wasn't built. ──
export function SnapshotStatus({ meta }: { meta: Meta | null }) {
  if (!meta) return <span className="muted">…</span>;
  const direct = meta.direct_export;
  const source = direct ? "Snowflake" : null;
  const when = direct ? fmtSnapshotWhen(direct.as_of) : null;
  const m = meta.checks || {};
  // The one checks-that-ran count comes from the API (meta.checks_ran), never worked out here.
  const checksText = ranCountsOf(meta) ? ranCountsText(meta) : null;
  const dotCls = !source ? "unknown" : (m.failed > 0 || m.not_built > 0) ? "stale" : "";
  // The export took in today up to its run time, so today's figures are not final.
  const partialToday = !!(direct && direct.includes_today);
  const exportText = source && when ? `Export ${when}${partialToday ? " UTC" : ""}` : source;
  const parts = [exportText, partialToday ? "today partial" : null, checksText].filter(Boolean);
  const notes = [];
  if (m.failed || m.not_built) notes.push(`${fmtInt(m.failed || 0)} failed, ${fmtInt(m.not_built || 0)} not in this export`);
  if (partialToday) notes.push(`Today is included up to ${when} UTC; its figures are partial and billing can lag a few hours`);
  const title = notes.length ? notes.join(". ") : undefined;
  return (
    <span className="row snapshot-status" style={{ gap: 6 }} title={title}>
      <span className={`snapshot-dot ${dotCls}`}></span>
      <span className="muted">{parts.length ? parts.join(" · ") : "no snapshot captured yet"}</span>
    </span>
  );
}

// Refresh from Snowflake: the app is not live, so it says when the data was last pulled and that a
// refresh runs every check on your warehouse (credits), then lets the viewer run it anyway.
export const REFRESH_DAYS = [7, 15, 30, 60, 90];

export function agoText(asOf: string | null | undefined) {
  const t = asOf ? Date.parse(String(asOf).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(asOf) ? "" : "Z")) : NaN;
  if (Number.isNaN(t)) return null;
  const h = (Date.now() - t) / 3600000;
  return h < 1 ? `${Math.max(1, Math.round(h * 60))} min ago` : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`;
}

export function RefreshControl({ meta }: { meta: Meta | null }) {
  return HOSTED ? null : <RefreshButton meta={meta} />;
}

function RefreshButton({ meta }: { meta: Meta | null }) {
  const [open, setOpen] = React.useState(false);
  const [days, setDays] = React.useState(30);
  const [st, setSt] = React.useState<RefreshStatus | null>(null);
  const boxRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { Api.refreshStatus().then(setSt).catch(() => {}); }, []);
  React.useEffect(() => {
    if (!st || !st.running) return undefined;
    const t = setTimeout(() => Api.refreshStatus().then((s: RefreshStatus) => {
      setSt(s);
      if (s.step === "done") window.location.reload();
    }).catch(() => {}), 3000);
    return () => clearTimeout(t);
  }, [st]);
  React.useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const direct = meta && meta.direct_export;
  const when = direct ? fmtSnapshotWhen(direct.as_of) : null;
  const ago = direct ? agoText(direct.as_of) : null;
  const running = !!(st && st.running);
  const mins = running && st!.elapsed_s != null ? Math.floor(st!.elapsed_s / 60) : 0;
  const stepText = running ? (st!.step === "load" ? "Loading into the app" : "Running the checks on Snowflake") : null;
  return (
    <div className="ws-picker refresh-control" ref={boxRef}>
      <button type="button" className="ws-trigger" onClick={() => setOpen(!open)} title="Pull fresh data from Snowflake">
        {running ? `Refreshing… ${mins} min` : "Refresh"}
      </button>
      {open && (
        <div className="ws-pop refresh-pop">
          <div className="refresh-last">{when ? `Last refresh: ${when} UTC${ago ? ` (${ago})` : ""}.` : "No refresh from Snowflake yet."}</div>
          <div className="muted refresh-note">
            This dashboard is not live. A refresh runs every check on your Snowflake warehouse, which uses credits, and takes several minutes. Refresh only when you need newer data.
          </div>
          {running ? (
            <div className="refresh-running">{`${stepText}… ${mins} min so far. The page reloads when it is done.`}</div>
          ) : (
            <React.Fragment>
              <div className="ws-actions">
                {REFRESH_DAYS.map((d) => (
                  <button key={d} type="button" className={d === days ? "on" : ""} onClick={() => setDays(d)}>{`Last ${d} days`}</button>
                ))}
              </div>
              {st && st.step === "failed" && <div className="refresh-error">{`Last refresh failed: ${st.error}`}</div>}
              <div className="tag-actions">
                <button type="button" className="tag-apply" onClick={() => Api.refreshStart(days).then(setSt)}>{`Refresh last ${days} days`}</button>
              </div>
            </React.Fragment>
          )}
        </div>
      )}
    </div>
  );
}

// ─────────── Accounts: a dropdown, not a wall of chips (an organization can carry many). Hidden when
// the export holds a single account: there is nothing to pick. ───────
export function AccountPickerBody({ accounts, selected, onToggle, onAll, onNone, onSetMany }: AccountPickerProps) {
  const [q, setQ] = React.useState("");
  const sorted = React.useMemo(() => {
    const copy = accounts.slice();
    copy.sort((a, b) => {
      const an = a.name || "", bn = b.name || "";
      if (!!an !== !!bn) return an ? -1 : 1;
      return (an || String(acctId(a))).localeCompare(bn || String(acctId(b)));
    });
    return copy;
  }, [accounts]);

  const needle = q.trim().toLowerCase();
  const shown = needle
    ? sorted.filter((a) => (a.name || "").toLowerCase().includes(needle) || String(acctId(a)).toLowerCase().includes(needle))
    : sorted;
  const total = accounts.length;
  const n = selected ? accounts.filter((a) => selected.has(acctId(a))).length : 0;

  return (
    <React.Fragment>
      <input className="ws-search" placeholder="Search name or id..." value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="ws-actions">
        <button onClick={needle ? () => onSetMany(shown.map((a) => acctId(a))) : onAll}>{needle ? `All ${shown.length} shown` : "All"}</button>
        <button onClick={onNone}>None</button>
      </div>
      <div className="ws-list">
        {shown.length === 0 && <div className="ws-empty">No account matches "{q}"</div>}
        {shown.map((a) => (
          <label key={acctId(a)} className="ws-row">
            <input type="checkbox" checked={selected ? selected.has(acctId(a)) : false} onChange={() => onToggle(acctId(a))} />
            <span className={`ws-name ${a.name ? "" : "idonly"}`}>{a.name ? `${a.name} (${acctId(a)})` : acctId(a)}</span>
          </label>
        ))}
      </div>
      <div className="ws-foot">{shown.length} shown · {n} of {total} accounts selected</div>
    </React.Fragment>
  );
}

// Self-anchored dropdown trigger for the Account control (same .ws-picker/.ws-trigger/.ws-pop shape
// as AttributePicker/TagPicker, so the top-bar pickers behave identically).
export function AccountsControl({ accounts, selected, onToggle, onAll, onNone, onSetMany }: AccountPickerProps) {
  const [open, setOpen] = React.useState(false);
  const boxRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return undefined;
    const onDocClick = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false); };
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onEsc);
    return () => { document.removeEventListener("mousedown", onDocClick); document.removeEventListener("keydown", onEsc); };
  }, [open]);

  if (accounts.length < 2) return null;
  const total = accounts.length;
  const n = selected ? accounts.filter((a) => selected.has(acctId(a))).length : 0;
  const label = total > 0 && n === total ? `All ${total}` : n === 0 ? "None" : `${n} of ${total}`;

  return (
    <div className="filter-group ws-picker" ref={boxRef}>
      <span className="filter-label">Account</span>
      <button type="button" className="ws-trigger" onClick={() => setOpen(!open)} title="Filter by account">
        {label} <span className="caret">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div className="ws-pop">
          <AccountPickerBody accounts={accounts} selected={selected} onToggle={onToggle} onAll={onAll} onNone={onNone} onSetMany={onSetMany} />
        </div>
      )}
    </div>
  );
}

// ─────────── Filters: one button in the top bar; the tag, owner, warehouse, database, schema and
// account pickers, plus refresh and settings, open in its popover. The button counts the active ones.
export function FiltersControl({
  meta, filtersWindow, accounts, pickerSelected, toggleAccount, selectAll, selectNone, setManyAccounts,
  attrFilters, onAttrChange, tagFilter, onTagChange, ownerFilter, onOwnerChange, accountIds, ownerReach, activeCount,
}: FilterControlProps & { activeCount: number }) {
  const [open, setOpen] = React.useState(false);
  const boxRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false); };
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onEsc);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onEsc); };
  }, [open]);
  const countText = activeCount > 0 ? `${fmtInt(activeCount)} filter${activeCount === 1 ? "" : "s"} on` : "No filters on";
  return (
    <div className="ws-picker filters-control" ref={boxRef}>
      <button type="button" className={open ? "k-btn k-on" : "k-btn"} aria-expanded={open} onClick={() => setOpen(!open)} title={countText}>
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2 3.5h12M4.5 8h7M7 12.5h2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        Filters
        {activeCount > 0 && <span className="filters-count" aria-label={countText}>{fmtInt(activeCount)}</span>}
      </button>
      {open && (
        <div className="ws-pop filters-pop">
          <div className="filters-pop-body">
            <AttributeFilters
              accounts={accounts}
              populatedKeys={(meta && meta.attribute_keys_populated) || []}
              selected={attrFilters}
              onChange={onAttrChange}
            />
            <TagPicker value={tagFilter} onChange={onTagChange} windowDays={filtersWindow} />
            <OwnerFilter value={ownerFilter} onChange={onOwnerChange} />
            {ownerReach && <span className="muted owner-reach" title="Checks with no owner, role or user column are not narrowed by the owner filter">{ownerReach}</span>}
            <DimFilters accountIds={accountIds} />
            <AccountsControl
              accounts={accounts} selected={pickerSelected} onToggle={toggleAccount}
              onAll={selectAll} onNone={selectNone} onSetMany={setManyAccounts}
            />
          </div>
          <div className="filters-pop-foot">
            <RefreshControl meta={meta} />
            {!HOSTED && <SettingsGearButton />}
          </div>
        </div>
      )}
    </div>
  );
}

// This page's own address bar at mount time, read exactly once: every "restore on load" below reads
// off this ONE snapshot rather than location.hash directly.
export function useInitialHash() {
  return React.useState(() => {
    try { return HashState.get(); } catch (e) { return new URLSearchParams(); }
  })[0];
}

// The filters a link carries: window, account ids, attribute filters and tag filter.
export function filtersFromHash(p: URLSearchParams) {
  const w = Number(p.get("w"));
  const ws = p.get("ws");
  const attr: AttrFilters = {};
  Array.from(p.keys()).forEach((k) => {
    const v = p.get(k);
    if (k.indexOf("attr_") === 0 && v) attr[k.slice(5)] = new Set(v.split(","));
  });
  let tag: TagFilter | null = null;
  try {
    const groups = JSON.parse(p.get("tags") || "null");
    if (Array.isArray(groups) && groups.length) tag = { groups: groups.map(([key, display_key, values, all]: [string, string, string[] | null, number?]) => ({ key, display_key, values: values || [], ...(all ? { all: true } : {}) })) };
  } catch (e) { /* a hand-edited link with a broken tags value just drops the tag filter */ }
  return {
    window: w > 0 ? w : null,
    acctIds: ws ? new Set(ws.split(",").filter(Boolean)) : null,
    attr,
    tag,
  };
}

export function accountSetFromHash(acctIds: Set<string> | null, list: Row[]) {
  const matched = acctIds ? list.filter((a) => acctIds.has(String(acctId(a)))).map((a) => acctId(a)) : [];
  return new Set(matched.length ? matched : list.map((a) => acctId(a)));
}

export const sameSet = (a: Set<string> | null, b: Set<string> | null) => !!a && !!b && a.size === b.size && Array.from(a).every((x) => b.has(x));
export const attrFiltersKey = (a: AttrFilters) => JSON.stringify(Object.keys(a).filter((k) => a[k] && a[k].size).sort()
  .map((k) => [k, Array.from(a[k]).sort()]));
export const tagFilterStateKey = (t: TagFilter | null) => (t ? JSON.stringify(t.groups) : "");

// An empty brand part is dropped with its separator, so the line never shows a gap.
export function BrandFooter({ meta }: { meta: Meta | null }) {
  const brand = (meta && meta.brand) || {};
  const parts: React.ReactNode[] = [`© ${new Date().getFullYear()} ${brand.name || BRAND_NAME}`];
  if (brand.url) {
    const bare = brand.url.replace(/^https?:\/\//, "");
    const href = bare === brand.url ? `https://${bare}` : brand.url;
    parts.push(<a key="url" href={href} target="_blank" rel="noreferrer">{bare}</a>);
  }
  if (brand.contact_name) parts.push(brand.contact_name);
  if (brand.contact_email) {
    parts.push(<a key="mail" href={`mailto:${brand.contact_email}`}>{brand.contact_email}</a>);
  }
  return (
    <span className="k-brandline">
      {parts.map((part, i) => (
        <React.Fragment key={i}>
          {i > 0 && " · "}
          {part}
        </React.Fragment>
      ))}
    </span>
  );
}

// The Tags page (tab_tags.tsx) with the shell's usual page header: it reports its own verdict line.
export function TagsRoute({ filters, meta, role }: { filters: Filters; meta: Meta | null; role: string }) {
  const [verdict, setVerdict] = React.useState<React.ReactNode>(null);
  return (
    <div>
      <PageIntro
        overline={pageEyebrow(role, "Tags", meta, filters.window)}
        title="Tags"
        scope="Required cost tags, and how much spend each tag key reaches"
        guideTab="tags"
        verdict={verdict}
      />
      <WindowCoverageNote meta={meta} windowDays={filters.window} />
      <TagsPage filters={filters} windowDays={filters.window} onVerdict={setVerdict} priceLabel={priceLabelOf(meta)} />
      <PageFooter meta={meta} tab="tags" />
    </div>
  );
}

// Where the hash says the reader is; null when it names no page (then the role's home opens).
function navFromHash(role: string): NavState | null {
  const h = readNavHash(isKnownTab);
  const p = h && pageForLink(h.tab, h.subtab, role, null, h.view);
  // A link that only names a check opens over the check's own page.
  const open = HashState.get().get("open");
  if (!h && open && QUERY_HOME[open]) return { ...QUERY_HOME[open], domain: null, focusQueryId: null };
  return h && p ? { ...p, domain: h.domain, focusQueryId: h.focusQueryId } : null;
}

export function App() {
  const initHash = useInitialHash();
  const [meta, setMeta] = React.useState<Meta | null>(null);
  const [accounts, setAccounts] = React.useState<Row[]>([]);
  const [findings, setFindings] = React.useState<Finding[] | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [appState, setAppState] = React.useState<Row | null>(null);
  const initFilters = React.useMemo(() => filtersFromHash(initHash), [initHash]);
  const initHashWindow = initFilters.window;
  const [window_, setWindow_] = React.useState(initHashWindow || 30);
  const [accountIdSet, setAccountIdSet] = React.useState<Set<string> | null>(null);
  const accountsRef = React.useRef<Row[]>([]);
  accountsRef.current = accounts;
  const metaRef = React.useRef<Meta | null>(null);
  metaRef.current = meta;
  const dimKey = useDimFilterKey();
  const [attrFilters, setAttrFilters] = React.useState(initFilters.attr);
  const [tagFilter, setTagFilterState] = React.useState(initFilters.tag);
  const [ownerFilter, setOwnerFilter] = React.useState(() => (initHash.get("owner") || "").trim());
  const initialRole = React.useMemo(() => {
    const fromHash = initHash.get("role");
    if (ROLES.includes(fromHash as string)) return fromHash as string;
    return getStoredRole() || "data_engineer";
  }, [initHash]);
  const [role, setRoleState] = React.useState(initialRole);
  const [nav, setNav] = React.useState<NavState>(() => {
    const p = navFromHash(initialRole);
    return p || { tab: homeForRole(initialRole), subtab: null, domain: null, focusQueryId: null };
  });
  const roleRef = React.useRef(initialRole);
  roleRef.current = role;
  const findingsRef = React.useRef<Finding[] | null>(null);
  findingsRef.current = findings;
  // Picking a role always lands on its home page.
  const applyRole = (next: string) => {
    try { localStorage.setItem("role", next); } catch (e) { /* this session's state still drives it */ }
    setRoleState(next);
    DrawerBus.close();
    setNav({ tab: homeForRole(next), subtab: null, domain: null, focusQueryId: null });
  };
  React.useEffect(() => { HashState.set({ role: role === "data_engineer" ? null : role }); }, [role]);
  React.useEffect(() => {
    const onHash = () => {
      const hashRole = HashState.get().get("role");
      const n = navFromHash(ROLES.includes(hashRole as string) ? hashRole! : roleRef.current);
      if (!n) return;
      setNav(n);
      const f = filtersFromHash(HashState.get());
      // A hand-edited w= the export never ran is ignored, as the window control disables it.
      const ws = metaRef.current && metaRef.current.windows;
      if (f.window && (!ws || ws.some((w: WindowOpt) => w.days === f.window && w.available))) setWindow_(f.window);
      setAttrFilters((prev) => (attrFiltersKey(prev) === attrFiltersKey(f.attr) ? prev : f.attr));
      setTagFilterState((prev) => (tagFilterStateKey(prev) === tagFilterStateKey(f.tag) ? prev : f.tag));
      const hOwner = (HashState.get().get("owner") || "").trim();
      setOwnerFilter((prev) => (prev.trim() === hOwner ? prev : hOwner));
      const hRole = HashState.get().get("role");
      if (ROLES.includes(hRole as string)) setRoleState((prev) => (hRole !== prev ? hRole! : prev));
      const list = accountsRef.current;
      if (list.length) {
        const next = accountSetFromHash(f.acctIds, list);
        setAccountIdSet((prev) => (sameSet(prev, next) ? prev : next));
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const dims = useDims();
  const place = placeOf(nav, role, findings);

  // A name with every value ticked stays in the picker but filters nothing.
  const activeTag = React.useMemo(() => narrowingTag(tagFilter), [tagFilter]);
  Api.setTagFilter(activeTag);
  Api.setOwnerFilter(ownerFilter);
  React.useEffect(() => { HashState.set({ owner: (ownerFilter || "").trim() || null }); }, [ownerFilter]);
  // Every lens can drill to the rows: the CTO's links land on the area's own panel, not the Guide.
  setCanDrill(true);

  React.useEffect(() => {
    Api.status().then(setAppState).catch((e) => setLoadError(String(e)));
  }, []);

  const ready = !!appState && appState.state === "ready";

  React.useEffect(() => {
    if (!ready) return;
    Api.meta().then((m: Meta) => {
      setMeta(m);
      setCostCutoff(m.cost_cutoff);
      // The app opens on the window GET /api/meta says this db actually has (open_window), never a
      // fixed default the db might not have, unless the hash already named one.
      // A link to a window the export never ran (w=7 on a 30-day export) opens on open_window too.
      const linked = initHashWindow && (m.windows || []).some((w: WindowOpt) => w.days === initHashWindow && w.available);
      if (!linked) setWindow_(m.open_window != null ? m.open_window : m.default_window);
      setCsvAllowed(m.csv_download !== false);
      if (m.brand && m.brand.name) document.title = m.brand.name;
    }).catch((e) => setLoadError(String(e)));
    Api.accounts().then((list: Row[]) => {
      setAccounts(list);
      setAccountIdSet(accountSetFromHash(initFilters.acctIds, list));
    }).catch((e) => setLoadError(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const attrMatchedIds = React.useMemo(() => {
    const activeKeys = Object.keys(attrFilters).filter((k) => attrFilters[k] && attrFilters[k].size > 0);
    if (activeKeys.length === 0) return null;
    const matched = new Set<string>();
    accounts.forEach((a) => {
      if (activeKeys.every((k) => attrFilters[k].has(a[k]))) matched.add(acctId(a));
    });
    return matched;
  }, [accounts, attrFilters]);

  const accountIds = React.useMemo(() => {
    if (!accountIdSet) return [];
    // "None" picked (an explicitly empty selection, not "not loaded yet") must never fall through to
    // [], this app's own "no filter = every account" convention: checked before either branch below,
    // so Account > None reads as no spend under every filter combination.
    if (accountIdSet.size === 0) return [NO_ACCOUNT_MATCH];
    if (attrMatchedIds === null) {
      if (accountIdSet.size === accounts.length) return [];
      return Array.from(accountIdSet);
    }
    const narrowed = Array.from(accountIdSet).filter((id) => attrMatchedIds.has(id));
    return narrowed.length === 0 ? [NO_ACCOUNT_MATCH] : narrowed;
  }, [accountIdSet, accounts.length, attrMatchedIds]);

  const effectiveAccountIdSet = React.useMemo(() => {
    if (!accountIdSet) return new Set<string>();
    if (attrMatchedIds === null) return accountIdSet;
    return new Set(Array.from(accountIdSet).filter((id) => attrMatchedIds.has(id)));
  }, [accountIdSet, attrMatchedIds]);

  React.useEffect(() => {
    if (accountIdSet === null) return;
    setFindings(null);
    Api.findings(window_, accountIds)
      .then((d: any) => {
        registerCheckTitles(d.findings);
        // Each finding carries the export's price, so a check that ran empty still reads "–" when unpriced.
        setFindings((d.findings || []).map((f: Finding) => ({ ...f, export_price: d.price_basis || null })));
      })
      .catch((e) => setLoadError(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [window_, JSON.stringify(accountIds), accountIdSet === null, Api.tagFilterKey(), Api.ownerFilterKey(), dimKey]);

  React.useEffect(() => {
    // The address names the place in the menu, so it survives the page behind it being replaced.
    HashState.set({
      tab: place.topic.id, subtab: partKey(place.part), domain: nav.domain || null, focus: place.part.tab === "guide" ? nav.focusQueryId || null : null,
      w: String(window_),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav, window_, place.topic.id, partKey(place.part)]);

  React.useEffect(() => {
    if (!accountIdSet) return;
    const allSelected = accounts.length > 0 && accountIdSet.size === accounts.length;
    HashState.set({ ws: allSelected ? null : Array.from(accountIdSet).join(",") });
  }, [accountIdSet, accounts.length]);

  React.useEffect(() => {
    const obj: Record<string, string> = {};
    Object.keys(attrFilters).forEach((k) => {
      if (attrFilters[k] && attrFilters[k].size > 0) obj[k] = Array.from(attrFilters[k]).join(",");
    });
    HashState.setGroup("attr_", obj);
  }, [attrFilters]);

  React.useEffect(() => {
    HashState.set({
      tags: tagFilter ? JSON.stringify(tagFilter.groups.map((g) => (g.all ? [g.key, g.display_key, g.values, 1] : [g.key, g.display_key, g.values]))) : null,
    });
  }, [tagFilter]);

  const toggleAccount = (id: string) => {
    setAccountIdSet((prev) => {
      // With every account ticked (the default), a click means "just this one", not "all but this one".
      if (prev && accounts.length > 1 && prev.size === accounts.length) return new Set([id]);
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const selectAll = () => setAccountIdSet(new Set(accounts.map((a) => acctId(a))));
  const selectNone = () => setAccountIdSet(new Set());
  const setManyAccounts = (ids: string[]) => setAccountIdSet(new Set(ids));

  const onAttrChange = (key: string, nextSet: Set<string>) => {
    setAttrFilters((prev) => {
      const next = { ...prev };
      if (nextSet && nextSet.size > 0) next[key] = nextSet; else delete next[key];
      return next;
    });
  };

  const filters = { window: window_, accountIds, accountIdSet: effectiveAccountIdSet, tag: activeTag };
  const pickerSelected = accountIdSet || new Set();
  const maxCat = (meta && meta.max_chart_categories) || 8;
  // The owner filter narrows only checks with an owner, role or user column: say how many.
  const ownerReach = React.useMemo(() => {
    if (!ownerFilter.trim() || !findings || !findings.some((f) => f.owner_applied != null)) return null;
    const n = findings.filter((f) => f.owner_applied === true).length;
    return `applies to ${fmtInt(n)} of ${fmtInt(findings.length)} checks`;
  }, [ownerFilter, findings]);

  const allFindingsIndex = React.useMemo(() => {
    const idx: Record<string, Finding> = {};
    (findings || []).forEach((f) => { idx[f.query_id] = f; });
    return idx;
  }, [findings]);

  // A target names a page (tab, subtab) or a place in the menu (topic id, part key).
  const cameFrom = React.useRef<{ tab: string; subtab: string; label: string } | null>(null);
  const goTo = React.useCallback((target: GoTo) => {
    HashState.step();
    // Going somewhere leaves the opened check.
    DrawerBus.close();
    const p = pageForLink(target.tab || "findings", target.subtab || null, roleRef.current, findingsRef.current);
    if (target.tab === "obj-find" && !target.focusQueryId) clearProfile();
    setNav({
      tab: p ? p.tab : "findings",
      subtab: p ? p.subtab : null,
      domain: target.domain || null,
      focusQueryId: target.focusQueryId || null,
    });
  }, []);

  // A link that names a check opens it over its page; the Guide shows it itself.
  // `focus` is used up by that, so Back, a reload and a copied link follow `open` alone.
  React.useEffect(() => {
    if (!nav.focusQueryId || nav.tab === "guide") return;
    const id = nav.focusQueryId;
    setNav((prev) => ({ ...prev, focusQueryId: null }));
    if (!DrawerBus.get()) DrawerBus.open({ id });
  }, [nav]);
  const opened = useDrawer();
  const partFromHash = () => { const t = HashState.get().get("part"); return FINDING_TABS.some(([k]) => k === t) ? t! : "main"; };
  const [checkTab, setCheckTab] = React.useState(partFromHash);
  // The story page's own tab, in the hash so a link opens it; another thing starts at its overview.
  const target = useTarget(), targetKey = target ? `${target.kind}|${target.id}` : "";
  const [thingAt, setThingAt] = React.useState<{ key: string; tab: string }>(() => ({ key: targetKey, tab: HashState.get().get("pt") || "main" }));
  const thingTab = thingAt.key === targetKey ? thingAt.tab : "main";
  const setThingTab = (t: string) => { setThingAt({ key: targetKey, tab: t }); HashState.set({ pt: t === "main" ? null : t }); };
  React.useEffect(() => { if (thingAt.key !== targetKey) { HashState.set({ pt: null }); window.scrollTo?.(0, 0); } }, [targetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const openedKey = opened ? `${opened.id}|${opened.val || ""}` : "";
  const wasOpen = React.useRef(openedKey);
  const scrollAt = React.useRef(0);
  // Opening keeps the page's place and starts the check at the top; Back puts the place back.
  const pageAt = React.useRef("");
  const pageNow = `${nav.tab}|${nav.subtab}`;
  React.useLayoutEffect(() => {
    if (openedKey === wasOpen.current) return;
    if (openedKey && wasOpen.current === "") { setCheckTab(partFromHash()); pageAt.current = pageNow; }
    window.scrollTo?.(0, openedKey || pageNow !== pageAt.current ? 0 : scrollAt.current);
    wasOpen.current = openedKey;
  }, [openedKey]);
  React.useEffect(() => {
    const onScroll = () => { if (!DrawerBus.get()) scrollAt.current = window.scrollY; };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  React.useEffect(() => { HashState.set({ part: openedKey && checkTab !== "main" ? checkTab : null }); }, [openedKey, checkTab]);
  const closeCheck = () => {
    DrawerBus.close();
  };

  const onExternalJump = React.useCallback((queryId: string) => {
    const row = allFindingsIndex[queryId];
    if (!row) return;
    const home = homeForQuery(row);
    goTo({ ...home, focusQueryId: queryId, domain: row.domain });
  }, [allFindingsIndex, goTo]);

  const activeFilterCount = Object.keys(attrFilters).filter((k) => attrFilters[k] && attrFilters[k].size > 0).length
    + (activeTag ? activeTag.groups.length : 0)
    + (ownerFilter.trim() ? 1 : 0)
    + (dimKey ? Object.values(Api.dimFilter()).filter((v) => v && v.length).length : 0)
    + (accountIdSet && accounts.length > 1 && accountIdSet.size !== accounts.length ? 1 : 0);

  const brandOf = (src: Row | null) => src && src.brand && src.brand.name;
  const brandName = brandOf(meta) || brandOf(appState) || BRAND_NAME;

  if (appState && appState.state !== "ready") {
    if (nav.tab === "guide") {
      return (
        <div className="shell">
          <div className="topbar">
            <div className="brand">
              <span className="brand-title">{brandName}</span>
            </div>
          </div>
          <ErrorBoundary><GuideTab focus={nav.focusQueryId} filters={filters} /></ErrorBoundary>
        </div>
      );
    }
    return <FirstRunScreen appState={appState} />;
  }

  if (appState === null && !loadError) {
    return (
      <div className="fr-shell">
        <div className="brand fr-brand">
          <span className="brand-title">{brandName}</span>
        </div>
        <div className="loading-note">…</div>
      </div>
    );
  }

  const windowOptions = (meta && meta.window_options) || [7, 30, 90];
  const windows = (meta && meta.windows) || windowOptions.map((d: number) => ({ days: d, available: true, covered_days: d, partial: false }));

  // Tiles read the window's dates and covered days; set before any child renders.
  setWindowCoverage(meta && meta.windows);
  setDataYear(meta && meta.as_of_date);
  setAuditRange(windowRangeLabel(meta && meta.as_of_date, filters.window, meta && meta.snapshot_days));

  const page = { tab: place.part.tab, subtab: place.part.subtab };
  const thing = page.tab === "profile" && target ? THINGS[target.kind] || null : null;
  // The menu marks the area the thing belongs to; Back returns to the page it was opened from.
  const thingPage = thing ? pageForLink(thing.back.tab, null, role, findings || []) : null;
  const thingPlace = thingPage ? placeOf(thingPage, role, findings || []) : null;
  if (page.tab !== "profile") cameFrom.current = { tab: place.topic.id, subtab: partKey(place.part), label: place.topic.label };
  const thingBack = thing ? cameFrom.current || { ...thing.back, subtab: undefined } : null;
  const ownPages = ["guide", "money", "tags", "profile", "states", "findings", "findings-all", "findings-object", "findings-kinds"];
  const screen = screenOf(page);
  const Screen = screen ? (screen.parts.find((x) => x.key === page.subtab) || screen.parts[0]).View : null;
  // What the organization pages would need, when none of a topic's parts can show.
  const requires = place.hidden ? [...new Set((findings || []).filter((f) => place.topic.parts.some((x) => {
    const h = homeForQuery(f);
    return h.tab === x.tab && h.subtab === x.subtab;
  })).map((f) => f.not_assessed && f.not_assessed.requires).filter(Boolean))] : [];
  const openedFinding = opened ? allFindingsIndex[opened.id] || null : null;
  const openedList = opened && findings ? checksOfTopic(place.topic.parts, opened.id, findings) : [];
  const openCheck = (id: string) => { DrawerBus.open({ id }); window.scrollTo?.(0, 0); };
  const over = opened && findings ? {
    left: <button type="button" className="k-back" onClick={closeCheck}>{`← Back to ${place.topic.label}, where you were`}</button>,
    acts: <FindingActs list={openedList} id={opened.id} filters={filters} title={getCheckLabel(opened.id, openedFinding && openedFinding.title).title} onOpen={openCheck}
      match={opened.col && opened.val != null ? [`${opened.col}:${opened.val}`] : null} label={opened.label} />,
    tabs: FINDING_TABS, tab: checkTab, onTab: setCheckTab,
    children: (
      <ErrorBoundary key={openedKey}>
        {openedFinding
          ? <FindingPage target={opened} finding={openedFinding} filters={filters} meta={meta} tab={checkTab} onTab={setCheckTab} goTo={goTo} findingsById={allFindingsIndex}
            onOpen={openCheck} onWiden={() => DrawerBus.open({ id: opened.id })} />
          : <div className="k"><State tone="warn" title="This check is not in this export">{`${opened.id} is unknown here: the link may be from another version.`}</State></div>}
      </ErrorBoundary>
    ),
  } : null;
  // A thing's story page: drawn over, under the area it belongs to, with its own tabs.
  const thingOver = !over && thing && findings ? {
    left: <button type="button" className="k-back" onClick={() => { HashState.noStep(); goTo({ tab: thingBack!.tab, subtab: thingBack!.subtab }); }}>{`← Back to ${thingBack!.label}`}</button>,
    acts: <><PageCopyLink className="k-btn" /><button type="button" className="k-btn" onClick={printWholePage}>Save as PDF</button></>,
    tabs: thingTabs(thing), tab: thingTab, onTab: setThingTab,
    children: <ErrorBoundary key={`${target!.kind}|${target!.id}`}><ThingPage thing={thing} id={target!.id} tab={thingTab} p={{ filters, meta, role: role || "", goTo, findings, findingsById: allFindingsIndex }} /></ErrorBoundary>,
  } : null;
  return (
    <Frame
      over={over || thingOver}
      notes={<>
      <TagScopeBanner tag={activeTag} />

      {loadError && (
        <div className="honest-card error" style={{ marginBottom: 16 }}>
          <div className="h-title">Could not load</div>
          <div className="h-note mono">{loadError}</div>
        </div>
      )}
      </>}
      floating={<TaskPanelOverlay windowDays={window_} />}
      meta={meta} role={role} onRoleChange={applyRole}
      windows={windows} windowDays={window_} onSetWindow={setWindow_}
      findings={findings} goTo={goTo}
      area={(thingPlace || place).area} topic={(thingPlace || place).topic} part={(thingPlace || place).part}
      headline={page.tab === "states" ? <>Examples only: every state says <b>what happened</b> and <b>what to do next</b>.</>
        : page.tab === "guide" ? "What every page shows, and where its numbers come from" : undefined}
      sub={page.tab === "states" ? "The words are examples and no finding of your account; the figures are read from their checks." : undefined}
      status={<SnapshotStatus meta={meta} />}
      money={priceLabelOf(meta)}
      footer={<BrandFooter meta={meta} />}
      filters={(
        <FiltersControl
          meta={meta}
          filtersWindow={window_}
          accounts={accounts}
          pickerSelected={pickerSelected}
          toggleAccount={toggleAccount}
          selectAll={selectAll}
          selectNone={selectNone}
          setManyAccounts={setManyAccounts}
          attrFilters={attrFilters}
          onAttrChange={onAttrChange}
          tagFilter={tagFilter}
          onTagChange={setTagFilterState}
          ownerFilter={ownerFilter}
          onOwnerChange={setOwnerFilter}
          accountIds={accountIds}
          ownerReach={ownerReach}
          activeCount={activeFilterCount}
        />
      )}
    >
      <div className="c-content">
      <div className="app-body">
        {/* Overviews and Actions get the roomier executive look (c_exec.css). */}
        <div className={`app-main${["overview", "money", "actions"].includes(page.tab) ? " exec" : ""}`}>
          {findings === null && !loadError && <div className="loading-note">…</div>}

          {findings !== null && !place.hidden && !Screen && !ownPages.includes(page.tab)
            && !((role === "cto" || role === "data_engineer") && page.tab === "overview") && (
            <ErrorBoundary>
              <AreaPage
                key={Api.ownerFilterKey() + dimKey}
                areaKey={page.tab}
                findings={findings}
                filters={filters}
                dims={dims}
                maxCat={maxCat}
                meta={meta}
                allFindingsIndex={allFindingsIndex}
                onExternalJump={onExternalJump}
                initialSubtab={page.subtab}
                topicLabel={place.topic.label}
                setManyAccounts={setManyAccounts}
                goTo={goTo}
                summaryOnly={false}
                role={role}
                roleAreas={roleAreasFor(role)}
              />
            </ErrorBoundary>
          )}

          {/* CFO's Money home; the CTO's Overview is its posture page. */}
          {findings !== null && page.tab === "money" && (
            <ErrorBoundary>
              <MoneyTab filters={filters} meta={meta} findingsById={allFindingsIndex} goTo={goTo} role={role} />
            </ErrorBoundary>
          )}
          {findings !== null && role === "cto" && page.tab === "overview" && (
            <ErrorBoundary>
              <CtoOverview filters={filters} meta={meta} findingsById={allFindingsIndex} goTo={goTo} role={role} roleAreas={roleAreasFor(role)} />
            </ErrorBoundary>
          )}
          {findings !== null && role === "data_engineer" && page.tab === "overview" && (
            <ErrorBoundary>
              <DeOverview filters={filters} meta={meta} findingsById={allFindingsIndex} goTo={goTo} role={role} />
            </ErrorBoundary>
          )}

          {findings !== null && page.tab === "tags" && (
            <ErrorBoundary><TagsRoute filters={filters} meta={meta} role={role} /></ErrorBoundary>
          )}

          {findings !== null && page.tab === "profile" && (
            <ErrorBoundary><ProfilePage filters={filters} meta={meta} findingsById={allFindingsIndex} goTo={goTo} role={role} /></ErrorBoundary>
          )}

          {findings !== null && place.hidden && (
            <div className="k">
              <State tone="warn" title={`${place.topic.label}: no check behind this page ran`}
                acts={<button type="button" className="k-btn" onClick={() => goTo({ tab: "trust", subtab: "coverage.couldnt" })}>What did not run, and how to get access</button>}>
                {`Not a clean result, and not $0. It needs ${requires.length ? requires.join("; ") : "the organization views (ORGANIZATION_USAGE)"}.`}
              </State>
            </div>
          )}

          {findings !== null && Screen && (
            <ErrorBoundary key={`${page.tab}|${page.subtab}`}>
              <div className="k k-page"><Screen filters={filters} meta={meta} role={role} goTo={goTo} findings={findings} findingsById={allFindingsIndex} /></div>
            </ErrorBoundary>
          )}

          {findings !== null && page.tab.startsWith("findings") && (
            <ErrorBoundary><ChecksPage part={page.tab} findings={findings} filters={filters} meta={meta} role={role} goTo={goTo} /></ErrorBoundary>
          )}

          {page.tab === "states" && (
            <ErrorBoundary><StatesPage filters={filters} meta={meta} role={role} findings={findings} goTo={goTo} /></ErrorBoundary>
          )}

          {page.tab === "guide" && (
            <ErrorBoundary><GuideTab focus={nav.focusQueryId} filters={filters} findingsById={allFindingsIndex} meta={meta} role={role} /></ErrorBoundary>
          )}
        </div>
      </div>

      </div>
    </Frame>
  );
}

