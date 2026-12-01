-- query_id: sf_storage_backup_coverage
-- title: Which databases have a backup, and whether their backups still run
-- domain: storage   tier: standard
-- entity: databases = database_name
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.DATABASES, SNOWFLAKE.ACCOUNT_USAGE.TABLE_STORAGE_METRICS,
--   SNOWFLAKE.ACCOUNT_USAGE.BACKUP_SETS, SNOWFLAKE.ACCOUNT_USAGE.BACKUPS,
--   SNOWFLAKE.ACCOUNT_USAGE.BACKUP_POLICIES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: :min_gb (default 100) gb: a database at least this large with no backup reads WARN;
--   :stale_days (default 7) days: a backup set whose newest backup is older than this reads CRITICAL
-- empty_if: no_activity, view_missing, role_cannot_see
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account. Built from the documented and live column lists.
-- read_this: one row = one live database. active_gb and total_gb are its tables' storage now. protection
--   is database (a backup set protects the whole database), part (only some schemas or tables have one)
--   or none. backup_sets counts the live sets on it or inside it, locked_sets those whose policy has a
--   retention lock (backups nobody can delete early, Business Critical edition), and last_backup_at and
--   days_since_backup the newest backup of any of them.
-- healthy: status = OK when the database has a backup that ran in the last stale_days, or is smaller
--   than min_gb with none.
-- investigate_if: WARN when a database of min_gb or more has no backup at all; CRITICAL when it has
--   backup sets but none made a backup in stale_days (a schedule that stopped).
-- actions: 1) ask the owner whether the database must survive a drop or a bad load beyond Time Travel (free);
--   2) CREATE BACKUP POLICY ... and CREATE BACKUP SET ... FOR DATABASE ... WITH BACKUP POLICY ... (config,
--   spend: backups bill as storage); 3) for regulated data, add a retention lock so a compromised admin
--   cannot delete the backups (config, Business Critical)
-- next: sf_storage_backup_snapshot
-- caveats: Time Travel and Fail-safe are not backups here: they end with the retention period, and
--   Fail-safe is restored only by Snowflake. A database protected by replication to another account is
--   not counted. Backups are in every edition; the retention lock needs Business Critical. ACCOUNT_USAGE
--   lags up to 3 hours, and the role sees only the databases it can see.
WITH db AS (
  SELECT database_id, database_name, database_owner
  FROM SNOWFLAKE.ACCOUNT_USAGE.DATABASES
  WHERE deleted IS NULL AND UPPER(database_name) <> 'SNOWFLAKE'
    AND COALESCE(UPPER(type), 'STANDARD') NOT IN ('IMPORTED DATABASE', 'APPLICATION')
),
sz AS (
  SELECT table_catalog_id AS database_id,
         SUM(COALESCE(active_bytes, 0)) / POWER(1024, 3) AS active_gb,
         SUM(COALESCE(active_bytes, 0) + COALESCE(time_travel_bytes, 0) + COALESCE(failsafe_bytes, 0)) / POWER(1024, 3) AS total_gb
  FROM SNOWFLAKE.ACCOUNT_USAGE.TABLE_STORAGE_METRICS
  WHERE NOT COALESCE(deleted, FALSE) AND table_dropped IS NULL AND catalog_dropped IS NULL
  GROUP BY 1
),
pol AS (
  SELECT id AS policy_id, UPPER(TO_VARCHAR(has_retention_lock)) IN ('TRUE', 'YES', 'Y') AS locked
  FROM SNOWFLAKE.ACCOUNT_USAGE.BACKUP_POLICIES
  WHERE deleted IS NULL
),
lastb AS (
  SELECT backup_set_id, MAX(created) AS last_backup_at
  FROM SNOWFLAKE.ACCOUNT_USAGE.BACKUPS
  WHERE deleted IS NULL
  GROUP BY 1
),
sets AS (
  SELECT s.object_catalog_id AS database_id,
         COUNT(*) AS backup_sets,
         COUNT_IF(UPPER(s.object_kind) LIKE '%DATABASE%') AS database_sets,
         COUNT_IF(p.locked) AS locked_sets,
         MAX(l.last_backup_at) AS last_backup_at
  FROM SNOWFLAKE.ACCOUNT_USAGE.BACKUP_SETS s
  LEFT JOIN pol p ON p.policy_id = s.backup_policy_id
  LEFT JOIN lastb l ON l.backup_set_id = s.id
  WHERE s.deleted IS NULL
  GROUP BY 1
),
j AS (
  SELECT db.database_name, db.database_id, db.database_owner,
         COALESCE(sz.active_gb, 0) AS active_gb, COALESCE(sz.total_gb, 0) AS total_gb,
         COALESCE(st.backup_sets, 0) AS backup_sets, COALESCE(st.locked_sets, 0) AS locked_sets,
         CASE WHEN st.database_sets > 0 THEN 'database' WHEN st.backup_sets > 0 THEN 'part' ELSE 'none' END AS protection,
         st.last_backup_at,
         DATEDIFF(day, st.last_backup_at, __AS_OF_DATE__) AS days_since_backup
  FROM db
  LEFT JOIN sz ON sz.database_id = db.database_id
  LEFT JOIN sets st ON st.database_id = db.database_id
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, database_name, database_id, database_owner,
       active_gb, total_gb, protection, backup_sets, locked_sets, last_backup_at, days_since_backup,
       CASE WHEN backup_sets > 0 AND (last_backup_at IS NULL OR days_since_backup > :stale_days)
              THEN 'backup sets but no backup in ' || :stale_days || ' days'
            WHEN protection = 'none' AND total_gb >= :min_gb THEN ROUND(total_gb, 0) || ' GB with no backup'
       END AS reasons,
       CASE
         WHEN backup_sets > 0 AND (last_backup_at IS NULL OR days_since_backup > :stale_days) THEN 'CRITICAL'
         WHEN protection = 'none' AND total_gb >= :min_gb THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM j
ORDER BY IFF(status = 'OK', 1, 0), total_gb DESC
