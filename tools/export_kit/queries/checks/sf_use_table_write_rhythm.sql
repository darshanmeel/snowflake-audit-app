-- query_id: sf_use_table_write_rhythm
-- title: Tables whose writes stopped, came late or skipped their usual hours
-- domain: jobs_pipelines   tier: standard
-- entity: tables = table_fqn
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.TABLE_DML_HISTORY, SNOWFLAKE.ACCOUNT_USAGE.TABLES
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database (USAGE_VIEWER)
-- params: :baseline_weeks (default 4) weeks before the last 7 days that set each table's usual week;
--   :grace_h (default 1) hours after a usual hour a change still counts as on time (a daylight-saving shift);
--   :min_weeks (default 3) of those weeks an hour of the week needs changes in to count as a usual hour;
--   :stop_factor (default 2) times the longest quiet spell of the usual weeks a table may now be quiet
--   before it reads as stopped; :min_silent_h (default 6) hours of quiet below which it never reads as
--   stopped; :late_window_h (default 12) hours after a usual hour a change still counts as late, not
--   missed; :drop_pct (default 30) percent of its typical rows a change under which the week reads as
--   dropped;
--   :min_rows (default 1000) usual rows a week a table needs before a drop can flag; :warn_hours (default
--   1) usual hours missed or late in the last 7 days at or above which the row reads WARN; :warn_pct
--   (default 10) percent of its usual hours a table must miss or get late when that is more (busy tables); :row_cap
--   (default 1000000) rows: the export keeps at most this many, the table rows first
-- empty_if: role_cannot_see, no_activity
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- not_assessed_reasons: no_regular_pattern: no hour of the week had changes in min_weeks of the usual
--   weeks, so there is no rhythm to judge; too_new: the table had changes in fewer than min_weeks of the
--   usual weeks
-- read_this: one row = one table changed lately (row_level 'table') or one table x hour of the week ('slot').
--   Tables are those changed in the last baseline_weeks weeks plus 7 days; slot rows are is_total_row, for
--   the heat strip. A
--   week has 168 slots, Monday 00 to Sunday 23 UTC (slot_no = (iso_dow - 1) * 24 + hour_utc). The usual
--   week is the baseline_weeks weeks before the last 7 days. The last 7 days are the 168 hours up to
--   week_end_at, the newest hour TABLE_DML_HISTORY holds (the export day's hours too); a usual hour is a slot with changes in at
--   least min_weeks of them. cadence names the rhythm from the usual hours: continuous (96 or more of the
--   168), several_a_day (4 or more usual hours on one day), daily (6 or 7 days), weekdays (Monday to
--   Friday), some_days, irregular (no usual hour). usual_hour_utc is the commonest usual hour.
--   missed_hours counts usual hours of the last 7 days with no change; late_hours those of them where the
--   table changed more than grace_h but within late_window_h after, past midnight too, or has not changed
--   yet while that window is still open (daily, weekdays and some_days only; for the others every empty
--   usual hour is missed). silent_h is the hours from the last change to the newest hour the view holds;
--   max_gap_h the longest quiet spell in the usual weeks. rows_week_usual is the usual rows changed a week
--   (added + removed + updated), rows_recent those of the last 7 days; rows_hour_usual and rows_hour_recent
--   are the typical (median) rows of an hour with changes, which dropped compares, so one large load does
--   not set the usual. signal names what is wrong:
--   stopped, missed, late or dropped. Slot rows hold weeks_active (of baseline_weeks), rows_usual (a week,
--   on average), rows_recent and slot_state: usual, missed, late, extra (changed now, not usual),
--   occasional (changed in some usual weeks), not_seen_yet (after the newest hour the view holds).
-- healthy: status = OK when each usual hour of the last 7 days had changes and the table is not quiet.
-- investigate_if: CRITICAL when signal = stopped: quiet for more than stop_factor times its longest usual
--   quiet spell; WARN when missed_hours + late_hours >= warn_at (the larger of warn_hours and warn_pct of
--   its usual hours), or the rows changed fell under drop_pct
--   of the usual week.
-- actions: 1) open the task, pipe or job that loads the table and check its last runs (free); 2) ask the
--   owner whether the source sent nothing or the load failed (free); 3) set an alert on the load, or a data
--   metric function on freshness (config)
-- next: sf_task_failures, sf_task_start_delay, sf_pipe_inactive
-- caveats: TABLE_DML_HISTORY lags up to 6 hours, holds user DML and Snowpipe loads and skips hybrid tables
--   and background DML; a CREATE OR REPLACE that rebuilds a table may not show. A table is keyed by its live
--   name, found through its id, so a renamed table keeps its rhythm, and one rebuilt under a new id keeps it
--   by name. Hours are UTC: a job set in local time moves one hour at a daylight-saving change, which can read
--   as late unless it stays within grace_h. The week ends at the view's newest hour, not at the export date
--   the other checks use, so a load that stops on the export day shows; the view's lag (up to 6 hours) still
--   applies. Dropped tables never flag.
WITH live AS (
  SELECT table_id, table_catalog AS database_name, table_schema AS schema_name, table_name,
         table_catalog || '.' || table_schema || '.' || table_name AS table_fqn
  FROM SNOWFLAKE.ACCOUNT_USAGE.TABLES WHERE deleted IS NULL
),
-- a renamed table goes under its live name; a dropped one keeps the name it had
h AS (
  SELECT COALESCE(l.table_fqn, d.database_name || '.' || d.schema_name || '.' || d.table_name) AS table_fqn,
         MAX(COALESCE(l.database_name, d.database_name)) AS database_name, MAX(COALESCE(l.schema_name, d.schema_name)) AS schema_name,
         MAX(COALESCE(l.table_name, d.table_name)) AS table_name, MAX(COALESCE(l.table_id, d.table_id)) AS table_id,
         DATE_TRUNC('hour', d.start_time) AS hour_at,
         SUM(COALESCE(d.rows_added, 0) + COALESCE(d.rows_removed, 0) + COALESCE(d.rows_updated, 0)) AS rows_changed
  FROM SNOWFLAKE.ACCOUNT_USAGE.TABLE_DML_HISTORY d
  LEFT JOIN live l ON l.table_id = d.table_id
  WHERE d.start_time >= DATEADD(week, -(:baseline_weeks + 1), __AS_OF_DATE__) AND d.start_time < DATEADD(day, 1, __AS_OF_DATE__)
    AND d.table_name IS NOT NULL
  GROUP BY 1, 6
),
-- the newest hour the view holds, so its lag never reads as quiet
edge AS (
  SELECT DATEADD(hour, -167, MAX(hour_at)) AS recent_start, DATEADD(hour, 1, MAX(hour_at)) AS data_end FROM h
),
hw AS (
  SELECT h.*, IFF(h.hour_at >= e.recent_start, 1, 0) AS recent,
         FLOOR((DATEDIFF(hour, h.hour_at, e.recent_start) - 1) / 168) AS week_no,
         (DAYOFWEEKISO(h.hour_at) - 1) * 24 + HOUR(h.hour_at) AS slot_no
  FROM h CROSS JOIN edge e
  WHERE h.hour_at >= DATEADD(week, -:baseline_weeks, e.recent_start)
),
sl AS (
  SELECT table_fqn, slot_no, COUNT(DISTINCT IFF(recent = 0, week_no, NULL)) AS weeks_active,
         SUM(IFF(recent = 0, rows_changed, 0)) / :baseline_weeks AS rows_usual,
         SUM(IFF(recent = 1, rows_changed, 0)) AS rows_recent, MAX(recent) AS seen_recent
  FROM hw
  GROUP BY 1, 2
),
-- every usual slot, with when it fell in the last 7 days
us AS (
  SELECT s.table_fqn, s.slot_no, s.seen_recent,
         DATEADD(hour, MOD(s.slot_no - ((DAYOFWEEKISO(e.recent_start) - 1) * 24 + HOUR(e.recent_start)) + 168, 168), e.recent_start) AS slot_at,
         e.data_end
  FROM sl s CROSS JOIN edge e
  WHERE s.weeks_active >= :min_weeks
),
-- the first change within late_window_h after a usual hour with none: late, not missed, past midnight too
nx AS (
  SELECT u.table_fqn, u.slot_no, MIN(a.hour_at) AS next_change_at
  FROM us u
  JOIN hw a ON a.table_fqn = u.table_fqn AND a.recent = 1 AND a.hour_at > u.slot_at
   AND a.hour_at <= DATEADD(hour, :late_window_h, u.slot_at)
  WHERE u.seen_recent = 0
  GROUP BY 1, 2
),
cad AS (
  SELECT table_fqn, COUNT(*) AS usual_hours, COUNT(DISTINCT FLOOR(slot_no / 24)) AS usual_days,
         MAX(FLOOR(slot_no / 24)) AS last_usual_day, MODE(MOD(slot_no, 24)) AS usual_hour_utc
  FROM sl WHERE weeks_active >= :min_weeks GROUP BY 1
),
perday AS (
  SELECT table_fqn, MAX(n) AS most_in_a_day
  FROM (SELECT table_fqn, FLOOR(slot_no / 24) AS d, COUNT(*) AS n FROM sl WHERE weeks_active >= :min_weeks GROUP BY 1, 2) d
  GROUP BY 1
),
c AS (
  SELECT c.table_fqn, c.usual_hours, c.usual_hour_utc,
         CASE WHEN c.usual_hours >= 96 THEN 'continuous'
              WHEN p.most_in_a_day >= 4 THEN 'several_a_day'
              WHEN c.usual_days >= 6 THEN 'daily'
              WHEN c.usual_days = 5 AND c.last_usual_day <= 4 THEN 'weekdays'
              ELSE 'some_days' END AS cadence
  FROM cad c JOIN perday p ON p.table_fqn = c.table_fqn
),
-- a usual hour of the last 7 days: seen (or within grace_h), late (within late_window_h, or not in yet while it is open),
-- missed, or not in the view yet
ev AS (
  SELECT u.table_fqn, u.slot_no,
         CASE WHEN u.seen_recent = 1 THEN 'usual'
              WHEN c.cadence NOT IN ('daily', 'weekdays', 'some_days') THEN IFF(DATEADD(hour, 1, u.slot_at) > u.data_end, 'not_seen_yet', 'missed')
              WHEN n.next_change_at <= DATEADD(hour, :grace_h, u.slot_at) THEN 'usual'
              WHEN n.next_change_at IS NOT NULL THEN 'late'
              WHEN DATEADD(hour, :grace_h + 1, u.slot_at) > u.data_end THEN 'not_seen_yet'
              WHEN DATEADD(hour, :late_window_h, u.slot_at) > u.data_end THEN 'late'
              ELSE 'missed' END AS slot_state
  FROM us u
  JOIN c ON c.table_fqn = u.table_fqn
  LEFT JOIN nx n ON n.table_fqn = u.table_fqn AND n.slot_no = u.slot_no
),
gaps AS (
  SELECT table_fqn, DATEDIFF(hour, LAG(hour_at) OVER (PARTITION BY table_fqn ORDER BY hour_at), hour_at) - 1 AS gap_h
  FROM hw WHERE recent = 0
),
t AS (
  SELECT table_fqn, MAX(database_name) AS database_name, MAX(schema_name) AS schema_name,
         MAX(table_name) AS table_name, MAX(table_id) AS table_id, MAX(hour_at) AS last_change_at,
         COUNT(DISTINCT IFF(recent = 0, week_no, NULL)) AS weeks_seen,
         SUM(IFF(recent = 0, rows_changed, 0)) / :baseline_weeks AS rows_week_usual,
         SUM(IFF(recent = 1, rows_changed, 0)) AS rows_recent,
         COUNT_IF(recent = 0) / :baseline_weeks AS hours_week_usual, COUNT_IF(recent = 1) AS hours_recent,
         MEDIAN(IFF(recent = 0, rows_changed, NULL)) AS rows_hour_usual, MEDIAN(IFF(recent = 1, rows_changed, NULL)) AS rows_hour_recent
  FROM hw GROUP BY 1
),
r AS (
  SELECT t.*, c.cadence, c.usual_hours, c.usual_hour_utc, g.max_gap_h, lv.table_fqn IS NULL AS table_dropped,
         DATEDIFF(hour, t.last_change_at, e.data_end) - 1 AS silent_h,
         DATEDIFF(hour, e.recent_start, e.data_end) AS hours_seen_recent, e.data_end AS week_end_at,
         COALESCE(x.missed_hours, 0) AS missed_hours, COALESCE(x.late_hours, 0) AS late_hours,
         -- one missed hour flags a daily load; a busy table needs a share of its usual hours
         GREATEST(:warn_hours, CEIL(COALESCE(c.usual_hours, 0) * :warn_pct / 100)) AS warn_at
  FROM t
  CROSS JOIN edge e
  LEFT JOIN c ON c.table_fqn = t.table_fqn
  LEFT JOIN (SELECT table_fqn, MAX(gap_h) AS max_gap_h FROM gaps GROUP BY 1) g ON g.table_fqn = t.table_fqn
  LEFT JOIN (SELECT table_fqn, COUNT_IF(slot_state = 'missed') AS missed_hours, COUNT_IF(slot_state = 'late') AS late_hours
             FROM ev GROUP BY 1) x ON x.table_fqn = t.table_fqn
  LEFT JOIN (SELECT DISTINCT table_fqn FROM live) lv ON lv.table_fqn = t.table_fqn
),
f AS (
  SELECT r.*,
         CASE
           WHEN r.table_dropped OR r.cadence IS NULL OR r.weeks_seen < :min_weeks THEN NULL
           WHEN r.silent_h >= :min_silent_h AND r.silent_h > :stop_factor * COALESCE(r.max_gap_h, 0) THEN 'stopped'
           WHEN r.missed_hours >= r.warn_at AND r.missed_hours >= r.late_hours THEN 'missed'
           WHEN r.missed_hours + r.late_hours >= r.warn_at THEN 'late'
           WHEN r.rows_week_usual >= :min_rows AND r.hours_recent >= 3
                AND r.rows_hour_recent * 100 < :drop_pct * r.rows_hour_usual THEN 'dropped'
         END AS signal
  FROM r
)
SELECT * FROM (
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, 'table' AS row_level, FALSE AS is_total_row, f.week_end_at, f.table_fqn, f.database_name,
       f.schema_name, f.table_name, f.table_id, f.table_dropped, f.cadence, f.usual_hours, f.usual_hour_utc,
       f.weeks_seen, f.last_change_at, f.silent_h, f.max_gap_h, f.missed_hours, f.late_hours,
       f.warn_at, f.hours_week_usual, f.hours_recent, f.rows_week_usual, f.rows_recent, f.rows_hour_usual, f.rows_hour_recent, f.signal,
       CAST(NULL AS NUMBER) AS slot_no, CAST(NULL AS NUMBER) AS iso_dow, CAST(NULL AS NUMBER) AS hour_utc,
       CAST(NULL AS NUMBER) AS weeks_active, CAST(NULL AS NUMBER) AS rows_usual, CAST(NULL AS VARCHAR) AS slot_state,
       CASE WHEN f.table_dropped THEN NULL
            WHEN f.weeks_seen < :min_weeks THEN 'too_new'
            WHEN f.cadence IS NULL THEN 'no_regular_pattern' END AS not_assessed_reason,
       CASE
         WHEN f.table_dropped THEN 'OK'
         WHEN f.weeks_seen < :min_weeks OR f.cadence IS NULL THEN 'NOT_ASSESSED'
         WHEN f.signal = 'stopped' THEN 'CRITICAL'
         WHEN f.signal IS NOT NULL THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM f
UNION ALL
-- the heat strip: every slot with changes of every live table, rhythm or not, with its state now
SELECT 0, __ACCOUNT_ID__, 'slot', TRUE, f.week_end_at, s.table_fqn, f.database_name, f.schema_name, f.table_name, f.table_id,
       f.table_dropped, f.cadence, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, s.rows_recent,
       NULL, NULL, NULL, s.slot_no, FLOOR(s.slot_no / 24) + 1, MOD(s.slot_no, 24), s.weeks_active, s.rows_usual,
       COALESCE(ev.slot_state, IFF(s.seen_recent = 1, 'extra', 'occasional')), NULL, 'OK'
FROM sl s
JOIN f ON f.table_fqn = s.table_fqn AND NOT f.table_dropped
LEFT JOIN ev ON ev.table_fqn = s.table_fqn AND ev.slot_no = s.slot_no
) x
ORDER BY is_total_row, CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 WHEN 'NOT_ASSESSED' THEN 3 ELSE 2 END,
         silent_h DESC NULLS LAST, table_fqn, slot_no
