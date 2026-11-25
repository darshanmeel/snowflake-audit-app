// web/src/screens/waste_cards.tsx -- Cost > Waste & saving: one card per type (check) of waste, saving and storage, with its
// amount and the two objects it names for the most. The kinds stay apart and are never added.
import { fmtInt, fmtMoney } from "../format";
import { nameOfCell } from "../components/check_picture";
import { DrawerBus } from "../components/drawer";
import { useMultiFindingData } from "../components/hooks";
import { Kind, ObjectLink } from "../components/kit";
import type { KindKey } from "../components/kit";
import { kindColour } from "../components/pics";
import { useNames } from "../components/names";
import type { WasteEntry } from "../components/waste_total";
import { nounFor } from "../components/finding_page";
import type { ScreenProps } from "./registry";
import type { Row } from "../types";
import "./waste.css";

/** The most flagged rows read per check; with more than this no object is ranked. */
const MOST_ROWS = 500;
const TOP = 2;
export interface Offender { key: string; name: string; kind: string | null; id: string; usd: number; col: string; val: string }

/** The name and the page of the object a row is about. */
function nameOf(r: Row, col: string): { name: string; kind: string | null; id: string } {
  const v = String(r[col] ?? ""), base = col.replace(/_id$/, "");
  if (/^warehouse/.test(col)) { const n = String(r.warehouse_name || nameOfCell(col, "id", v)).replace(/ \(\d+\)$/, ""); return { name: n, kind: "warehouse", id: n }; }
  if (/^table_/.test(col)) { const f = String(r.table_fqn || [r.database_name, r.schema_name, r.table_name].filter(Boolean).join(".") || v); return { name: f.split(".").pop() || f, kind: f.includes(".") ? "table" : null, id: f }; }
  if (/^dynamic_table|^dt_/.test(col)) return { name: v.split(".").pop() || v, kind: v.includes(".") ? "table" : null, id: v };
  if (/^task_/.test(col)) return { name: v.split(".").pop() || v, kind: "task", id: v };
  if (/^database/.test(col)) return { name: v, kind: "database", id: v };
  return { name: String(r[`${base}_full_name`] || r[`${base}_fqn`] || r[`${base}_name`] || nameOfCell(col, "id", v)), kind: null, id: v };
}
/** The objects with the most on their flagged rows; null when the list is not whole. */
export function offendersOf(rows: Row[], cols: string[], money: string, whole: boolean): Offender[] | null {
  if (!whole || !cols.length) return null;
  const by = new Map<string, Offender>(), col = cols[cols.length - 1];
  rows.filter((r) => (r.status === "CRITICAL" || r.status === "WARN") && !r.is_total_row && !r.is_alt_basis && r[col] != null && !/^\(.*\)$/.test(String(r[col]))).forEach((r) => {
    const usd = Number(r[`${money}_disc`] ?? r[money] ?? 0), key = cols.map((c) => r[c]).concat(r.account_id).join("|"), was = by.get(key);
    if (was) was.usd += usd; else by.set(key, { key, ...nameOf(r, col), usd, col, val: String(r[col]) });
  });
  return [...by.values()].filter((o) => o.usd > 0).sort((a, b) => b.usd - a.usd || a.name.localeCompare(b.name));
}

export interface Group { label: string; kind: KindKey | null; total: number | null; why: string | null; per: string; entries: WasteEntry[];
  /** Where the group has a tab of its own. */ go?: () => void;
  /** Checks of the group that ran and flag nothing. */ clean?: WasteEntry[];
  /** The kinds in it are not added, so it has no total. */ mixed?: boolean }
const cash = (v: number) => fmtMoney(v, v > 0 && v < 10 ? 2 : 0);

export function WasteCards({ p, groups, top = TOP }: { p: ScreenProps; groups: Group[]; top?: number }) {
  useNames();
  const st = useMultiFindingData(groups.flatMap((g) => g.entries.map((e) => e.id)), p.filters.window, p.filters.accountIds, MOST_ROWS, ["CRITICAL", "WARN"]);
  const card = (g: Group, e: WasteEntry, at: number) => {
    const a = e.affected, f = st.byId && st.byId[e.id], d = f && f.data, cols: string[] = (a && a.columns) || [];
    const list = d && d.outcome === "ok_rows" ? offendersOf(d.rows, cols, e.col!, (d.rows_total || 0) <= d.rows.length) : null;
    const of = a && a.total && !a.listed_only ? Number(a.total) : 0, noun = String((a && a.noun) || "rows");
    return (
      <article className="k-wcard" key={e.id} style={{ borderTopColor: kindColour(at) }}>
        <button type="button" className="k-wt" onClick={() => DrawerBus.open({ id: e.id } as any)}>{e.title}</button>
        <div className="k-wv"><b>{cash(e.usd!)}</b>{g.mixed && <Kind kind={e.unit === "waste" ? "cut" : "save"} />}<small>{`${g.per ? "a month, " : ""}${fmtInt(e.flaggedCount)}${of ? ` of ${fmtInt(of)}` : ""} ${nounFor(of || e.flaggedCount, noun)}`}</small></div>
        <ul>
          {list ? list.slice(0, top).map((o, k) => (
            <li key={o.key}>
              <span className="k-wn">{o.kind ? <ObjectLink kind={o.kind} name={o.name} id={o.id} goTo={p.goTo} /> : <button type="button" className="k-ob" onClick={() => DrawerBus.open({ id: e.id, col: o.col, val: o.val, label: o.name } as any)}>{o.name}</button>}</span>
              <b>{cash(o.usd)}</b><i style={{ width: `${Math.max(2, Math.min(100, (100 * o.usd) / e.usd!))}%`, background: kindColour(at + k * 3) }} />
            </li>
          )) : <li className="k-mut k-xs">{st.phase === "ready" ? "its objects are on the check's page" : "…"}</li>}
          {list && list.length > top && <li className="k-mut k-xs">{`${fmtInt(list.length - top)} more`}</li>}
        </ul>
      </article>
    );
  };
  return <>{groups.map((g) => (
    <section className="k-sec" key={g.label}>
      <div className="k-take"><div><h2>{g.mixed ? `${g.label} ` : `${g.label}: ${g.total != null ? `${cash(g.total)}${g.per}` : "–"} `}{g.kind && <Kind kind={g.kind} />}</h2>{!g.entries.length && <p className="k-of">{g.total != null || g.mixed ? "nothing flagged" : g.why}</p>}</div>{g.go && <div className="k-go"><button type="button" className="k-textlink" onClick={g.go}>Open</button></div>}</div>
      {g.entries.length > 0 && <div className="k-wcards">{g.entries.map((e, i) => card(g, e, i))}</div>}
      {g.clean && g.clean.length > 0 && <p className="k-sm k-mut k-none">Nothing flagged: {g.clean.map((e, i) => <span key={e.id}>{i ? ", " : ""}<button type="button" className="k-textlink" onClick={() => DrawerBus.open({ id: e.id } as any)}>{e.title}</button></span>)}</p>}
    </section>
  ))}</>;
}
