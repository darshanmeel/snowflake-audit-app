// web/src/components/frame.tsx -- the shell every page renders in: top bar, the 10 areas, the band (topics,
// headline, page buttons), the topic's sub-tabs, footer and keyboard. What a page shows is not its business.
import React from "react";
import { BRAND_NAME, Busy } from "../api";
import { fmtInt } from "../format";
import { PageCopyLink } from "./fixcopy_button";
import { Find } from "./frame_find";
import { BandSlot } from "./frame_band";
import { MARK_WORD, areaFacts } from "./frame_menu";
import { ROLE_LABEL, ROLE_MENU, areasForRole, partKey, partLabel, partsOf } from "./frame_nav";
import type { Area, Part, Topic } from "./frame_nav";
import { navHref } from "./nav_hash";
import { _dayMonth, windowSpan } from "./overview_tile";
import { printWholePage } from "./primitives";
import type { Finding, GoToFn, Meta } from "../types";

export interface WindowOpt { days: number; available: boolean; covered_days: number; partial: boolean }

// While any data is loading: a moving bar along the top and "Loading…", shown after a short delay so quick
// requests do not flicker.
function BusyBar() {
  const n = React.useSyncExternalStore(Busy.subscribe, Busy.count, Busy.count);
  const [shown, setShown] = React.useState(false);
  React.useEffect(() => {
    if (!n) { setShown(false); return undefined; }
    const t = setTimeout(() => setShown(true), 250);
    return () => clearTimeout(t);
  }, [n > 0]);  // eslint-disable-line react-hooks/exhaustive-deps
  if (!shown || !n) return null;
  return <div className="busy" role="status" aria-live="polite"><span className="busy-bar" /><span className="busy-text">Loading…</span></div>;
}

// ─────────── Theme: light or dark; with nothing stored it follows the OS.
export function getStoredThemeMode() {
  try {
    const v = localStorage.getItem("theme");
    return v === "light" || v === "dark" ? v : null;
  } catch (e) {
    return null;
  }
}
const prefersDark = () => !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
export function applyTheme(mode: string | null) {
  const dark = mode === "dark" || (mode === null && prefersDark());
  if (dark) document.documentElement.setAttribute("data-theme", "dark");
  else document.documentElement.removeAttribute("data-theme");
  // Charts that read CSS variables at render time re-render on this event.
  window.dispatchEvent(new Event("themechange"));
}

export function ThemeToggle() {
  const [mode, setMode] = React.useState(getStoredThemeMode);
  const [osDark, setOsDark] = React.useState(prefersDark);
  React.useEffect(() => { applyTheme(mode); }, [mode, osDark]);
  React.useEffect(() => {
    const mq = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)");
    if (!mq || !mq.addEventListener) return undefined;
    const onChange = () => setOsDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const isDark = mode === "dark" || (mode === null && osDark);
  const choose = (next: string) => {
    try { localStorage.setItem("theme", next); } catch (e) { /* this session's state still drives it */ }
    setMode(next);
  };
  return (
    <span className="k-seg" role="group" aria-label="Theme">
      <button type="button" aria-pressed={!isDark} onClick={() => choose("light")}>Light</button>
      <button type="button" aria-pressed={isDark} onClick={() => choose("dark")}>Dark</button>
    </span>
  );
}

// ─────────── Period: one button per GET /api/meta `windows` entry. A window this database never exported is
// disabled with the reason; a partly exported one says "partial", so "30 d" never reads as a full 30 days.
export function PeriodControl({ windows, value, onChange }: { windows: WindowOpt[]; value: number; onChange: (days: number) => void }) {
  const held = Math.max(0, ...windows.filter((w) => w.available).map((w) => w.covered_days || 0));
  return (
    <span className="k-seg" role="group" aria-label="Period">
      {windows.map((w) => (
        <button key={w.days} type="button" aria-pressed={value === w.days} disabled={!w.available} onClick={() => onChange(w.days)}
          title={!w.available ? (held ? `This export holds ${fmtInt(held)} days` : "Not in this export")
            : w.partial ? `Partial: ${fmtInt(w.covered_days)} of ${w.days} days exported` : `${w.days} days`}>
          {w.days} d{w.partial ? " partial" : ""}
        </button>
      ))}
    </span>
  );
}

// "22 Aug to 20 Sep 2026 · data to 20 Sep": the days the figures cover, and today when it is in, as partial.
export function RangeText({ meta, windowDays }: { meta: Meta | null; windowDays: number }) {
  const s = windowSpan(meta && meta.as_of_date, windowDays, meta && meta.snapshot_days);
  if (!s) return <span className="k-dto">{meta ? "no data loaded" : "…"}</span>;
  return (
    <span className="k-dto">
      <b>{`${_dayMonth(s.first)} to ${_dayMonth(s.last)} ${new Date(s.last).getUTCFullYear()}`}</b>
      {` · data to ${_dayMonth(s.last)}${s.partialDay != null ? `, ${_dayMonth(s.partialDay)} partial` : ""}`}
    </span>
  );
}

// A menu in the top bar: closes on Esc, on a click elsewhere, and when its content asks.
function Pop({ label, title, children }: { label: React.ReactNode; title?: string; children: (close: () => void) => React.ReactNode }) {
  const ref = React.useRef<HTMLDetailsElement>(null);
  React.useEffect(() => {
    const shut = () => { if (ref.current) ref.current.open = false; };
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) shut(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !ref.current || !ref.current.open) return;
      shut();
      ref.current.querySelector("summary")!.focus();
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, []);
  return (
    <details className="k-pop" ref={ref}>
      <summary className="k-btn" title={title}>{label}</summary>
      <div className="k-panel">{children(() => { if (ref.current) ref.current.open = false; })}</div>
    </details>
  );
}

export function RolePicker({ role, onChange }: { role: string; onChange: (role: string) => void }) {
  return (
    <Pop title="Picks the areas you see and where you start. The data is the same for every role."
      label={<><span className="k-mut">Role</span>{ROLE_LABEL[role]}</>}>
      {(close) => (
        <div className="k-roles" role="radiogroup" aria-label="Role">
          {ROLE_MENU.map(([r, says]) => (
            <label key={r}>
              <input type="radio" name="role" value={r} checked={r === role} onChange={() => { onChange(r); close(); }} />
              <span>{ROLE_LABEL[r]}<small>{says}</small></span>
            </label>
          ))}
        </div>
      )}
    </Pop>
  );
}

const CrossMark = () => (
  <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
    <circle cx="11" cy="11" r="7.5" fill="none" strokeWidth="2" /><path d="M11 0V7M11 15V22M0 11H7M15 11H22" fill="none" strokeWidth="2" />
  </svg>
);

// 1 to 9 and 0 open an area, / goes to Find, J and K move over rows, Enter opens the marked one, [ and ] step
// through the checks, Esc closes the open row and then the check.
// Nothing fires while the reader types or a window is open over the page.
function useFrameKeys(areas: Area[], openArea: (a: Area) => void) {
  const live = React.useRef({ areas, openArea });
  live.current = { areas, openArea };
  React.useEffect(() => {
    let cur: Element | null = null;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable) return;
      if (document.querySelector('[aria-modal="true"], .k-pop[open], .ws-pop')) return;
      const k = e.key.toLowerCase();
      if (k === "/") { e.preventDefault(); document.getElementById("k-find")?.focus(); return; }
      if (/^[0-9]$/.test(k)) { const a = live.current.areas[k === "0" ? 9 : Number(k) - 1]; if (a) live.current.openArea(a); return; }
      if (k === "[" || k === "]") { document.querySelector<HTMLElement>(k === "[" ? "[data-prev]" : "[data-next]")?.click(); return; }
      if (k === "j" || k === "k") {
        const rows = [...document.querySelectorAll<HTMLElement>(".k-win, .k-tr")].filter((r) => !r.closest("[hidden]"));
        if (!rows.length) return;
        const at = cur ? rows.indexOf(cur as HTMLElement) : -1;
        rows.forEach((r) => r.classList.remove("k-cur"));
        cur = rows[Math.max(0, Math.min(rows.length - 1, at + (k === "j" ? 1 : -1)))];
        cur.classList.add("k-cur");
        cur.scrollIntoView?.({ block: "nearest" });
      } else if (k === "enter" && t === document.body && cur && cur.isConnected) (cur as HTMLDetailsElement).open = !(cur as HTMLDetailsElement).open;
      else if (k === "escape") {
        const open = [...document.querySelectorAll<HTMLDetailsElement>(".k-win[open], .k-tr[open]")].filter((r) => !r.closest("[hidden]")).pop();
        if (open) { open.open = false; open.querySelector("summary")?.focus({ preventScroll: true }); } else document.querySelector<HTMLElement>(".k-back")?.click();
      }
    };
    // Before the menus' own Esc, which would hide that a menu was open.
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);
}

// A link that moves inside the app on a plain click and stays a real link for a new tab.
function MenuLink({ href, go, current, className, children }: { href: string; go: () => void; current: boolean; className?: string; children: React.ReactNode }) {
  return (
    <a href={href} className={className} aria-current={current ? "page" : undefined}
      onClick={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); go(); }}>
      {children}
    </a>
  );
}

export interface FrameProps {
  meta: Meta | null; role: string; onRoleChange: (role: string) => void;
  windows: WindowOpt[]; windowDays: number; onSetWindow: (days: number) => void;
  findings: Finding[] | null; goTo: GoToFn;
  area: Area; topic: Topic; part: Part;
  /** The band's headline when the page does not bring its own (PageIntro). */
  headline?: React.ReactNode; sub?: React.ReactNode;
  /** An opened check: its way back, its buttons and its own sub-tabs, in place of the topic's. */
  over?: { left: React.ReactNode; acts: React.ReactNode; tabs: [string, string][]; tab: string; onTab: (t: string) => void; children: React.ReactNode } | null;
  /** Above the page or the opened check: the tag in force, a load error. */
  notes?: React.ReactNode;
  /** Over either of them: the task panel. */
  floating?: React.ReactNode;
  filters: React.ReactNode; status: React.ReactNode; money?: string | null; footer?: React.ReactNode;
  children: React.ReactNode;
}

export function Frame({ meta, role, onRoleChange, windows, windowDays, onSetWindow, findings, goTo, area, topic, part, headline, sub, over, notes, floating, filters, status, money, footer, children }: FrameProps) {
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  const [aside, setAside] = React.useState<HTMLElement | null>(null);
  const mine = areasForRole(role);
  // A link may open an area the role's menu leaves out: it joins the menu while it is open.
  const areas = mine.includes(area) ? mine : [...mine, area];
  const facts = React.useMemo(() => areaFacts(role, findings, meta), [role, findings, meta]);
  const firstOf = (a: Area) => a.topics[0];
  const open = (t: Topic, p?: Part) => {
    const to = p || partsOf(t, role, findings)[0] || t.parts[0];
    goTo({ tab: t.id, subtab: partKey(to) });
    window.scrollTo?.(0, 0);
  };
  const hrefOf = (t: Topic, p?: Part) => navHref({ tab: t.id, subtab: partKey(p || partsOf(t, role, findings)[0] || t.parts[0]), focus: null, domain: null, view: null });
  useFrameKeys(areas, (a) => open(firstOf(a)));
  // The open part stays listed even when the role's menu leaves it out, so the bar always shows where one is.
  const listed = partsOf(topic, role, findings);
  const parts = listed.includes(part) || !listed.length ? listed : [...topic.parts.filter((p) => p === part || listed.includes(p)), ...(topic.parts.includes(part) ? [] : [part])];
  const tabs = React.useRef<HTMLDivElement>(null);
  const onTabKey = (e: React.KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = (parts.indexOf(part) + step + parts.length) % parts.length;
    open(topic, parts[i]);
    (tabs.current?.children[i] as HTMLElement | undefined)?.focus();
  };
  const brand = (meta && meta.brand && meta.brand.name) || BRAND_NAME;
  const span = windowSpan(meta && meta.as_of_date, windowDays, meta && meta.snapshot_days);
  return (
    <div className="k-app">
      <div className="k">
        <BusyBar />
        <div className="k-top">
          <MenuLink className="k-logo" href={hrefOf(firstOf(mine[0]))} current={false} go={() => open(firstOf(mine[0]))}><CrossMark />{brand}</MenuLink>
          <Find windowDays={windowDays} role={role} findings={findings} goTo={goTo} inputId="k-find" />
          <RangeText meta={meta} windowDays={windowDays} />
          <PeriodControl windows={windows} value={windowDays} onChange={onSetWindow} />
          {filters}
          <RolePicker role={role} onChange={onRoleChange} />
          <ThemeToggle />
        </div>
        <nav className="k-areas" aria-label="Areas">
          {areas.map((a) => {
            const f = facts[a.id];
            return (
              <MenuLink key={a.id} href={hrefOf(firstOf(a))} current={a === area} go={() => open(firstOf(a))}>
                <b>{a.label}</b>
                {f && f.mark && <i className={`k-mk k-${f.mark}`} role="img" aria-label={MARK_WORD[f.mark]} title={MARK_WORD[f.mark]} />}
                {f && f.fact && <span className="k-fa" title={a === area ? f.fact : undefined}>{f.fact}</span>}
              </MenuLink>
            );
          })}
        </nav>
        <header className="k-band">
          <div className="k-bar1">
            {over ? over.left : <nav className="k-topics" aria-label="Topics">
              {area.topics.map((t) => <MenuLink key={t.id} href={hrefOf(t)} current={t === topic} go={() => open(t)}>{t.label}</MenuLink>)}
            </nav>}
            <div className="k-acts">
              {over ? over.acts : <><PageCopyLink className="k-btn" /><button type="button" className="k-btn" onClick={printWholePage}>Save as PDF</button></>}
            </div>
          </div>
          <div className="k-slot" ref={setSlot} />
          <div className="k-fallback">
            <h1 className="k-m">{headline || topic.label}</h1>
            {sub && <p className="k-sub">{sub}</p>}
          </div>
        </header>
        {over && (
          <div className="k-bar">
            <div className="k-tabbar" role="tablist" aria-label="This check">
              {over.tabs.map(([k, l], i) => (
                <button key={k} type="button" role="tab" aria-selected={k === over.tab} tabIndex={k === over.tab ? 0 : -1} onClick={() => over.onTab(k)}
                  onKeyDown={(e) => {
                    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                    if (!step) return;
                    e.preventDefault();
                    const n = (i + step + over.tabs.length) % over.tabs.length;
                    over.onTab(over.tabs[n][0]);
                    (e.currentTarget.parentElement!.children[n] as HTMLElement).focus();
                  }}>{l}</button>
              ))}
            </div>
          </div>
        )}
        {!over && parts.length > 1 && (
          <div className="k-bar">
            <div className="k-tabbar" role="tablist" aria-label={`${topic.label}: parts`} ref={tabs} onKeyDown={onTabKey}>
              {parts.map((p) => (
                <button key={partKey(p)} type="button" role="tab" aria-selected={p === part} tabIndex={p === part ? 0 : -1} onClick={() => open(topic, p)}>{partLabel(p)}</button>
              ))}
            </div>
          </div>
        )}
      </div>
      {notes && <div className="k-body k-notes">{notes}</div>}
      {/* The page under an opened check stays as it was left: hidden, its headline drawn off screen. */}
      <div hidden ref={setAside} />
      <BandSlot.Provider value={over ? aside : slot}><main className="c-main" hidden={!!over}>{children}</main></BandSlot.Provider>
      {over && <BandSlot.Provider value={slot}><main className="k-body">{over.children}</main></BandSlot.Provider>}
      {floating}
      <footer className="k k-foot">
        <span>{`Money: ${money || "no price loaded"}, ${span ? span.days : windowDays} days unless the row says otherwise. Days are UTC.`}</span>
        <span>{status} · <MenuLink href={navHref({ tab: "trust", subtab: "coverage.sources" })} current={false} go={() => goTo({ tab: "trust", subtab: "coverage.sources" })}>How it is worked out</MenuLink></span>
        {footer}
      </footer>
    </div>
  );
}
