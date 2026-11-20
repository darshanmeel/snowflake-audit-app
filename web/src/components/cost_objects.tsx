// web/src/components/cost_objects.tsx -- Cost › By database & schema: which databases, schemas and tables
// the compute and storage go to (sf_storage_table_compute_cost). Attribution, not waste: a statement's
// credits are split over the tables it touched, so the levels add up; the "whole statement" figures show
// what the statements touching a table cost in full, and overlap.
import React from "react";
import { fmtInt, fmtMoney } from "../format";
import { numOrZero } from "./hooks";
import { CxGridBars } from "./cx_c";
import { Slot, fmtSize, isPriced, useCheck, useLede } from "./area_ai_storage";
import { openTableActivity } from "./area_activity";
import { fmtShare, pctOf } from "./blocks";
import type { ApPageProps } from "./area_pages";
import type { Row } from "../types";

const money = (v: number | null) => (v == null ? "–" : fmtMoney(v, v < 10 ? 2 : 0));

export function ApCostObjects(p: ApPageProps) {
  const c = useCheck(p, "sf_storage_table_compute_cost", true);
  // Which level is listed, and the filters that narrow it (database, schema, a piece of the name).
  const [view, setView] = React.useState<"database" | "schema" | "table">("database");
  const [db, setDb] = React.useState("");
  const [sc, setSc] = React.useState("");
  const [q, setQ] = React.useState("");
  const all = c.allRows || [];
  const disc = c.disc;
  const usd = (r: Row, col: string) => (r[col] == null ? null : numOrZero(r[col]) * (1 - disc));
  const dbs = all.filter((r) => r.row_level === "database").sort((a, b) => numOrZero(b.est_compute_usd_list) - numOrZero(a.est_compute_usd_list));
  const total = dbs.reduce((s, r) => s + numOrZero(usd(r, "est_compute_usd_list")), 0);
  const top = dbs[0];
  useLede(p, c.loading, dbs.length && total > 0
    ? `${fmtMoney(total, 0)} of warehouse compute touched tables in the window; ${top.database_name} took ${fmtShare(pctOf(numOrZero(usd(top, "est_compute_usd_list")), total))} of it.`
    : null);
  const level = view;
  const dbNames = dbs.map((r) => String(r.database_name)).filter((d) => d !== "(other tables)");
  const scNames = [...new Set(all.filter((r) => r.row_level === "schema" && (!db || r.database_name === db)).map((r) => String(r.schema_name)))].sort();
  const needle = q.trim().toLowerCase();
  const rows = all.filter((r) => r.row_level === level && (!db || r.database_name === db) && (level === "database" || !sc || r.schema_name === sc)
    && (!needle || String(level === "database" ? r.database_name : level === "schema" ? r.schema_name : r.table_name || "").toLowerCase().includes(needle)));
  const list = [...rows].sort((a, b) => numOrZero(b.est_compute_usd_list) - numOrZero(a.est_compute_usd_list) || numOrZero(b.est_storage_usd_month) - numOrZero(a.est_storage_usd_month));
  // Names carry their parents when the list is not narrowed to one database or schema.
  const nameOf = (r: Row) => (level === "database" ? String(r.database_name)
    : level === "schema" ? (db ? String(r.schema_name) : `${r.database_name}.${r.schema_name}`)
    : db && sc ? String(r.table_name || "(table)") : [r.database_name, r.schema_name, r.table_name].filter(Boolean).join("."));
  // A database or schema row goes one level down, filtered to it; a table opens its activity.
  const open = (r: Row) => () => {
    if (level === "database") { setDb(String(r.database_name)); setSc(""); setQ(""); setView("schema"); }
    else if (level === "schema") { setDb(String(r.database_name)); setSc(String(r.schema_name)); setQ(""); setView("table"); }
    else openTableActivity(p.goTo, [r.database_name, r.schema_name, r.table_name].join("."));
  };
  const crumbs = (
    <div className="act-db-pick">
      <div className="ws-actions" role="group" aria-label="List by">
        {(["database", "schema", "table"] as const).map((v) => (
          <button key={v} type="button" className={view === v ? "on" : ""} onClick={() => setView(v)}>{v === "database" ? "Databases" : v === "schema" ? "Schemas" : "Tables"}</button>
        ))}
      </div>
      <label className="cx-muted">{"Database "}
        <select value={db} onChange={(e) => { setDb(e.target.value); setSc(""); }} aria-label="Database">
          <option value="">{`All ${fmtInt(dbNames.length)}`}</option>
          {dbNames.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
      </label>
      {view !== "database" && (
        <label className="cx-muted">{"Schema "}
          <select value={sc} onChange={(e) => setSc(e.target.value)} aria-label="Schema">
            <option value="">{`All ${fmtInt(scNames.length)}`}</option>
            {scNames.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </label>
      )}
      <label className="cx-muted">{"Name "}
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="contains…" aria-label="Name contains" />
      </label>
    </div>
  );
  return (
    <div className="ais-page cx-c">
      <Slot c={c} title={level === "table" ? "Tables by compute" : level === "schema" ? "Schemas by compute" : "Databases by compute"}
        subtitle="Compute in the window: each statement's credits split over the tables it touched, read and write apart · storage a month kept apart · select a row to go down a level">
        {() => {
          const priced = isPriced(all);
          if (!list.length) return <>{crumbs}<div className="chart-note-oneline">Nothing here in this window.</div></>;
          const capped = level === "table" && all.some((r) => r.row_level === "table" && r.database_name === "(other tables)");
          return (
            <>
              {crumbs}
              <CxGridBars aria={`${level}s by compute`} n={15} nameWidth="minmax(200px, 1.4fr)" legend={false}
                cols={[{ label: "Compute" }, { label: "Read" }, { label: "Write" },
                  ...(level === "table" ? [{ label: "Whole statements" }] : [{ label: "Tables" }]), ...(priced ? [{ label: "Storage / mo" }] : [])]}
                foot={level === "table"
                  ? <span className="cx-sub">{`"Whole statements" is the full cost of the statements that read or wrote the table: a join counts in full on every table it touched, so it is never added up.${capped ? " Only the costliest tables are listed one by one." : ""}`}</span>
                  : <span className="cx-sub">Read and write add up to compute; storage is a month and is never added to it.</span>}
                rows={list.map((r) => ({
                  key: `${r.database_name}|${r.schema_name ?? ""}|${r.table_id ?? r.table_name ?? ""}`,
                  name: `${nameOf(r)}${r.table_dropped ? " - dropped" : ""}`,
                  value: numOrZero(usd(r, "est_compute_usd_list")), onOpen: open(r),
                  cells: [money(usd(r, "est_compute_usd_list")), money(usd(r, "est_read_usd_list")), money(usd(r, "est_write_usd_list")),
                    level === "table"
                      ? `${money(usd(r, "full_read_usd_list"))} read · ${money(usd(r, "full_write_usd_list"))} write`
                      : `${fmtInt(numOrZero(r.tables))}`,
                    ...(priced ? [`${money(usd(r, "est_storage_usd_month"))} · ${fmtSize(numOrZero(r.storage_gb))}`] : [])],
                }))} />
            </>
          );
        }}
      </Slot>
    </div>
  );
}

(ApCostObjects as any).ownsTiles = true;
(ApCostObjects as any).ownsLede = true;
