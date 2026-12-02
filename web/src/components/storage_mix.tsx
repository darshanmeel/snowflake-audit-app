// web/src/components/storage_mix.tsx -- what storage is made of: live, Time Travel, Fail-safe and bytes kept
// for clones, as one stacked bar with the size of each. Used by a table's profile and by Storage's Summary
// (the account and its biggest databases, from the per-schema snapshot in sf_storage_monthly_by_type).
import { fmtInt, fmtMoney } from "../format";
import { useCheck } from "./area_ai_storage";
import { CxTable } from "./cx";
import { ObjectLink } from "./kit";
import type { ApPageProps } from "./area_pages";
import type { Row } from "../types";

export interface Part { k: string; v: number; c: string }

export const gbText = (v: number) => (v >= 1024 ? `${(v / 1024).toFixed(1)} TB` : v >= 1 ? `${v.toFixed(1)} GB` : v > 0 ? `${Math.max(1, Math.round(v * 1024))} MB` : "0");

export const splitOf = (active: number, tt: number, fs: number, clone: number): Part[] => [
  { k: "Active", v: active, c: "s-act" }, { k: "Time Travel", v: tt, c: "s-tt" }, { k: "Fail-safe", v: fs, c: "s-fs" }, { k: "Kept for clones", v: clone, c: "s-cl" }];

/** What can be done about the bytes of each part. */
export const PART_NOTE: Record<string, string> = {
  "Active": "the data the tables hold now",
  "Time Travel": "old versions; fewer retention days free them, where nobody needs to go back that far",
  "Fail-safe": "7 fixed days, for permanent tables; a transient table has none",
  "Kept for clones": "deleted here, a clone still uses it: often waste, freed when the clone is dropped",
};
const cost = (v: number) => fmtMoney(v, 0);

/** One stacked bar and its key; a note when Time Travel and Fail-safe far outweigh the live data. All four parts
 * have one price per byte, so `usd`, the cost of the whole, is shared by size. */
export function StorageSplit({ parts, compact, usd, notes }: { parts: Part[]; compact?: boolean; usd?: number | null; notes?: boolean }) {
  const total = parts.reduce((a, p) => a + p.v, 0);
  if (!total) return null;
  const act = parts[0].v, kept = parts[1].v + parts[2].v;
  return (
    <div className="pf-split">
      <div className="pf-split-bar" role="img" aria-label={parts.map((p) => `${p.k} ${gbText(p.v)}`).join(", ")}>
        {parts.filter((p) => p.v > 0).map((p) => <span key={p.k} className={p.c} style={{ width: `${(100 * p.v) / total}%` }} />)}
      </div>
      {!compact && (
        <ul className="pf-split-key">
          {parts.filter((p) => p.v > 0).map((p) => <li key={p.k}><i className={p.c} />{p.k}<b>{`${gbText(p.v)}${usd ? ` · ${cost((usd * p.v) / total)}/mo` : ""}`}</b>{notes && <small>{PART_NOTE[p.k]}</small>}</li>)}
        </ul>
      )}
      {!compact && kept > 2 * act && kept >= 1 && <div className="pf-split-note">{`Time Travel and Fail-safe hold ${act > 0 ? `${Math.round(kept / act)}×` : "more than"} the live data`}</div>}
    </div>
  );
}

const GB = 1024 ** 3;
const DBS = 8;

export interface MixRow { name: string; db: string; a: number; t: number; f: number; c: number; usd: number | null }
const size = (x: MixRow) => x.a + x.t + x.f + x.c;
const add = (u: number | null, v: number | null) => (u == null && v == null ? null : (u || 0) + (v || 0));
const roll = (name: string, rows: MixRow[]): MixRow => rows.reduce((x, r) => ({ ...x, a: x.a + r.a, t: x.t + r.t, f: x.f + r.f, c: x.c + r.c, usd: add(x.usd, r.usd) }), { name, db: name, a: 0, t: 0, f: 0, c: 0, usd: null } as MixRow);
const large = (l: MixRow[]) => [...l].sort((a, b) => size(b) - size(a));

/** Every schema and database with its four parts and cost a month, the largest first. */
export function mixOf(rows: Row[], disc: number): { dbs: MixRow[]; schemas: MixRow[]; all: MixRow } {
  const schemas = rows.filter((r) => r.row_kind === "schema").map((r): MixRow => {
    const db = String(r.database_name || r.database_id || "–"), g = (k: string) => Number(r[k] || 0) / GB;
    return { name: `${db}.${r.schema_name || r.schema_id || "–"}`, db, a: g("active_bytes"), t: g("time_travel_bytes"), f: g("failsafe_bytes"), c: g("retained_for_clone_bytes"),
      usd: r.est_storage_usd_month == null ? null : Number(r.est_storage_usd_month) * (1 - disc) };
  });
  const by = new Map<string, MixRow[]>();
  schemas.forEach((r) => by.set(r.db, [...(by.get(r.db) || []), r]));
  return { dbs: large([...by].map(([k, l]) => roll(k, l))), schemas: large(schemas), all: roll("", schemas) };
}
const partsOfRow = (x: MixRow) => splitOf(x.a, x.t, x.f, x.c);
/** The cost of each part of one row, in the order of the bar. */
export const partCosts = (x: MixRow): (number | null)[] => partsOfRow(x).map((y) => (x.usd == null || !size(x) ? null : (x.usd * y.v) / size(x)));

/** All databases or all schemas: each part with its size and its cost a month. */
export function MixTable({ p, rows, noun }: { p: { goTo: ApPageProps["goTo"] }; rows: MixRow[]; noun: "databases" | "schemas" }) {
  const cell = (gb: number, usd: number | null) => (gb <= 0 ? "0" : <>{usd == null ? "–" : cost(usd)}<div className="k-xs k-mut">{gbText(gb)}</div></>);
  return (
    <CxTable ariaLabel={`Storage of ${noun}, by part`} noun={noun} n={10} minWidth={720}
      cols={[{ label: noun === "databases" ? "Database" : "Schema", width: "minmax(180px, 2fr)" }, ...splitOf(0, 0, 0, 0).map((x) => ({ label: x.k, num: true, help: PART_NOTE[x.k] })), { label: "In all, a month", num: true }]}
      rows={rows.filter((x) => size(x) > 0).map((x) => { const u = partCosts(x); return { key: x.name, cells: [<ObjectLink key="n" kind={noun === "databases" ? "database" : "schema"} id={x.name} name={x.name} goTo={p.goTo} />, ...partsOfRow(x).map((y, i) => cell(y.v, u[i])), cell(size(x), x.usd)] }; })} />
  );
}

/** Storage Summary: the account's split, then the biggest databases and schemas, each as its own bar, with what each part costs. */
export function StorageMix(p: ApPageProps) {
  const mo = useCheck(p, "sf_storage_monthly_by_type", true, ["row_kind:schema"]);
  if (!mo.rows && !mo.loading) return <></>;
  const { dbs, schemas, all } = mixOf(mo.rows || [], mo.disc), top = dbs.slice(0, DBS), topSch = schemas.slice(0, DBS);
  const list = (rows: MixRow[]) => {
    const max = rows.length ? size(rows[0]) : 0;
    return (
      <ul className="sm-dbs">
        {rows.map((x) => {
          const u = partCosts(x), parts = partsOfRow(x);
          return (
            <li key={x.name}>
              <span className="sm-db" title={x.name}>{x.name}</span>
              <span className="sm-bar" style={{ width: `${Math.max(4, (100 * size(x)) / (max || 1))}%` }}><StorageSplit parts={parts} compact /></span>
              <span className="sm-tot">{`${gbText(size(x))}${x.usd ? ` · ${cost(x.usd)}/mo` : ""}`}</span>
              <span className="sm-parts">{parts.map((y, i) => (y.v > 0 && <span key={y.k} title={`${y.k}: ${gbText(y.v)}${u[i] == null ? "" : `, ${cost(u[i]!)} a month`}; ${PART_NOTE[y.k]}`}><i className={y.c} />{`${y.k === "Kept for clones" ? "Clones" : y.k} ${gbText(y.v)}${u[i] == null ? "" : ` · ${cost(u[i]!)}`}`}</span>))}</span>
            </li>
          );
        })}
      </ul>
    );
  };
  return (
    <div className="card sm-card">
      <div className="card-title">What the storage is made of</div>
      <div className="pf-sub">{`Live tables at export${schemas.length ? ` · ${fmtInt(dbs.length)} databases, ${fmtInt(schemas.length)} schemas` : ""} · cost a month at today's size`}</div>
      {mo.loading && !mo.rows ? <div className="muted">…</div> : !schemas.length ? <div className="muted">{mo.why ? `– ${mo.why}` : "No per-schema storage in this export."}</div> : (
        <div className="sm-grid">
          <div>
            <div className="pf-eyebrow">{`Whole account${all.usd ? `, ${cost(all.usd)} a month` : ""}`}</div>
            <StorageSplit parts={partsOfRow(all)} usd={all.usd} notes />
          </div>
          <div className="sm-lists">
            <div>
              <div className="pf-eyebrow">{`The ${top.length} biggest databases`}</div>
              {list(top)}
            </div>
            <div>
              <div className="pf-eyebrow">{`The ${topSch.length} biggest schemas`}</div>
              {list(topSch)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
