// web/src/screens/fix-first.screen.tsx -- Today > Fix first. Every fix the checks find, in one list for the role: the dated and
// broken ones from Today, and the catalog's fixes (tabs/tab_actions.tsx). Main tab: the headline, three facts, one picture
// (the fixes by kind and effort) and five actions; one sub-tab per kind lists the rest. Kinds of money are never added.
import React from "react";
import { fmtDayShort, fmtInt, fmtMoney } from "../format";
import { ActionList, Gap, LoadingBars, Take } from "../components/kit";
import { CxBars, CxTable, cellWords } from "../components/cx";
import { roleAreasFor } from "../components/frame_nav";
import { useFixes } from "../components/fixes";
import { useActions } from "../tabs/tab_actions";
import { effortMinutes } from "../tabs/tab_actions";
import { BasisFoot, Band, Fact, PicTake, days, money } from "./cost_kit";
import { BUCKET_LABEL, BUCKET_NOUN, BUCKET_ORDER, byWorth, toKitActions } from "./fix_kit";
import type { Bucket, FixItem } from "./fix_kit";
import { brokenActions, dateAction, failoverAction, peopleAction } from "./today_actions";
import { useWaste } from "./totals";
import { SavingCards } from "./waste_groups";
import { useToday } from "./today_hooks";
import type { TodayT } from "./today_hooks";
import { fixFirstHeadline } from "./today_headline";
import type { Screen, ScreenProps } from "./registry";
import "./today.css";

const QUICK_MINS = 30;
/** The effort bands of the picture: a fix with no number of minutes (a meeting, a question) has its own column. */
const BANDS: [string, (m: number) => boolean][] = [["up to 15 min", (m) => m <= 15], ["30 min", (m) => m > 15 && m <= 30], ["1 h", (m) => m > 30 && m <= 60], ["1 to 2 h", (m) => m > 60 && m <= 120], ["longer", (m) => m > 120]];

/** Every fix for the role, each with its kind and its date when it has one. Nothing is capped here: the list and its counts are the whole. */
function useUniverse(p: ScreenProps): { items: FixItem[]; t: TodayT; loading: boolean } {
  const role = p.role || "data_engineer";
  const t = useToday(p);
  const cat = useActions(p.findingsById, roleAreasFor(role), p.filters);
  const items = React.useMemo(() => {
    const wrap = (a: ReturnType<typeof dateAction>, bucket: Bucket, dated: number | null, critical: boolean, checks: string[]): FixItem => ({ ...a, group: undefined, bucket, dated, critical, usd: null, mins: effortMinutes(a.effort), checks });
    const out: FixItem[] = [];
    t.items.forEach((x) => {
      const a = dateAction(x, t.ct, p.goTo);
      if (x.lost) out.push(wrap(a, "alive", null, true, [x.check]));
      else out.push(wrap(a, x.kind === "contract" ? "ask" : x.kind === "bypass" ? "risk" : "alive", x.passed ? 0 : x.days, x.passed || (x.days != null && x.days <= 2), [x.check]));
    });
    brokenActions(t, p.goTo).forEach((a) => out.push(wrap(a, "alive", null, false, [a.key === "silent" ? "sf_task_silent_failures" : String(a.key).startsWith("task|") ? "sf_task_failures" : "sf_load_copy_errors"])));
    const pa = peopleAction(t), fo = failoverAction(t);
    if (pa) out.push(wrap(pa, "risk", null, false, ["sf_sec_users_without_mfa"]));
    if (fo) out.push(wrap(fo, "risk", null, false, ["sf_repl_group_health"]));
    // A catalog fix is the same work as a fix listed above when it comes from the same check.
    const have = new Set(out.flatMap((x) => x.checks || []));
    toKitActions(cat.actions, t.dates.days).forEach((f) => { if (!(f.checks || []).some((c) => have.has(c)) && !out.some((x) => x.key === f.key)) out.push({ ...f, group: undefined }); });
    return out.sort(byWorth);
  }, [t, cat.actions, p.goTo]);
  return { items, t, loading: t.loading || !cat.ready };
}

/** The picture: a row per kind, a dot per fix, in the column of its effort. A dated fix is a diamond. */
function Matrix({ items }: { items: FixItem[] }) {
  const cols = [...BANDS.map((b) => b[0]), "meeting or question"];
  const colOf = (f: FixItem) => (f.mins == null ? BANDS.length : BANDS.findIndex((b) => b[1](f.mins!)));
  return (
    <div className="k-mx" role="img" aria-label="Fixes by kind and effort">
      <div className="k-mxh"><span /><span />{cols.map((c) => <span key={c}>{c}</span>)}</div>
      {BUCKET_ORDER.map((k) => {
        const rows = items.filter((f) => f.bucket === k);
        if (!rows.length) return null;
        return (
          <div key={k} className="k-mxr"><b>{BUCKET_LABEL[k]}</b><span className="k-num">{rows.length}</span>
            {cols.map((c, ci) => <span key={c} className="k-mxc">{rows.filter((f) => colOf(f) === ci).map((f) => <i key={f.key} className={f.dated != null ? "k-mxd" : undefined} title={typeof f.do === "string" ? f.do : String(f.key)} />)}</span>)}
          </div>
        );
      })}
    </div>
  );
}

function Main(p: ScreenProps) {
  const { items, t, loading } = useUniverse(p);
  const dated = items.filter((f) => f.dated != null);
  const quick = items.filter((f) => f.mins != null && f.mins <= QUICK_MINS).length;
  const passedN = dated.filter((f) => f.dated! <= 0).length, nextOne = dated.filter((f) => f.dated! > 0)[0];
  const h = loading ? null : fixFirstHeadline({ total: items.length, quick, quickMins: QUICK_MINS, nearest: dated[0] ? { days: Math.max(0, dated[0].dated!), passed: dated[0].dated! <= 0 } : null, lost: t.stream.filter((x) => x.lost).length, why: t.tasks.why || t.streams.why });
  const lostN = t.stream.filter((x) => x.lost).length, dWhy = t.tasks.why || t.streams.why;  // a source not read: its dates are unknown, not none
  return (
    <div className="k-mainp">
      <Band h={h} text={loading ? "…" : undefined} sub={`${t.dates.days} days to ${fmtDayShort(t.dates.partialDay || t.dates.dataThrough)}`}
        facts={loading ? undefined : <>
          <Fact k="A date is passed" scope="acct" v={passedN ? `${fmtInt(passedN)} passed` : dWhy ? money(null, dWhy) : "none"} n={passedN ? "a limit or a date is already over" : undefined} />
          <Fact k="The next date" scope="acct" v={nextOne ? `in ${days(nextOne.dated!)} days` : dWhy ? money(null, dWhy) : "none ahead"} />
          <Fact k="Data lost already" scope="acct" v={t.streams.rows ? `${fmtInt(lostN)} ${lostN === 1 ? "stream" : "streams"}` : money(null, t.streams.why || "not read")} />
        </>} />
      {loading ? <LoadingBars /> : !items.length ? null : (
        <section className="k-sec"><PicTake title={`${fmtInt(quick)} ${quick === 1 ? "fix needs" : "fixes need"} half an hour or less`} of="a dot is one fix, in the column of its effort; a diamond is a fix with a date" /><Matrix items={items} /></section>
      )}
      {!loading && <SavingCards p={p} />}
      <section className="k-sec">
        <ActionList actions={items} rule="fixes with a date first, nearest first; then critical, then the largest amount." worth="At stake" dataTo={t.dates.asOf} />
      </section>
      <BasisFoot basis={`${t.dates.basis}; days left count from the end of ${fmtDayShort(t.dates.dataThrough)}`} />
    </div>
  );
}

function Kind({ k, p }: { k: Bucket; p: ScreenProps }) {
  const { items, t, loading } = useUniverse(p);
  const w = useWaste(p.findingsById, p.filters.window), all = k === "waste" ? w.waste : k === "saving" ? w.saving : k === "storage" ? w.storage : null;
  const rows = items.filter((f) => f.bucket === k);
  if (loading) return <><Band text="…" /><LoadingBars /></>;
  const priced = rows.filter((f) => f.usd != null).length;
  return (
    <div>
      <Band text={rows.length ? `${fmtInt(rows.length)} ${BUCKET_NOUN[k]} ${rows.length === 1 ? "fix" : "fixes"}${priced ? `; ${fmtInt(priced)} with a price` : ""}` : `No ${BUCKET_NOUN[k]} fix`} />
      <Take title={`The fixes of this kind, ${rows.some((f) => f.dated != null) ? "dated ones first" : "the largest first"}`} of={all && all.value != null ? `Waste & saving counts ${fmtMoney(all.value, 0)}${k === "storage" ? " a month" : ""} of this kind over its own checks: not the sum of this list` : undefined} go={all && all.value != null ? <button type="button" className="k-textlink" onClick={() => p.goTo({ tab: "cost-waste", subtab: "all" })}>Waste & saving</button> : undefined} />
      {priced > 1 && <CxBars ariaLabel="The fixes by amount" layout="grid" n={8} items={rows.filter((r) => r.usd).sort((x, y) => y.usd! - x.usd!).map((r) => ({ key: r.key, label: cellWords(r.do), value: r.usd!, valueText: fmtMoney(r.usd!, 0) }))} />}
      <ActionList actions={rows} top={500} rule={rows.some((f) => f.dated != null) ? "dated first, nearest first; then critical, then the largest amount." : "critical first, then the largest amount."} worth="At stake" dataTo={t.dates.asOf} />
    </div>
  );
}

function Done() {
  const fixes = useFixes();
  if (fixes === null) return <><Band text="…" /><LoadingBars /></>;
  return (
    <div>
      <Band text={fixes.length ? `${fmtInt(fixes.length)} ${fixes.length === 1 ? "fix is" : "fixes are"} marked done` : "No fix is marked done yet"} />
      <Take title="Fixes marked done, the latest first" of="marked by hand; read again on the next export" />
      <CxTable ariaLabel="Fixes marked done" cols={[{ label: "Done on" }, { label: "Fix" }, { label: "Object" }, { label: "Worth", num: true }]}
        rows={[...fixes].sort((a, b) => String(b.done_on).localeCompare(String(a.done_on))).map((f) => ({ key: f.id, cells: [fmtDayShort(String(f.done_on).slice(0, 10)), String(f.title || f.check_id), f.object || <Gap>not recorded</Gap>, f.usd != null ? fmtMoney(Number(f.usd), 0) : "–"] }))} n={25} noun="fixes" empty="Nothing is marked done." />
    </div>
  );
}

const part = (key: string, k: Bucket) => ({ key, label: BUCKET_LABEL[k], View: (p: ScreenProps) => <Kind k={k} p={p} /> });
export const screen: Screen = {
  topic: "fix-first",
  parts: [{ key: "main", label: "Overview", View: Main }, part("alive", "alive"), part("risk", "risk"), part("time", "time"), part("saving", "saving"), part("waste", "waste"), part("ask", "ask"), part("storage", "storage"), { key: "done", label: "Done", View: () => <Done /> }],
  replaces: { actions: "main" },
};
