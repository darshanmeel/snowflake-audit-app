// web/src/screens/cost_days.tsx -- spend per day with the marked days. A day is marked for a billing line (service)
// that is far above its own typical day; the label then says what is inside only where a column proves it: a query
// tag, a task, a dbt model (named by the tag) or a table. Otherwise it says "one query pattern, 1 day only" or nothing.
import { fmtDayShort, fmtMoney } from "../format";
import { dateTicks } from "../components/pics";
import { serviceWords } from "../tabs/tab_cost";
import type { Row } from "../types";
import type { DayPoint } from "./totals";

/** A service is marked on a day when it is this much and this many times above its own typical day. */
export const MARK_MIN_USD = 200;
export const MARK_RATIO = 1.5;
export interface Mark { day: string; service: string; value: number; typical: number }

export const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b), n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0;
};

/** Marks for every full day, largest first. A day of the window with no row for the service counts as 0 in its typical day. */
export function marksOf(service: Map<string, Map<string, number>> | null, dayList: string[], partialDay: string | null): Mark[] {
  if (!service) return [];
  const full = dayList.filter((d) => d !== partialDay);
  const out: Mark[] = [];
  service.forEach((byDay, svc) => {
    const typical = median(full.map((d) => byDay.get(d) || 0));
    full.forEach((day) => {
      const value = byDay.get(day) || 0;
      if (value - typical >= MARK_MIN_USD && value >= MARK_RATIO * typical) out.push({ day, service: svc, value, typical });
    });
  });
  return out.sort((a, b) => b.value - a.value || a.day.localeCompare(b.day) || a.service.localeCompare(b.service));
}

/** What a warehouse mark holds, from the columns that say so. `how` says where the name comes from. */
export interface Inside { warehouse: { name: string; value: number; typical: number } | null; pattern: { runs: number; usd: number; type: string; user: string | null; name: string | null; how: string } | null }
const day10 = (v: unknown) => String(v || "").slice(0, 10);
export function insideOf(m: Mark, whDay: Map<string, Map<string, number>> | null, shapes: Row[] | null): Inside {
  let warehouse: Inside["warehouse"] = null;
  if (m.service === "WAREHOUSE_METERING" && whDay) {
    let best = -Infinity;
    whDay.forEach((byDay, name) => {
      if (!byDay.has(m.day)) return;
      const typical = median([...byDay.values()]), v = byDay.get(m.day)!;
      if (v - typical > best) { best = v - typical; warehouse = { name, value: v, typical }; }
    });
  }
  let pattern: Inside["pattern"] = null;
  if (warehouse && shapes) {
    const one = shapes.filter((r) => day10(r.first_seen) === m.day && day10(r.last_seen) === m.day && r.warehouse_name === warehouse!.name && Number(r.est_usd_list) > 0)
      .sort((a, b) => Number(b.est_usd_list) - Number(a.est_usd_list))[0];
    if (one) {
      const tag = one.main_query_tag ? String(one.main_query_tag) : null, task = one.task_full_name ? String(one.task_full_name).split(".").pop()! : null;
      pattern = {
        runs: Number(one.runs) || 0, usd: Number(one.est_usd_list_disc ?? one.est_usd_list), type: String(one.query_type || "query"), user: one.user_name ? String(one.user_name) : null,
        name: tag || task, how: tag ? "named by its query tag" : task ? "named by its task" : "no query tag or task: name not known",
      };
    }
  }
  return { warehouse, pattern };
}

const W = 1312, H = 232, X0 = 56, XR = 120, BASE = 196;
/** Bars of spend per day; the marked service of a marked day is drawn on top in the accent, and the three largest are labelled. */
export function DayMarks({ days, marks, partialDay }: { days: DayPoint[]; marks: Mark[]; partialDay: string | null }) {
  if (!days.length) return null;
  const full = days.filter((d) => d.day !== partialDay).map((d) => d.value);
  const typical = median(full);
  const max = Math.max(1, ...days.map((d) => d.value));
  const sc = (BASE - 34) / max, st = (W - X0 - XR) / days.length, bw = Math.max(2, st - 4);
  const ticks = [0.5, 1].map((f) => Math.round((max * f) / 100) * 100).filter((t) => t > 0);
  const byDay = new Map<string, Mark[]>();
  marks.forEach((m) => byDay.set(m.day, [...(byDay.get(m.day) || []), m]));
  const label = marks.filter((m, i, a) => a.findIndex((x) => x.day === m.day) === i).slice(0, 3);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Spend per day, typical day ${fmtMoney(typical, 0)}${label.length ? `; marked ${label.map((m) => `${fmtDayShort(m.day)} ${serviceWords(m.service)} ${fmtMoney(m.value, 0)}`).join(", ")}` : ""}`}>
      {ticks.map((t) => <g key={t}><line x1={X0} x2={W - XR} y1={BASE - t * sc} y2={BASE - t * sc} className="k-s-line" /><text x={0} y={BASE - t * sc + 4} className="k-t2 k-t12">{fmtMoney(t, 0)}</text></g>)}
      {days.map((d, i) => {
        const x = X0 + i * st, ms = byDay.get(d.day) || [], part = ms.reduce((a, m) => a + m.value, 0);
        return (
          <g key={d.day}>
            <rect x={x} y={BASE - d.value * sc} width={bw} height={Math.max(d.value > 0 ? 1 : 0, d.value * sc)} className={d.day === partialDay ? "k-f-d3" : "k-f-d2"}><title>{`${fmtDayShort(d.day)}: ${fmtMoney(d.value, 0)}${d.day === partialDay ? ", partial" : ""}`}</title></rect>
            {part > 0 && <rect x={x} y={BASE - d.value * sc} width={bw} height={Math.min(d.value, part) * sc} className="k-f-acc"><title>{ms.map((m) => `${serviceWords(m.service)} ${fmtMoney(m.value, 0)}, typical ${fmtMoney(m.typical, 0)}`).join("; ")}</title></rect>}
          </g>
        );
      })}
      <line x1={X0} x2={W - XR} y1={BASE - typical * sc} y2={BASE - typical * sc} className="k-s-ink2 k-dash" />
      <text x={W} y={BASE - typical * sc - 4} className="k-t12 k-tw k-end">typical day</text><text x={W} y={BASE - typical * sc + 13} className="k-t12 k-tw k-end">{fmtMoney(typical, 0)}</text>
      <line x1={X0} x2={W - XR} y1={BASE + 0.5} y2={BASE + 0.5} className="k-s-ink" />
      {dateTicks(days.length).slice(0, -1).map((n) => <text key={n} x={X0 + n * st + bw / 2} y={BASE + 17} className="k-t2 k-t12 k-mid">{fmtDayShort(days[n].day)}</text>)}<text x={W - XR} y={BASE + 17} className="k-t2 k-t12 k-end">{fmtDayShort(days[days.length - 1].day)}{partialDay === days[days.length - 1].day ? " (partial)" : ""}</text>
      {label.map((m, k) => {
        const i = days.findIndex((d) => d.day === m.day), x = X0 + i * st + bw / 2, y = BASE - days[i].value * sc - 8 - (k % 2) * 0;
        const end = x > W - XR - 150;
        return <g key={m.day}><text x={x} y={y - 16} className={`k-t12 k-tw ${end ? "k-end" : ""}`}>{`${fmtDayShort(m.day)} ${fmtMoney(days[i].value, 0)}`}</text>
          <text x={x} y={y} className={`k-t12 k-t2 ${end ? "k-end" : ""}`}>{`${serviceWords(m.service)} ${fmtMoney(m.value, 0)}, typical ${fmtMoney(m.typical, 0)}`}</text></g>;
      })}
    </svg>
  );
}
