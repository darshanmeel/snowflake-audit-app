// Copy-to-clipboard pieces: one useCopy hook behind the fix "Copy" button, the fix block and the page "Copy link".
import React from "react";

// Copies text (or what getText returns at click time) and reports "copied" for a moment.
export function useCopy(getText: () => string): [boolean, (e?: React.MouseEvent) => void] {
  const [copied, setCopied] = React.useState(false);
  const copy = (e?: React.MouseEvent) => {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    try {
      const clip = window.navigator && window.navigator.clipboard;
      if (clip && clip.writeText) {
        clip.writeText(getText()).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }).catch(() => {});
      }
    } catch (err) { /* clipboard unavailable here: the button does nothing */ }
  };
  return [copied, copy];
}

export function FixCopyButton({ text, className = "copy-link-btn", label = "Copy" }: { text: string; className?: string; label?: string }) {
  const [copied, copy] = useCopy(() => text);
  return <button type="button" className={className} title="Copy this fix to the clipboard" onClick={copy}>{copied ? "Copied" : label}</button>;
}

// "The fix" with its Copy button: the same block in every drawer that shows a fix.
export function FixSection({ text, title = "The fix" }: { text: string; title?: string }) {
  return (
    <div className="dr-section">
      <div className="fx-head">
        <div className="dr-eyebrow">{title}</div>
        <FixCopyButton text={text} />
      </div>
      <pre className="dr-fix">{text}</pre>
    </div>
  );
}

// {col} as is, {col|upper} upper-cased, {col|ident} a quoted identifier (inner quotes doubled), so a
// lower-case or odd name still names the right object and a ";" in it can't end the statement;
// {col|ident:_SUFFIX} the same with a suffix inside the quotes (a new name).
const PLACEHOLDER = /\{([a-z0-9_]+)(?:\|(upper|ident)(?::([A-Z0-9_]+))?)?\}/g;

/** The check's fix_sql filled in for each flagged row (a row missing a value gets no statement). */
export function fillFixSql(template: string, rows: Record<string, any>[]): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    if (r.status && r.status !== "CRITICAL" && r.status !== "WARN") continue;
    let missing = false;
    const s = template.replace(PLACEHOLDER, (_m, col: string, filter?: string, suffix?: string) => {
      const v = r[col];
      if (v == null || v === "") { missing = true; return ""; }
      if (filter === "ident") return `"${(String(v) + (suffix || "")).replace(/"/g, '""')}"`;
      return filter === "upper" ? String(v).toUpperCase() : String(v);
    });
    if (!missing) out.add(s.trim());
  }
  return [...out];
}

// "Fix SQL": statements to review and run by hand; the app only shows them.
export function FixSqlSection({ template, rows }: { template: string; rows: Record<string, any>[] }) {
  // Every statement is commented out: nothing runs until someone reads it and removes the "--".
  const stmts = fillFixSql(template, rows).map((s) => `-- ${s}`);
  if (!stmts.length) return null;
  const shown = stmts.slice(0, 12);
  const more = stmts.length > shown.length ? `\n-- +${stmts.length - shown.length} more in the copy` : "";
  return (
    <div className="dr-section">
      <div className="fx-head">
        <div className="dr-eyebrow">{`Fix SQL · ${stmts.length} statement${stmts.length === 1 ? "" : "s"}`}</div>
        <FixCopyButton text={["-- Review each line, then remove the leading -- to run it.", ...stmts].join("\n")} label={stmts.length > 1 ? `Copy all ${stmts.length}` : "Copy"} />
      </div>
      <div className="fx-note">Commented out: review, then remove the leading -- to run. Use the object owner's role, not the audit role; the app never runs it.</div>
      {stmts.some((s) => /^-- DROP\s/i.test(s)) && (
        <div className="fx-note fx-warn">DROP removes the object. UNDROP brings it back only within its Time Travel retention; after that it is gone.</div>
      )}
      <pre className="dr-fix">{shown.join("\n") + more}</pre>
    </div>
  );
}

// Copies the address as it is now: the hash already holds the tab, filters and whatever is open.
export function PageCopyLink({ className = "topbar-btn print-page-btn" }: { className?: string }) {
  const [copied, copy] = useCopy(() => window.location.href);
  return (
    <button type="button" className={className} onClick={copy} title="Copy a link to this exact view: page, filters and what is open">
      {copied ? "Link copied" : "Copy link"}
    </button>
  );
}
