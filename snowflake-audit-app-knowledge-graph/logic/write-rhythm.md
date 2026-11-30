# Write rhythm: tables late, short or stopped

`sf_use_table_write_rhythm` learns each table's usual week of writes and flags the tables whose last 7 days broke it. It reads `TABLE_DML_HISTORY` (one row per table per hour, every edition, Snowpipe included) and `TABLES`. It keeps no query text and no row data, only counts per hour (`app/queries/checks/sf_use_table_write_rhythm.sql:1-60`).

```mermaid
flowchart LR
  D[TABLE_DML_HISTORY<br/>table x hour] --> H[h: rows changed per table per hour<br/>keyed by live name via table_id]
  H --> E[edge: week = 168 h up to<br/>the newest hour held]
  E --> S[sl: 168 weekday-hour slots<br/>weeks_active of 4]
  S --> C[c: cadence]
  S --> V[ev: each usual hour<br/>usual / late / missed / not yet]
  C --> F[f: signal]
  V --> F
  F --> O[table rows + slot rows<br/>is_total_row]
```

## Rules

| Rule | Plain words | Code |
|---|---|---|
| Keyed by live name | A table goes under its current name through `table_id`. A rename keeps its rhythm, and a rebuild under the same name keeps it too | `sql:61-79` |
| The week | The last 7 days are the 168 hours up to the newest hour the view holds, not the export date, so a stop on the export day shows. The view lags up to 6 h | `sql:80-89` |
| Usual hour | A weekday-hour slot with changes in at least `min_weeks` (3) of `baseline_weeks` (4). A table quiet every weekend has no usual weekend hours | `sql:90-105` |
| Cadence | continuous (96+ usual hours), several_a_day (4+ in a day), daily (6–7 days), weekdays (Mon–Fri), some_days, or none | `sql:114-134` |
| Grace | A change within `grace_h` (1) after the usual hour is on time: a daylight-saving shift does not flag | `sql:135-147` |
| Late | A change within `late_window_h` (12) after, past midnight too. Not changed yet while that window is open also reads late. Applies to daily, weekdays and some_days only | `sql:106-113`, `sql:135-147` |
| Stopped | Quiet for at least `min_silent_h` (6) and more than `stop_factor` (2) × the longest quiet spell of the usual weeks. CRITICAL | `sql:181` |
| Missed / late | WARN at `warn_at` = the larger of `warn_hours` (1) and `warn_pct` (10%) of the usual hours, so one bad daily load flags but one quiet hour of a busy table does not | `sql:182-183` |
| Dropped | The typical (median) rows of an hour with changes fell under `drop_pct` (30%) of the usual typical. A median, so one big load does not set the usual | `sql:184-185` |
| Not assessed | `too_new` (changes in fewer than `min_weeks` usual weeks) or `no_regular_pattern`. Dropped tables never flag | `sql:190-206` |
| Slot rows | One row per live table and slot with changes, rhythm or not, for the heat strip: `is_total_row`, so counts and totals leave them out | `sql:209-215` |

`sql` = `app/queries/checks/sf_use_table_write_rhythm.sql`.

## On screen

- Pipelines › Broken now › **Late or stopped data**: every table written in the last 5 weeks, with its rhythm, its week and its last change; late, missed and stopped first, then on time, then not judged (too new, or no fixed hours) with the reason. Only the first two kinds are flagged. Picking any row shows its week strip (`web/src/screens/pipe_rhythm.tsx:81-107`, `web/src/screens/pipe-broken.screen.tsx:145`).
- Broken now's Overview has a fact, "Tables late or stopped, last 7 days" (`web/src/screens/pipe-broken.screen.tsx:121`).
- A table's profile › Use opens with the rhythm and the 7 × 24 strip (`web/src/screens/thing_object.tsx:25`).
- Words: `cadenceText`, `signalText`. Strip: `WeekStrip`, colours by slot state (`web/src/screens/pipe_rhythm.tsx:20`, `web/src/screens/pipe_rhythm.tsx:32`, `web/src/screens/pipe_rhythm.tsx:54`).

## Test data

- `tests/fake_snowflake/new_checks_data.py`: `write_rhythm` adds one table per signal: stopped, late, missed, after midnight, dropped, weekdays shifted within grace, renamed, too new and no rhythm. `demo_rhythm` adds about 130 demo tables in the mix a real account showed: most written once, about a third daily, a few on some days, very few on weekdays only.

## Not verified

- Which loads `TABLE_DML_HISTORY` leaves out besides hybrid tables and background DML, for example a CREATE OR REPLACE rebuild, is taken from the repo's view notes, not from a run on a live account.
