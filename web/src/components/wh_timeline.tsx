// web/src/components/wh_timeline.tsx -- Warehouses > Load & scaling: when one warehouse ran, day by day.
// Each row is a UTC day, each bar a run from its resume to the suspend that ended it (sf_wh_run_intervals,
// deep). Only the picked warehouse's runs are fetched (match=warehouse_id:<id>).
import React from "react";
import { Api } from "../api";
import { fmtDayShort, fmtInt } from "../format";
import { Card } from "./primitives";
import { useCheck } from "./area_ai_storage";
import { RunInSnowflakeButton } from "./run_in_snowflake";
import type { ApPageProps } from "./area_pages";
import type { Row } from "../types";

const DAYS = 14;
const DAY_MS = 86400000;
const REASON: Record<string, string> = {
  WAREHOUSE_AUTORESUME: "auto-resume", WAREHOUSE_RESUME: "resumed by a person or task", WAREHOUSE_AUTOSUSPEND: "auto-suspend",
  WAREHOUSE_SUSPEND: "suspended by a person or task", RESOURCE_MONITOR_SUSPEND: "a resource monitor",
};
// Export times are UTC; one without a zone is read as UTC.
const ms = (v: unknown) => {
  if (!v) return NaN;
  const s = String(v).replace(" ", "T");
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
};

export function WhTimeline(p: ApPageProps) {
  const sr = useCheck(p, "sf_wh_starts_resumes");
  const whs = (sr.rows || []).filter((r) => r.warehouse_id != null && Number(r.resumes) > 0)
    .sort((a, b) => Number(b.resumes) - Number(a.resumes));
  const [pick, setPick] = React.useState<string | null>(null);
  const cur = pick || (whs[0] ? String(whs[0].warehouse_id) : null);
  const [st, setSt] = React.useState<{ key: string; rows: Row[] | null; why: string | null }>({ key: "", rows: null, why: null });
  const key = `${cur}|${p.filters.window}|${JSON.stringify(p.filters.accountIds)}`;
  React.useEffect(() => {
    if (!cur) return undefined;
    let gone = false;
    Api.finding("sf_wh_run_intervals", p.filters.window, p.filters.accountIds, 5000, 0, null, null, [`warehouse_id:${cur}`])
      .then((d: Row) => {
        if (gone) return;
        if (d.outcome === "ok_rows") setSt({ key, rows: d.rows || [], why: null });
        else setSt({ key, rows: null, why: d.outcome === "not_assessed" ? "Not in this export: a deep check (the default export runs it)." : "No runs in this window." });
      })
      .catch((e: Error) => { if (!gone) setSt({ key, rows: null, why: e.message }); });
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!sr.rows && !sr.loading) return null;
  const asOf = p.meta && p.meta.as_of_date ? Date.parse(`${String(p.meta.as_of_date).slice(0, 10)}T00:00:00Z`) : NaN;
  const rows = st.key === key ? st.rows : null;
  const end = Number.isFinite(asOf) ? asOf : Date.now();
  const days = Array.from({ length: DAYS }, (_, i) => end - (DAYS - i) * DAY_MS);
  const runs = (rows || []).map((r) => ({ a: Number.isFinite(ms(r.started_at)) ? ms(r.started_at) : end - p.filters.window * DAY_MS, b: Number.isFinite(ms(r.stopped_at)) ? ms(r.stopped_at) : end, r }));
  const shown = runs.filter((x) => x.b > days[0]);
  const mins = shown.map((x) => (x.b - x.a) / 60000);
  const count = (k: "started_by" | "stopped_by") => {
    const m = new Map<string, number>();
    shown.forEach((x) => { const v = String(x.r[k] || ""); if (v) m.set(v, (m.get(v) || 0) + 1); });
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([v, n]) => `${fmtInt(n)} ${REASON[v] || v.toLowerCase().replace(/_/g, " ")}`).join(", ");
  };
  const wh = whs.find((w) => String(w.warehouse_id) === cur);
  return (
    <Card title="When it ran">
      <div className="pf-sub">{`One row a day (UTC), last ${DAYS} complete days; each bar runs from a resume to the suspend that ended it`}</div>
      <div className="wt-head">
        <label className="wt-pick">Warehouse{" "}
          <select value={cur || ""} onChange={(e) => setPick(e.target.value)}>
            {whs.map((w) => <option key={String(w.warehouse_id)} value={String(w.warehouse_id)}>{`${w.warehouse_name || w.warehouse_id} (${w.warehouse_id}) · ${fmtInt(Number(w.resumes))} resumes`}</option>)}
          </select>
        </label>
        <RunInSnowflakeButton ids={["sf_wh_run_intervals"]} title="When it ran" pageDays={p.filters.window} only={cur ? { match: [`warehouse_id:${cur}`], label: String((wh && wh.warehouse_name) || cur) } : null} />
      </div>
      {!rows && !st.why && <div className="muted">…</div>}
      {st.why && st.key === key && <div className="muted">{`– ${st.why}`}</div>}
      {rows && (
        <>
          <div className="wt-note">{shown.length
            ? `${fmtInt(shown.length)} runs in ${DAYS} days · median ${Math.round(mins.sort((a, b) => a - b)[Math.floor(mins.length / 2)])} min, longest ${Math.round(Math.max(...mins))} min · started by ${count("started_by") || "–"} · stopped by ${count("stopped_by") || "still running"}`
            : `${wh ? wh.warehouse_name : "This warehouse"} did not run in the last ${DAYS} days of the window.`}</div>
          <div className="wt-grid" role="img" aria-label={`Runs of ${wh ? wh.warehouse_name : cur} per day: ${days.map((d) => `${fmtDayShort(new Date(d).toISOString().slice(0, 10))} ${Math.round(shown.reduce((s, x) => s + Math.max(0, Math.min(x.b, d + DAY_MS) - Math.max(x.a, d)), 0) / 60000)} min`).join("; ")}`}>
            {days.map((d) => {
              const segs = shown.filter((x) => x.a < d + DAY_MS && x.b > d);
              // Time running that day, overlaps merged, so it never reads more than 24 h.
              let on = 0, edge = d;
              segs.map((x) => [Math.max(x.a, d), Math.min(x.b, d + DAY_MS)]).sort((u, v) => u[0] - v[0])
                .forEach(([a, b]) => { if (b > edge) { on += b - Math.max(a, edge); edge = b; } });
              return (
                <div key={d} className="wt-row">
                  <span className="wt-day">{fmtDayShort(new Date(d).toISOString().slice(0, 10))}</span>
                  <span className="wt-track">
                    {segs.map((x, i) => {
                      const a = Math.max(x.a, d), b = Math.min(x.b, d + DAY_MS);
                      return <span key={i} className={`wt-run${x.r.still_running ? " live" : ""}`} style={{ left: `${(100 * (a - d)) / DAY_MS}%`, width: `${Math.max(0.25, (100 * (b - a)) / DAY_MS)}%` }}
                        title={`${new Date(a).toISOString().slice(11, 16)}–${new Date(b).toISOString().slice(11, 16)} UTC · ${REASON[String(x.r.started_by)] || "running at the start"} → ${REASON[String(x.r.stopped_by)] || "still running"}`} />;
                    })}
                  </span>
                  <span className="wt-total">{on ? `${(on / 3600000).toFixed(1)} h` : "–"}</span>
                </div>
              );
            })}
            <div className="wt-row wt-axis"><span /><span className="wt-hours"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></span><span /></div>
          </div>
        </>
      )}
    </Card>
  );
}
