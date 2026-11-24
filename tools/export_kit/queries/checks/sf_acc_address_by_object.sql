-- query_id: sf_acc_address_by_object
-- title: From how many addresses each object was used (hashed)
-- domain: governance_access   tier: deep
-- entity: objects = object_fqn
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY,
--   SNOWFLAKE.ACCOUNT_USAGE.SESSIONS, SNOWFLAKE.ACCOUNT_USAGE.LOGIN_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Enterprise Edition (ACCESS_HISTORY)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export date
-- empty_if: edition_too_low, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one user on one object from one address. address_hash is a salted hash: it says the
--   same address or another one inside this export, and can never be turned back into an address.
-- healthy: n/a - inventory
-- investigate_if: n/a - inventory, read it beside the new sign-in addresses
-- actions: n/a - inventory, nothing to act on
-- next: none
-- caveats: the IP address itself is never exported. The salt is new each export, so hashes of two exports
--   cannot be compared. SQL API sessions and Snowflake-internal sessions have no address. ACCESS_HISTORY needs
--   Enterprise Edition and does not record failed queries.
WITH ah AS (
  SELECT query_id, query_start_time, user_name, base_objects_accessed, objects_modified
  FROM SNOWFLAKE.ACCOUNT_USAGE.ACCESS_HISTORY
  WHERE query_start_time >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND query_start_time < __AS_OF_DATE__
    AND user_name <> 'SYSTEM'
),
qh AS (
  SELECT query_id, MAX(session_id) AS session_id
  FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
  WHERE start_time >= DATEADD(day, -(:period_days + 1), __AS_OF_DATE__) AND query_id IN (SELECT query_id FROM ah)
  GROUP BY query_id
),
-- a new random salt each export: the hash cannot be turned back into an address, nor matched with another export
salt AS (SELECT RANDSTR(32, RANDOM()) AS v),
ss AS (
  SELECT s.session_id, MAX(IFF(l.client_ip IS NULL OR l.client_ip LIKE 'INTERNAL%' OR l.client_ip = '0.0.0.0', NULL, l.client_ip)) AS ip
  FROM SNOWFLAKE.ACCOUNT_USAGE.SESSIONS s
  LEFT JOIN SNOWFLAKE.ACCOUNT_USAGE.LOGIN_HISTORY l
    ON l.event_id = s.login_event_id AND l.event_timestamp >= DATEADD(day, -(:period_days + 7), __AS_OF_DATE__)
  WHERE s.created_on >= DATEADD(day, -(:period_days + 7), __AS_OF_DATE__) AND s.session_id IN (SELECT session_id FROM qh)
  GROUP BY s.session_id
),
hashed AS (
  SELECT ss.session_id, IFF(ss.ip IS NULL, NULL, LEFT(SHA2(salt.v || ss.ip, 256), 12)) AS address_hash
  FROM ss CROSS JOIN salt
),
ev AS (
  SELECT a.query_id, a.query_start_time, a.user_name, UPPER(f.value:"objectName"::STRING) AS object_fqn
  FROM ah a, LATERAL FLATTEN(input => a.base_objects_accessed) f
  UNION ALL
  SELECT a.query_id, a.query_start_time, a.user_name, UPPER(f.value:"objectName"::STRING)
  FROM ah a, LATERAL FLATTEN(input => a.objects_modified) f
),
j AS (
  SELECT e.object_fqn, e.user_name, COALESCE(h.address_hash, '(not recorded)') AS address_hash, COUNT(DISTINCT e.query_id) AS queries,
         MIN(e.query_start_time) AS first_at, MAX(e.query_start_time) AS last_at
  FROM ev e
  LEFT JOIN qh ON qh.query_id = e.query_id
  LEFT JOIN hashed h ON h.session_id = qh.session_id
  WHERE e.object_fqn IS NOT NULL
  GROUP BY 1, 2, 3
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, object_fqn, user_name, address_hash, queries,
       first_at::TIMESTAMP_NTZ AS first_at, last_at::TIMESTAMP_NTZ AS last_at,
       COUNT(DISTINCT address_hash) OVER (PARTITION BY object_fqn, user_name) AS addresses_of_user, 'OK' AS status
FROM j
ORDER BY queries DESC, object_fqn, user_name
