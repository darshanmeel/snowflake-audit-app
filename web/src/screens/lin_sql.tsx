// web/src/screens/lin_sql.tsx -- SQL to run yourself before dropping or changing objects: Snowflake's own GET_LINEAGE for
// one or several tables or columns, and the ACCESS_HISTORY read the export does. Text to copy only: the app never runs it.
import React from "react";

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
export interface SqlTarget { name: string; column?: string; kind?: string }

/** GET_LINEAGE up and down for each object or column, as one statement. */
export function lineageSql(targets: SqlTarget[]): string {
  const cols = targets.some((t) => t.column);
  const one = (t: SqlTarget, dir: string) => {
    // a stream or a stage is its own domain; every table-like object, views too, is TABLE
    const obj = t.column ? `${t.name}.${t.column}` : t.name, domain = t.column ? "COLUMN" : t.kind === "STREAM" || t.kind === "STAGE" ? t.kind : "TABLE";
    return `SELECT ${lit(obj)} AS asked_for, distance, source_object_domain, source_object_database, source_object_schema, source_object_name,${cols ? " source_column_name," : ""}
       target_object_domain, target_object_database, target_object_schema, target_object_name,${cols ? " target_column_name," : ""} source_status, target_status
FROM TABLE(SNOWFLAKE.CORE.GET_LINEAGE(${lit(obj)}, '${domain}', '${dir}', 5))`;
  };
  const body = targets.flatMap((t) => [one(t, "UPSTREAM"), one(t, "DOWNSTREAM")]).join("\nUNION ALL\n");
  const what = targets.length === 1 ? targets[0].name + (targets[0].column ? `.${targets[0].column}` : "") : `${targets.length} ${cols ? "columns" : "objects"}`;
  return `-- Snowflake's own lineage, 5 levels each way (the most GET_LINEAGE returns), for ${what}\n${body}\nORDER BY asked_for, distance;`;
}

/** Every write into or out of these objects (or columns) in the last year, column by column; no query text. */
export function accessSql(targets: SqlTarget[]): string {
  const names = [...new Set(targets.map((t) => t.name))].map(lit).join(", ");
  const cols = targets.filter((t) => t.column).map((t) => `(${lit(t.name)}, ${lit(t.column!)})`).join(", ");
  const colFilter = cols ? `\n  AND ((UPPER(obj.value:objectName::VARCHAR), UPPER(col.value:columnName::VARCHAR)) IN (${cols})\n    OR (UPPER(src.value:objectName::VARCHAR), UPPER(src.value:columnName::VARCHAR)) IN (${cols}))` : "";
  return `-- Every write into or out of ${targets.length === 1 ? "it" : "them"} in the last 365 days, column by column (no query text)
SELECT ah.query_start_time, ah.user_name, ah.query_id,
       UPPER(src.value:objectName::VARCHAR) AS source_object, UPPER(src.value:columnName::VARCHAR) AS source_column,
       UPPER(obj.value:objectName::VARCHAR) AS target_object, UPPER(col.value:columnName::VARCHAR) AS target_column
FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
     LATERAL FLATTEN(INPUT => ah.objects_modified) obj,
     LATERAL FLATTEN(INPUT => obj.value:columns) col,
     LATERAL FLATTEN(INPUT => col.value:baseSources) src
WHERE ah.query_start_time >= DATEADD(day, -365, CURRENT_TIMESTAMP())
  AND (UPPER(obj.value:objectName::VARCHAR) IN (${names}) OR UPPER(src.value:objectName::VARCHAR) IN (${names}))${colFilter}
ORDER BY ah.query_start_time DESC
LIMIT 1000;`;
}

function Snippet({ title, sql }: { title: string; sql: string }) {
  const [done, setDone] = React.useState(false);
  const copy = () => { navigator.clipboard?.writeText(sql).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => undefined); };
  return (
    <div className="k-sqlrun">
      <div className="k-sqlrun-head"><b>{title}</b><button type="button" className="k-btn k-sm2" onClick={copy}>{done ? "Copied" : "Copy"}</button></div>
      <pre>{sql}</pre>
    </div>
  );
}

/** Before dropping or changing: the warning and the two statements for these objects or columns, folded until opened. */
export function LineageSql({ name, column, kind, targets }: { name?: string; column?: string; kind?: string; targets?: SqlTarget[] }) {
  const list: SqlTarget[] = targets && targets.length ? targets : name ? [{ name, column, kind }] : [];
  if (!list.length) return null;
  const what = list.length === 1 ? (list[0].column ? list[0].column : "this object") : `these ${list.length} ${list.some((t) => t.column) ? "columns" : "objects"}`;
  return (
    <>
      <p className="k-sm k-ld-warn">{`Before you drop or change ${what}, check it with Snowflake's own GET_LINEAGE: it also sees lineage this export does not keep (older than its window, through tasks, stages and shares).`}</p>
      <details className="k-fold">
        <summary>SQL to run yourself <small>{`for ${what}: GET_LINEAGE, and the access history read`}</small></summary>
        <div>
          <p className="k-xs k-mut">The app never runs these. GET_LINEAGE (SNOWFLAKE.CORE.GET_LINEAGE in Snowflake's docs) reads Snowflake's own lineage, up to 5 levels, with your role's rights; the second is what the export reads.</p>
          <Snippet title="GET_LINEAGE" sql={lineageSql(list)} />
          <Snippet title="ACCESS_HISTORY" sql={accessSql(list)} />
        </div>
      </details>
    </>
  );
}
