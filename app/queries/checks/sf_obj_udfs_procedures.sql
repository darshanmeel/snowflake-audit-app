-- query_id: sf_obj_udfs_procedures
-- title: Functions and procedures: runtimes, external access, admin owners, unused
-- domain: governance_access   tier: standard
-- entity: functions and procedures = object_fqn, argument_signature
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.FUNCTIONS, SNOWFLAKE.ACCOUNT_USAGE.PROCEDURES,
--   SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :row_cap (default 200000) rows: the export keeps at most this many per window
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one live user-defined function or stored procedure (each overload separately).
--   language is SQL / PYTHON / JAVA / SCALA / JAVASCRIPT; external_access lists the external access
--   integrations or API integration it can use to reach the network. calls (procedures only) counts
--   CALL statements naming it in the window, overloads together; functions have no call log, so calls
--   is NULL for them. A procedure runs with its owner's rights by default, so an admin owner matters.
-- healthy: status = OK when the runtime is supported, no network access is paired with an admin owner
--   and the owner is a functional role.
-- investigate_if: WARN when the object can reach the network, is owned by ACCOUNTADMIN / SECURITYADMIN
--   / ORGADMIN, or runs Python 3.9; CRITICAL when it runs Python 3.8 (past end of support) or combines
--   network access with an admin owner.
-- actions: 1) move ownership to a functional role (GRANT OWNERSHIP ... COPY CURRENT GRANTS) (free); 2)
--   upgrade RUNTIME_VERSION and re-test packages (engineering); 3) review the network rules and secrets
--   behind each external access integration and drop unused procedures (config).
-- next: none
-- caveats: FUNCTIONS / PROCEDURES lag up to 2 hours. Calls are found by the name after CALL in the
--   statement text, so calls from inside other procedures are counted only when they also show as CALL
--   statements. Python runtime support dates follow Snowflake's runtime policy and may move.
WITH o AS (
  SELECT 'FUNCTION' AS object_type, TO_VARCHAR(function_id) AS object_id, function_catalog AS database_name,
         function_schema AS schema_name, function_name AS object_name, argument_signature,
         function_owner AS object_owner, UPPER(function_language) AS language, runtime_version,
         is_external = 'YES' AS is_external_function,
         NULLIF(ARRAY_TO_STRING(ARRAY_CONSTRUCT_COMPACT(
           NULLIF(NULLIF(TO_VARCHAR(external_access_integrations), ''), '[]'), api_integration), ', '), '') AS external_access,
         created, last_altered
  FROM SNOWFLAKE.ACCOUNT_USAGE.FUNCTIONS
  WHERE deleted IS NULL
  UNION ALL
  -- PROCEDURES has no id column, so the object id is built from its full signature.
  SELECT 'PROCEDURE', procedure_catalog || '.' || procedure_schema || '.' || procedure_name || argument_signature, procedure_catalog, procedure_schema, procedure_name,
         argument_signature, procedure_owner, UPPER(procedure_language), runtime_version,
         FALSE,
         NULLIF(NULLIF(TO_VARCHAR(external_access_integrations), ''), '[]'),
         created, last_altered
  FROM SNOWFLAKE.ACCOUNT_USAGE.PROCEDURES
  WHERE deleted IS NULL
),
-- The procedure name is the last dotted part after CALL, without quotes.
calls AS (
  SELECT UPPER(REPLACE(REGEXP_SUBSTR(
           REGEXP_SUBSTR(query_text, 'call\\s+([^\\s(]+)', 1, 1, 'ie', 1), '[^.]+$'), '"', '')) AS proc_name,
         COUNT(*) AS calls, MAX(start_time) AS last_call
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND start_time < __AS_OF_DATE__
    AND query_type = 'CALL'
  GROUP BY 1
),
j AS (
  SELECT o.*,
         o.object_owner IN ('ACCOUNTADMIN', 'SECURITYADMIN', 'ORGADMIN') AS admin_owner,
         (o.external_access IS NOT NULL OR o.is_external_function) AS network_access,
         o.language = 'PYTHON' AND o.runtime_version = '3.8' AS runtime_unsupported,
         o.language = 'PYTHON' AND o.runtime_version = '3.9' AS runtime_ending,
         IFF(o.object_type = 'PROCEDURE', COALESCE(c.calls, 0), NULL) AS calls, c.last_call,
         (o.object_type = 'PROCEDURE' AND c.proc_name IS NULL
          AND o.created < DATEADD(day, -:period_days, __AS_OF_DATE__)) AS not_called
  FROM o LEFT JOIN calls c ON o.object_type = 'PROCEDURE' AND c.proc_name = UPPER(o.object_name)
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id,
       object_type, object_id, database_name || '.' || schema_name || '.' || object_name AS object_fqn,
       database_name, schema_name, object_name, argument_signature, object_owner, language, runtime_version,
       is_external_function, external_access, network_access, admin_owner, created, last_altered,
       calls, last_call, not_called,
       ARRAY_TO_STRING(ARRAY_CONSTRUCT_COMPACT(
         IFF(runtime_unsupported, 'Python 3.8 runtime is out of support', NULL),
         IFF(runtime_ending, 'Python 3.9 runtime is nearing end of support', NULL),
         IFF(network_access, 'can reach the network via ' || COALESCE(external_access, 'an external function'), NULL),
         IFF(admin_owner, 'owned by ' || object_owner, NULL),
         IFF(not_called, 'no CALL in ' || :period_days || ' days', NULL)), '; ') AS reasons,
       CAST(NULL AS VARCHAR) AS not_assessed_reason,
       CASE
         WHEN runtime_unsupported OR (network_access AND admin_owner) THEN 'CRITICAL'
         WHEN runtime_ending OR network_access OR admin_owner THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM j
ORDER BY CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, object_fqn
