// web/src/screens/lin_sql.tsx -- SQL to run yourself for one object's or one column's lineage: Snowflake's own
// GET_LINEAGE and the ACCESS_HISTORY read the export does. Text to copy only: the app never runs either.
import React from "react";

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

function lineageSql(name: string, column?: string, kind?: string): string {
  // GET_LINEAGE takes a stream or a stage as its own domain; every table-like object, views too, as TABLE.
  const obj = column ? `${name}.${column}` : name, domain = column ? "COLUMN" : kind === "STREAM" || kind === "STAGE" ? kind : "TABLE";
  const one = (dir: string) => `SELECT distance, source_object_domain, source_object_database, source_object_schema, source_object_name,${column ? " source_column_name," : ""}
       target_object_domain, target_object_database, target_object_schema, target_object_name,${column ? " target_column_name," : ""} source_status, target_status
FROM TABLE(SNOWFLAKE.CORE.GET_LINEAGE(${lit(obj)}, '${domain}', '${dir}', 5))`;
  return `-- Snowflake's lineage for ${obj}, 5 levels each way (the most GET_LINEAGE returns)\n${one("UPSTREAM")}\nUNION ALL\n${one("DOWNSTREAM")}\nORDER BY distance;`;
}

function accessSql(name: string, column?: string): string {
  const col = column ? `\n  AND (UPPER(col.value:columnName::VARCHAR) = ${lit(column)} OR UPPER(src.value:columnName::VARCHAR) = ${lit(column)})` : "";
  return `-- Every write into or out of ${column ? `${name}.${column}` : name} in the last 365 days, column by column (no query text)
SELECT ah.query_start_time, ah.user_name, ah.query_id,
       UPPER(src.value:objectName::VARCHAR) AS source_object, UPPER(src.value:columnName::VARCHAR) AS source_column,
       UPPER(obj.value:objectName::VARCHAR) AS target_object, UPPER(col.value:columnName::VARCHAR) AS target_column
FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY ah,
     LATERAL FLATTEN(INPUT => ah.objects_modified) obj,
     LATERAL FLATTEN(INPUT => obj.value:columns) col,
     LATERAL FLATTEN(INPUT => col.value:baseSources) src
WHERE ah.query_start_time >= DATEADD(day, -365, CURRENT_TIMESTAMP())
  AND (UPPER(obj.value:objectName::VARCHAR) = ${lit(name)} OR UPPER(src.value:objectName::VARCHAR) = ${lit(name)})${col}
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

/** The two statements for one object, or one column of it; folded until opened. */
export function LineageSql({ name, column, kind }: { name: string; column?: string; kind?: string }) {
  return (
    <details className="k-fold">
      <summary>SQL to run yourself <small>{column ? `for ${column}` : "for this object"}: Snowflake's GET_LINEAGE, and the access history read</small></summary>
      <div>
        <p className="k-xs k-mut">The app never runs these. GET_LINEAGE reads Snowflake's own lineage, up to 5 levels, with your role's rights (SNOWFLAKE.CORE.GET_LINEAGE in Snowflake's docs); the second is what the export reads, for one object.</p>
        <Snippet title="GET_LINEAGE" sql={lineageSql(name, column, kind)} />
        <Snippet title="ACCESS_HISTORY" sql={accessSql(name, column)} />
      </div>
    </details>
  );
}
