-- shim: WAREHOUSE_EVENTS_HISTORY
-- reads: none (no INFORMATION_SCHEMA source)
-- needs: nothing
-- note: no rows: without ACCOUNT_USAGE the resume events are unknown, so the 60 s resume minimum is not taken out of idle
-- WAREHOUSE_EVENTS_HISTORY has no INFORMATION_SCHEMA counterpart: the view's columns with no rows.
SELECT CAST(NULL AS TIMESTAMP_LTZ(9)) AS timestamp,
       CAST(NULL AS VARCHAR) AS warehouse_id,
       CAST(NULL AS VARCHAR) AS warehouse_name,
       CAST(NULL AS NUMBER(38,0)) AS cluster_number,
       CAST(NULL AS VARCHAR) AS event_name,
       CAST(NULL AS VARCHAR) AS event_reason,
       CAST(NULL AS VARCHAR) AS event_state,
       CAST(NULL AS VARCHAR) AS user_name,
       CAST(NULL AS VARCHAR) AS role_name,
       CAST(NULL AS VARCHAR) AS query_id,
       CAST(NULL AS VARCHAR) AS size,
       CAST(NULL AS VARCHAR) AS cluster_count,
       CAST(NULL AS VARCHAR) AS warehouse_type,
       CAST(NULL AS VARCHAR) AS resource_constraint
WHERE FALSE
