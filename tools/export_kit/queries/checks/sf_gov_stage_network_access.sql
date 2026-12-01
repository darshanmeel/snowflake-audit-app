-- query_id: sf_gov_stage_network_access
-- title: Who reached internal stages over the network: failed tries and large downloads
-- domain: governance_access   tier: standard
-- entity: users = user_name
-- windowed: yes
-- reads: SNOWFLAKE.ACCOUNT_USAGE.INTERNAL_STAGE_NETWORK_ACCESS_HISTORY
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database; Business Critical Edition on AWS (Enterprise at least)
-- params: :period_days (default 30) days of history the check looks at, counted back from the export
--   date; :warn_failed (default 5) failed tries: at or above this a row reads WARN; :crit_gb_out (default 50)
--   gb: a user who took at least this much out of one stage reads CRITICAL
-- empty_if: edition_too_low, view_missing, role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account. Built from the live column list.
-- read_this: one row = one user x stage in the window. stage is the stage part of the path (database,
--   schema and stage), never the file names. events counts accesses and failed_events those that failed;
--   gb_in and gb_out are the bytes put and taken; client_ips is how many different addresses were used, and
--   no address is kept. last_error_code is the newest failure's code; auth_methods lists how they signed in.
-- healthy: status = OK when tries rarely fail and no large amount left the stage.
-- investigate_if: WARN when a user failed >= warn_failed times on a stage; CRITICAL when a user took
--   >= crit_gb_out GB out of one stage.
-- actions: 1) ask the user what the download or the failed tries were for (free); 2) restrict the network
--   policy or private link the stage is reached through, and the READ privilege on the stage (config);
--   3) for regulated data, unload through an external stage with its own controls (engineering)
-- next: sf_gov_file_downloads
-- caveats: the view needs Business Critical Edition and holds stage access on AWS only; elsewhere it is
--   empty, which is not "nothing found". Client addresses are counted, never stored. Lags up to 2 hours.
WITH e AS (
  SELECT COALESCE(NULLIF(TRIM(user_name), ''), '(no user)') AS user_name,
         -- the stage, not the file: the first three parts of the path
         UPPER(SPLIT_PART(LTRIM(stage_path, '@'), '/', 1)) AS stage,
         event_timestamp, is_success, error_code, bytes_in, bytes_out, client_ip, authentication_method
  FROM SNOWFLAKE.ACCOUNT_USAGE.INTERNAL_STAGE_NETWORK_ACCESS_HISTORY
  WHERE event_timestamp >= DATEADD(day, -:period_days, __AS_OF_DATE__) AND event_timestamp < __AS_OF_DATE__
),
g AS (
  SELECT user_name, stage, COUNT(*) AS events, COUNT_IF(NOT is_success) AS failed_events,
         SUM(COALESCE(bytes_in, 0)) / POWER(1024, 3) AS gb_in, SUM(COALESCE(bytes_out, 0)) / POWER(1024, 3) AS gb_out,
         COUNT(DISTINCT client_ip) AS client_ips, MAX(event_timestamp) AS last_event_at,
         MAX_BY(IFF(NOT is_success, error_code, NULL), IFF(NOT is_success, event_timestamp, NULL)) AS last_error_code,
         LISTAGG(DISTINCT authentication_method, ', ') AS auth_methods
  FROM e
  GROUP BY 1, 2
)
SELECT :period_days AS window_days, __ACCOUNT_ID__ AS account_id, user_name, stage, events, failed_events,
       gb_in, gb_out, client_ips, last_event_at, last_error_code, auth_methods,
       CASE WHEN gb_out >= :crit_gb_out THEN ROUND(gb_out, 1) || ' GB taken out'
            WHEN failed_events >= :warn_failed THEN failed_events || ' failed tries' END AS reasons,
       CAST(NULL AS VARCHAR) AS not_assessed_reason,
       CASE
         WHEN gb_out >= :crit_gb_out THEN 'CRITICAL'
         WHEN failed_events >= :warn_failed THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM g
ORDER BY IFF(status = 'OK', 1, 0), gb_out DESC, failed_events DESC
