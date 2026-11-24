// The entry: styles once, in the order index.html used to link them, then the app.
import * as ReactDOM from "react-dom/client";
import "./styles/fonts/fonts.css";
import "./styles/styles.css";
import "./styles/names.css";
import "./styles/css/c_shell.css";
import "./styles/css/p_overview_waste.css";
import "./styles/css/p_cost_mlai.css";
import "./styles/css/p_compute_jobs.css";
import "./styles/css/p_queries_gov_storage.css";
import "./styles/css/p_findings_coverage.css";
import "./styles/css/p_guide.css";
import "./styles/css/p_findings_detail.css";
import "./styles/css/p_money.css";
import "./styles/css/p_actions.css";
import "./styles/css/c_exec.css";
import "./styles/css/c_blocks.css";
import "./styles/css/c_redesign.css";
import "./styles/css/c_pattern.css";
import "./styles/css/c_landing.css";
import "./styles/css/cx_a.css";
import "./styles/css/cx_b.css";
import "./styles/css/cx_c.css";
import "./styles/css/cx_d.css";
import "./styles/css/cx_e.css";
import "./styles/css/p_profile.css";
import "./styles/css/kit.css";
import "./styles/css/frame.css";
import "./styles/css/parts.css";
import { App } from "./App";

// Every bare "…" placeholder (a card, tile or list still loading) gets the .ld class, which CSS turns into a
// pulsing "Loading…" label, so a slow page never looks empty. One observer instead of 200 call sites.
function markLoading(el: Element) {
  const on = el.childElementCount === 0 && (el.textContent || "").trim() === "…";
  if (on !== el.classList.contains("ld")) el.classList.toggle("ld", on);
}
let pending = new Set<Element>();
let raf = 0;
new MutationObserver((records) => {
  records.forEach((r) => {
    const t = r.target.nodeType === 1 ? (r.target as Element) : r.target.parentElement;
    if (t) pending.add(t);
    r.addedNodes.forEach((n) => {
      if (n.nodeType !== 1) return;
      pending.add(n as Element);
      (n as Element).querySelectorAll("*").forEach((c) => { if (c.childElementCount === 0) pending.add(c); });
    });
  });
  if (!raf) raf = requestAnimationFrame(() => { raf = 0; const p = pending; pending = new Set(); p.forEach(markLoading); });
}).observe(document.body, { childList: true, subtree: true, characterData: true });

// Inside Streamlit, "root" is Streamlit's own page, so the deploy gives the app its own element.
const mount = document.getElementById("audit-root") || document.getElementById("root");
ReactDOM.createRoot(mount as HTMLElement).render(<App />);
