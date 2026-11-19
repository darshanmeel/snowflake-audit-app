// The window label the shell last computed ("16–22 Sep 2026"), for tiles that say "No data for this in ...".
let auditRange: string | null = null;
export function setAuditRange(label: string | null | undefined): void { auditRange = label || null; }
export function getAuditRange(): string | null { return auditRange; }

// GET /api/meta `windows`: the one source of the days a window holds. A 90-day pick on a 30-day
// export holds 30 days, so per-day rates, "previous N days" and date spans use 30, not the label.
let windowCoverage: { days: number; covered_days: number | null }[] = [];
export function setWindowCoverage(windows: { days: number; covered_days: number | null }[] | null | undefined): void { windowCoverage = windows || []; }
export function coveredDays(windowDays: number): number {
  const w = windowCoverage.find((x) => x.days === windowDays);
  return w && w.covered_days ? Math.min(w.covered_days, windowDays) : windowDays;
}
