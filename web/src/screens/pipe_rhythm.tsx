// web/src/screens/pipe_rhythm.tsx -- tables whose writes stopped, came late or skipped their usual hours: each table's
// last 7 days against its usual week, and the week strip that shows it.
import React from "react";
import { fmtInt, fmtTimeShort } from "../format";
import { useFindingData } from "../components/hooks";
import { CxTable } from "../components/cx";
import { WEEKDAYS_ISO } from "../components/blocks";
import { ObjectLink } from "../components/kit";
import { Gone } from "./cost_kit";
import { srcOf } from "./totals";
import { Section, SubTab, n1, shortName } from "./topic_kit";
import { num } from "./today_data";
import type { ScreenPart, ScreenProps } from "./registry";
import type { Row } from "../types";

export const RHYTHM = "sf_use_table_write_rhythm";
const hh = (h: unknown) => `${String(num(h) ?? 0).padStart(2, "0")}:00`;

/** The rhythm in words: "daily at 06:00 UTC", "every hour". */
export function cadenceText(r: Row): string {
  const at = r.usual_hour_utc != null ? ` at ${hh(r.usual_hour_utc)} UTC` : "";
  switch (r.cadence) {
    case "continuous": return "every hour";
    case "several_a_day": return "several times a day";
    case "daily": return `daily${at}`;
    case "weekdays": return `weekdays${at}`;
    case "some_days": return `some days a week${at}`;
    default: return r.not_assessed_reason === "too_new" ? "too new to tell" : "no fixed rhythm";
  }
}
/** What went wrong this week, in one line. */
export function signalText(r: Row): string {
  if (r.status === "NOT_ASSESSED") return r.not_assessed_reason === "too_new" ? `not judged: changes in ${n1(num(r.weeks_seen) ?? 0, "week")} of the usual 4` : "not judged: no hour changes most weeks";
  const m = num(r.missed_hours) ?? 0, l = num(r.late_hours) ?? 0, s = num(r.silent_h), g = num(r.max_gap_h);
  switch (r.signal) {
    case "stopped": return `nothing for ${fmtInt(s ?? 0)} h; before, never more than ${fmtInt(g ?? 0)} h`;
    case "missed": return `${n1(m, "usual hour")} with no change${l ? `, ${fmtInt(l)} late` : ""}`;
    case "late": return `${n1(l, "usual hour")} late${m ? `, ${fmtInt(m)} missed` : ""}`;
    case "dropped": return `about ${fmtInt(num(r.rows_hour_recent) ?? 0)} rows a load this week, about ${fmtInt(num(r.rows_hour_usual) ?? 0)} usually`;
    default: return "on time";
  }
}

// The slot states, darkest first; a slot with no row had no change in any week.
const LOOK: Record<string, { bg: string; label: string }> = {
  missed: { bg: "var(--crit)", label: "Usual, missed" },
  late: { bg: "var(--warn-mark)", label: "Usual, came later that day" },
  usual: { bg: "var(--seq-4)", label: "Usual, on time" },
  extra: { bg: "var(--seq-2)", label: "Changed this week only" },
  occasional: { bg: "var(--seq-1)", label: "Changed in some weeks" },
  not_seen_yet: { bg: "var(--seq-0)", label: "Not in the view yet" },
};
/** The week as 7 x 24 hours (UTC): what is usual, and what the last 7 days did with it. */
export function WeekStrip({ slots }: { slots: Row[] }) {
  const at = new Map(slots.map((r) => [num(r.slot_no) ?? -1, r]));
  const seen = new Set(slots.map((r) => String(r.slot_state)));
  return (
    <div className="hour-heatmap" role="img" aria-label="Changes by weekday and hour, UTC">
      <div className="hh-row hh-header">
        <div className="hh-row-label" />
        {Array.from({ length: 24 }, (_, h) => <div key={h} className="hh-hour-label">{h % 3 === 0 ? h : ""}</div>)}
      </div>
      {WEEKDAYS_ISO.map((wd, d) => (
        <div className="hh-row" key={wd}>
          <div className="hh-row-label">{wd}</div>
          {Array.from({ length: 24 }, (_, h) => {
            const r = at.get(d * 24 + h), look = r ? LOOK[String(r.slot_state)] : undefined;
            const tip = `${wd} ${hh(h)} UTC: ${r ? `${look ? look.label.toLowerCase() : String(r.slot_state)}; changed in ${fmtInt(num(r.weeks_active) ?? 0)} usual weeks, ${fmtInt(num(r.rows_recent) ?? 0)} rows this week` : "no change in any week"}`;
            return <div key={h} className="hh-cell" title={tip} style={{ background: look ? look.bg : "transparent", boxShadow: look ? undefined : "inset 0 0 0 1px var(--border-subtle)" }} />;
          })}
        </div>
      ))}
      <div className="blk-legend">
        {Object.entries(LOOK).filter(([k]) => seen.has(k)).map(([k, v]) => <span key={k} className="blk-legend-item"><span className="blk-sw" style={{ background: v.bg }} />{v.label}</span>)}
      </div>
    </div>
  );
}

/** Pipelines > Broken now: every table's write pattern, the ones late or stopped against it first, and the week of the one picked. */
function Rhythm(p: ScreenProps) {
  const present = !!p.findingsById[RHYTHM];
  const st = useFindingData(present ? RHYTHM : null, p.filters.window, p.filters.accountIds, 5000, null, true, ["row_level:table"]), s = srcOf(RHYTHM, st, present);
  const tables = (s.rows || []).filter((r) => r.row_level === "table");
  const live = tables.filter((r) => !r.table_dropped), rank = (r: Row) => (r.status === "CRITICAL" ? 0 : r.status === "WARN" ? 1 : r.status === "OK" ? 2 : 3);
  const bad = live.filter((r) => rank(r) < 2), judged = live.filter((r) => r.status !== "NOT_ASSESSED"), young = live.filter((r) => r.not_assessed_reason === "too_new");
  const list = [...live].sort((a, b) => rank(a) - rank(b));
  const [pick, setPick] = React.useState<string | null>(null);
  const one = pick || (list[0] ? String(list[0].table_fqn) : null);
  const ws = useFindingData(present && one ? RHYTHM : null, p.filters.window, p.filters.accountIds, 500, null, true, one ? [`table_fqn:${one}`] : null);
  const slots = ((srcOf(RHYTHM, ws, present).rows || []) as Row[]).filter((r) => r.row_level === "slot" && r.table_fqn === one);
  if (s.loading) return <SubTab p={p} title="…"><span /></SubTab>;
  if (!s.rows) return <SubTab p={p} title="Late or stopped data is not shown"><Gone title="Not shown" why={s.why} /></SubTab>;
  return (
    <SubTab p={p} title={bad.length ? `${fmtInt(bad.length)} of ${n1(judged.length, "table")} with a rhythm are late, short or stopped` : judged.length ? `All ${n1(judged.length, "table")} with a rhythm changed on time` : live.length ? `${n1(live.length, "table")} written; none has a rhythm yet` : "No table was written in the last 5 weeks"}>
      <section className="k-sec">
        <p className="k-sm k-mut k-mb">Each table's last 7 days{tables[0] && tables[0].week_end_at ? `, up to ${fmtTimeShort(String(tables[0].week_end_at).replace("T", " "))} UTC (the newest hour Snowflake's history holds)` : ""}, against its usual week, the 4 weeks before. Only a table with a rhythm is judged{live.length ? `: ${fmtInt(judged.length)} of ${n1(live.length, "table")} have one, ${fmtInt(young.length)} are too new to tell (changes in under 3 of the 4 weeks), ${fmtInt(live.length - judged.length - young.length)} have no fixed hours` : ""}.</p>
        <CxTable ariaLabel="Tables and their write pattern" noun="tables" n={25} minWidth={900} empty="No table was written in the last 5 weeks."
          cols={[{ label: "Table", width: "minmax(200px, 2fr)" }, { label: "Usually" }, { label: "This week", width: "minmax(240px, 2fr)" }, { label: "Last change" }]}
          rows={list.map((r) => ({ key: String(r.table_fqn), status: r.status === "CRITICAL" ? "critical" : r.status === "WARN" ? "warn" : r.status === "NOT_ASSESSED" ? "not_assessed" : null, onOpen: () => setPick(String(r.table_fqn)),
            cells: [<ObjectLink key="t" kind="table" id={String(r.table_fqn)} name={shortName(r.table_fqn)} goTo={p.goTo} />, cadenceText(r), signalText(r), r.last_change_at ? `${fmtTimeShort(String(r.last_change_at).replace("T", " "))} UTC` : "–"] }))} />
      </section>
      {one && <Section title={`The week of ${shortName(one)}`} of="a cell is one hour of the week; open a row above to see its table">{ws.phase === "loading" ? <span className="k-mut">…</span> : <WeekStrip slots={slots} />}</Section>}
    </SubTab>
  );
}
export const RHYTHM_PART: ScreenPart = { key: "rhythm", label: "Late or stopped data", View: Rhythm, ids: [RHYTHM] };
