// web/src/components/drawer.tsx -- which check is open, if any (finding_page.tsx draws it). It lives in the
// address (open=<id>, and ocol/oval when narrowed to one object), so a link reopens it.
import React from "react";
import { HashState } from "./hash_state";
import type { Filters, Finding, Meta } from "../types";

/** What is open: a check, optionally narrowed to the rows where `col` equals `val`. */
export interface DrawerTarget { id: string; col?: string | null; val?: string | null; label?: string | null; }

// One open check for the whole app, mirrored to the hash so a pasted link reopens it.
export const DrawerBus = (function () {
  function read(): DrawerTarget | null {
    try {
      const p = HashState.get();
      const id = p.get("open");
      return id ? { id, col: p.get("ocol"), val: p.get("oval"), label: p.get("olabel") } : null;
    } catch (e) { return null; }
  }
  let cur: DrawerTarget | null = read();
  const subs = new Set<() => void>();
  // Back, or a link to another page: the window follows the hash, so it never stays over the wrong page.
  window.addEventListener("hashchange", () => {
    const t = read();
    if ((t && t.id) === (cur && cur.id) && (t && t.val) === (cur && cur.val)) return;
    cur = t; subs.forEach((f) => f());
  });
  function emit() {
    try { HashState.set({ open: cur ? cur.id : null, ocol: cur && cur.col, oval: cur && cur.val, olabel: cur && cur.label }); } catch (e) { /* no hash here */ }
    subs.forEach((f) => f());
  }
  return {
    get: () => cur,
    open(t: DrawerTarget) {
      // Opened from a page: the browser's Back returns to it. From check to check the address is replaced.
      if (!cur) { try { window.history.pushState(null, "", window.location.href); } catch (e) { /* no history here */ } }
      cur = { ...t }; emit();
    },
    close() { if (!cur) return; cur = null; emit(); },
    subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
  };
})();

export function useDrawer(): DrawerTarget | null {
  return React.useSyncExternalStore(DrawerBus.subscribe, DrawerBus.get, DrawerBus.get);
}

/** A check's own detail block, drawn under its picture (one warehouse's idle options, say). */
export interface DrawerBlockProps { target: DrawerTarget; filters: Filters; meta?: Meta | null; finding: Finding | null }
