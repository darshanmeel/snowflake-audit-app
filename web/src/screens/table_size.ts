// web/src/screens/table_size.ts -- the four parts of a table's size: live data, Time Travel, Fail-safe and what clones keep.
// A row's own columns come first; a check without them is filled from sf_use_table_activity by the table's full name.
import React from "react";
import { Api } from "../api";
import { useFindingData } from "../components/hooks";
import { num } from "./today_data";
import type { Finding, Filters, Row } from "../types";

const GIB = 1024 ** 3, SRC = "sf_use_table_activity";
export const SIZE_PARTS: { key: string; label: string; help: string; gb: string[]; bytes: string[] }[] = [
  { key: "size_active", label: "Active", help: "The data the table holds now.", gb: ["active_gb"], bytes: ["active_bytes"] },
  { key: "size_tt", label: "Time Travel", help: "Old versions kept for the retention days.", gb: ["time_travel_gb"], bytes: ["time_travel_bytes"] },
  { key: "size_fs", label: "Fail-safe", help: "Kept 7 more days by Snowflake for a permanent table. It cannot be shortened.", gb: ["failsafe_gb"], bytes: ["failsafe_bytes"] },
  { key: "size_clone", label: "Kept for clones", help: "Deleted here, but a clone still uses it.", gb: ["clone_gb", "retained_for_clone_gb"], bytes: ["retained_for_clone_bytes"] },
];
export const SIZE_COLS = ["storage_gb", "total_gb", "billed_gb", "billed_bytes", "total_bytes", "active_gb", "active_bytes", "time_travel_gb", "time_travel_bytes", "failsafe_gb", "failsafe_bytes", "retained_for_clone_bytes", "retained_for_clone_gb"];
type Part = (typeof SIZE_PARTS)[number];
/** GB of one part, from the row itself; null when the row does not say. */
export function partGb(r: Row | undefined, part: Part): number | null {
  if (!r) return null;
  for (const k of part.gb) { const v = num(r[k]); if (v != null) return v; }
  for (const k of part.bytes) { const v = num(r[k]); if (v != null) return v / GIB; }
  return null;
}
export const sizeKey = (v: unknown) => String(v ?? "").replace(/"/g, "").toUpperCase();

/** The size rows of these tables, by full name. Only the first names are asked for; `asked` says which. */
export const MOST = 500, STEP = 100;
export function useTableSizes(names: string[], filters: Filters, byId: Record<string, Finding> | null | undefined): { map: Map<string, Row>; asked: Set<string> } {
  const want = byId && !byId[SRC] ? [] : [...new Set(names.filter(Boolean))].slice(0, MOST), key = want.join("|");
  const [got, setGot] = React.useState<{ key: string; map: Map<string, Row> }>({ key: "", map: new Map() });
  React.useEffect(() => {
    if (!want.length) return undefined;
    let gone = false;
    const parts = Array.from({ length: Math.ceil(want.length / STEP) }, (_, i) => want.slice(i * STEP, (i + 1) * STEP));
    Promise.all(parts.map((x) => Api.finding(SRC, filters.window, filters.accountIds, 5000, 0, undefined, null, x.map((n) => `table_fqn:${n}`)).catch(() => null)))
      .then((all) => { if (!gone) setGot({ key, map: new Map(all.flatMap((d: any) => (d && d.rows) || []).map((r: Row) => [sizeKey(r.table_fqn), r])) }); });
    return () => { gone = true; };
  }, [key, filters.window, JSON.stringify(filters.accountIds)]); // eslint-disable-line react-hooks/exhaustive-deps
  return { map: got.map, asked: new Set(want.map(sizeKey)) };
}

/** Where a schema's or a database's size is listed. */
export const GROUP_SIZE_COLS = ["storage_gb", "total_gb", "total_bytes", "total_tb", "end_bytes", "end_tb", "schema_bytes"];
const BY_SCHEMA = "sf_storage_monthly_by_type";
export const groupKey = (r: Row): string => sizeKey(r.schema_fqn || (r.schema_name ? `${r.database_name}.${r.schema_name}` : r.database_name || ""));
/** The four parts of every schema and database today, from the live tables of each schema; empty when not wanted. */
export function useGroupSizes(want: boolean, filters: Filters, byId: Record<string, Finding> | null | undefined): Map<string, Row> {
  const st = useFindingData(want && (!byId || byId[BY_SCHEMA]) ? BY_SCHEMA : null, filters.window, filters.accountIds, 5000, null, true, ["row_kind:schema"]);
  const rows: Row[] | null = want && st.phase === "ready" && st.data && st.data.rows ? st.data.rows : null;
  return React.useMemo(() => sumGroups(rows || []), [rows]);
}
export function sumGroups(rows: Row[]): Map<string, Row> {
  const m = new Map<string, Row>(), keys = SIZE_PARTS.map((x) => x.bytes[0]);
  rows.forEach((r) => [sizeKey(`${r.database_name}.${r.schema_name}`), sizeKey(r.database_name)].forEach((k) => {
    const x = m.get(k) || {};
    keys.forEach((c) => { const v = num(r[c]); if (v != null) x[c] = (num(x[c]) ?? 0) + v; });
    m.set(k, x);
  }));
  return m;
}
