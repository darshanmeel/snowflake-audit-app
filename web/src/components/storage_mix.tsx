// web/src/components/storage_mix.tsx -- what storage is made of: live, Time Travel, Fail-safe and bytes kept
// for clones, as one stacked bar with the size of each. Used by a table's profile and by Storage's Summary
// (the account and its biggest databases, from the per-schema snapshot in sf_storage_monthly_by_type).
import { fmtInt, fmtMoney } from "../format";
import { useCheck } from "./area_ai_storage";
import type { ApPageProps } from "./area_pages";
import type { Row } from "../types";

export interface Part { k: string; v: number; c: string }

export const gbText = (v: number) => (v >= 1024 ? `${(v / 1024).toFixed(1)} TB` : v >= 1 ? `${v.toFixed(1)} GB` : v > 0 ? `${Math.max(1, Math.round(v * 1024))} MB` : "0");

export const splitOf = (active: number, tt: number, fs: number, clone: number): Part[] => [
  { k: "Active", v: active, c: "s-act" }, { k: "Time Travel", v: tt, c: "s-tt" }, { k: "Fail-safe", v: fs, c: "s-fs" }, { k: "Kept for clones", v: clone, c: "s-cl" }];

/** One stacked bar and its key; a note when Time Travel and Fail-safe far outweigh the live data. */
export function StorageSplit({ parts, compact }: { parts: Part[]; compact?: boolean }) {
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
          {parts.filter((p) => p.v > 0).map((p) => <li key={p.k}><i className={p.c} />{p.k}<b>{gbText(p.v)}</b></li>)}
        </ul>
      )}
      {!compact && kept > 2 * act && kept >= 1 && <div className="pf-split-note">{`Time Travel and Fail-safe hold ${act > 0 ? `${Math.round(kept / act)}×` : "more than"} the live data`}</div>}
    </div>
  );
}

const GB = 1024 ** 3;
const DBS = 8;

/** Storage Summary: the account's split, then the biggest databases, each as its own bar. */
export function StorageMix(p: ApPageProps) {
  const mo = useCheck(p, "sf_storage_monthly_by_type", true);
  if (!mo.rows && !mo.loading) return <></>;
  const schemas = (mo.rows || []).filter((r) => r.row_kind === "schema");
  const by = new Map<string, { name: string; a: number; t: number; f: number; c: number; usd: number }>();
  schemas.forEach((r: Row) => {
    const k = String(r.database_name || r.database_id || "–");
    const x = by.get(k) || { name: k, a: 0, t: 0, f: 0, c: 0, usd: 0 };
    x.a += Number(r.active_bytes || 0) / GB; x.t += Number(r.time_travel_bytes || 0) / GB;
    x.f += Number(r.failsafe_bytes || 0) / GB; x.c += Number(r.retained_for_clone_bytes || 0) / GB;
    x.usd += Number(r.est_storage_usd_month || 0) * (1 - mo.disc);
    by.set(k, x);
  });
  const sch = schemas.map((r: Row) => ({ name: `${r.database_name || r.database_id || "–"}.${r.schema_name || r.schema_id || "–"}`,
    a: Number(r.active_bytes || 0) / GB, t: Number(r.time_travel_bytes || 0) / GB, f: Number(r.failsafe_bytes || 0) / GB,
    c: Number(r.retained_for_clone_bytes || 0) / GB, usd: Number(r.est_storage_usd_month || 0) * (1 - mo.disc) }));
  const all = [...by.values()];
  const sum = (f: (x: typeof all[0]) => number) => all.reduce((s, x) => s + f(x), 0);
  const size = (x: { a: number; t: number; f: number; c: number }) => x.a + x.t + x.f + x.c;
  const top = all.sort((a, b) => size(b) - size(a)).slice(0, DBS);
  const topSch = sch.sort((a, b) => size(b) - size(a)).slice(0, DBS);
  const list = (rows: typeof top) => {
    const max = rows.length ? size(rows[0]) : 0;
    return (
      <ul className="sm-dbs">
        {rows.map((x) => (
          <li key={x.name}>
            <span className="sm-db" title={x.name}>{x.name}</span>
            <span className="sm-bar" style={{ width: `${Math.max(4, (100 * size(x)) / (max || 1))}%` }}><StorageSplit parts={splitOf(x.a, x.t, x.f, x.c)} compact /></span>
            <span className="sm-tot">{`${gbText(size(x))}${x.usd ? ` · ${fmtMoney(x.usd, 0)}/mo` : ""}`}</span>
          </li>
        ))}
      </ul>
    );
  };
  return (
    <div className="card sm-card">
      <div className="card-title">What the storage is made of</div>
      <div className="pf-sub">{`Live tables at export${schemas.length ? ` · ${fmtInt(by.size)} databases, ${fmtInt(schemas.length)} schemas` : ""} · by month on Growth & stages`}</div>
      {mo.loading && !mo.rows ? <div className="muted">…</div> : !schemas.length ? <div className="muted">{mo.why ? `– ${mo.why}` : "No per-schema storage in this export."}</div> : (
        <div className="sm-grid">
          <div>
            <div className="pf-eyebrow">Whole account</div>
            <StorageSplit parts={splitOf(sum((x) => x.a), sum((x) => x.t), sum((x) => x.f), sum((x) => x.c))} />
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
