// web/src/components/frame.tsx -- the shell every page renders in: top bar, the 10 areas, the band (topics,
// headline, page buttons), the topic's sub-tabs, footer and keyboard. What a page shows is not its business.
import React from "react";
import { BRAND_NAME, Busy } from "../api";
import { fmtInt } from "../format";
import { PageCopyLink } from "./fixcopy_button";
import { Find } from "./frame_find";
import { BandSlot } from "./frame_band";
import { areaFacts, topicFacts } from "./frame_menu";
import type { AreaFact } from "./frame_menu";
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

/** "4 critical, 2 warnings" of a page, as two small figures. */
const Counts = ({ f }: { f: AreaFact }) => !f.crit && !f.warn ? <i className={`k-mk k-${f.mark}`} role="img" aria-label={f.fact || "look"} title={f.fact || undefined} /> : <span className="k-cnt" title={f.fact || undefined}>{f.crit ? <span className="k-c1"><i className="k-mk k-act" aria-hidden="true" />{f.crit}<span className="k-sr"> critical</span></span> : null}{f.warn ? <span className="k-c2"><i className="k-mk k-look" aria-hidden="true" />{f.warn}<span className="k-sr"> warnings</span></span> : null}</span>;
// ─────────── Colours: Snowflake blue on white, or on night blue; white until the reader picks.
const storedColours = () => { try { return localStorage.getItem("colours") === "night" ? "night" : "snow"; } catch (e) { return "snow"; } };
const paint = (c: string) => { if (c === "night") document.documentElement.setAttribute("data-theme", "night"); else document.documentElement.removeAttribute("data-theme"); };
if (typeof document !== "undefined") paint(storedColours());
export function ColourPicker() {
  const [c, setC] = React.useState(storedColours);
  const pick = (v: string) => { try { localStorage.setItem("colours", v); } catch (e) { /* this session's state still drives it */ } paint(v); setC(v); };
  return <span className="k-seg" role="group" aria-label="Colours">{[["snow", "Light"], ["night", "Night"]].map(([k, l]) => <button key={k} type="button" aria-pressed={c === k} onClick={() => pick(k)}>{l}</button>)}</span>;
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

const narrow = () => { try { return window.matchMedia("(max-width: 1000px)").matches; } catch (e) { return false; } };
/** The menu is open until the reader hides it; on a narrow screen it starts hidden. */
const menuShown = () => { if (narrow()) return false; try { return localStorage.getItem("menu") !== "0"; } catch (e) { return true; } };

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
  // and so does a topic its area's menu leaves out.
  const own = mine.find((a) => a.id === area.id);
  const areas = !own ? [...mine, area] : own.topics.includes(topic) ? mine : mine.map((a) => (a === own ? { ...a, topics: [...a.topics, topic] } : a));
  const facts = React.useMemo(() => areaFacts(role, findings, meta), [role, findings, meta]);
  const marks = React.useMemo(() => topicFacts(role, findings), [role, findings]);
  const [menu, setMenu0] = React.useState(menuShown);
  const setMenu = (on: boolean) => { try { if (!narrow()) localStorage.setItem("menu", on ? "1" : "0"); } catch (e) { /* this session's state still drives it */ } setMenu0(on); };
  const firstOf = (a: Area) => a.topics[0];
  const open = (t: Topic, p?: Part) => {
    const to = p || partsOf(t, role, findings)[0] || t.parts[0];
    goTo({ tab: t.id, subtab: partKey(to) });
    window.scrollTo?.(0, 0);
  };
  // On a narrow screen the menu lies over the page: it closes when a page is chosen.
  const openMenu = (t: Topic) => { open(t); if (narrow()) setMenu(false); };
  const hrefOf = (t: Topic, p?: Part) => navHref({ tab: t.id, subtab: partKey(p || partsOf(t, role, findings)[0] || t.parts[0]), focus: null, domain: null, view: null });
  useFrameKeys(areas, (a) => open(firstOf(a)));
  // The open part stays listed even when the role's menu leaves it out, so the bar always shows where one is.
  const listed = partsOf(topic, role, findings);
  const parts = listed.includes(part) || !listed.length ? listed : [...listed, part];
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
  const look: { logo?: string | null; color?: string | null } = (meta && meta.brand_look) || {};
  React.useEffect(() => {
    if (!look.color) return;
    const html = document.documentElement, own = look.color.startsWith("#");
    html.setAttribute("data-brand", own ? "own" : look.color);
    if (own) html.style.setProperty("--brand", look.color);
  }, [look.color]);
  const span = windowSpan(meta && meta.as_of_date, windowDays, meta && meta.snapshot_days);
  return (
    <div className="k-app">
      <div className="k">
        <BusyBar />
        <div className="k-top">
          <button type="button" className="k-btn k-menub" aria-expanded={menu} aria-controls="k-side" title={menu ? "Hide the menu" : "Show the menu"} onClick={() => setMenu(!menu)}><span aria-hidden="true">☰</span><span className="k-sr">Menu</span></button>
          <MenuLink className="k-logo" href={hrefOf(firstOf(mine[0]))} current={false} go={() => open(firstOf(mine[0]))}>{look.logo ? <img src={look.logo} alt="" /> : <CrossMark />}{brand}</MenuLink>
          <Find windowDays={windowDays} role={role} findings={findings} goTo={goTo} inputId="k-find" />
          <RangeText meta={meta} windowDays={windowDays} />
          <PeriodControl windows={windows} value={windowDays} onChange={onSetWindow} />
          {filters}
          <RolePicker role={role} onChange={onRoleChange} />
          <ColourPicker />
        </div>
      </div>
      <div className={menu ? "k-shell k-withside" : "k-shell"}>
      <aside className="k-side" id="k-side" hidden={!menu}>
        <nav aria-label="Pages">
          {areas.map((a) => {
            const f = facts[a.id], at = a.id === area.id;
            return (
              <div key={a.id} className={at ? "k-sidea k-on" : "k-sidea"}>
                <MenuLink href={hrefOf(firstOf(a))} current={at && a.topics.length === 1} go={() => openMenu(firstOf(a))}>
                  <b>{a.label}</b>
                  {f && f.mark && <Counts f={f} />}
                </MenuLink>
                {at && a.topics.length > 1 && <div className="k-sidet">{a.topics.map((t) => {
                  const m = marks[t.id];
                  return <MenuLink key={t.id} href={hrefOf(t)} current={t === topic} go={() => openMenu(t)}><span>{t.label}</span>{m && m.mark && <Counts f={m} />}</MenuLink>;
                })}</div>}
              </div>
            );
          })}
        </nav>
      </aside>
      <div className="k-col">
      <div className="k">
        <header className="k-band">
          <div className="k-bar1">
            {over ? over.left : <span className="k-where">{area.label === topic.label ? topic.label : <>{area.label} <i aria-hidden="true">›</i> <b>{topic.label}</b></>}</span>}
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
        <span>{`${money || "No price loaded"} · ${span ? span.days : windowDays} days · UTC`}</span>
        <span>{status} · <MenuLink href={navHref({ tab: "trust", subtab: "coverage.sources" })} current={false} go={() => goTo({ tab: "trust", subtab: "coverage.sources" })}>How it is worked out</MenuLink></span>
        {footer}
      </footer>
      </div>
      </div>
    </div>
  );
}
