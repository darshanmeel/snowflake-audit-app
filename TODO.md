# To do

## To run on Snowflake
- A 30-day export: `python start.py --refresh --windows 30 --workers 8` (add `--standard` to leave out the deep checks). 7 days is too short for most cache verdicts.
- `sf_wh_short_cycles`: not yet run on a live account. Counts first, then the export.
- Query links in Snowsight over PrivateLink: set `snowsight_url` in `config/settings.local.yml` and click one. The link format is not in the Snowflake docs we read.
- Speed of `sf_wh_auto_suspend_tuning`: 33 s on 7 days of one account. If it times out on a large account, move its cache part to a check of its own.

## To decide
- Say "wasted" instead of "paid for nothing" in the app, then retake the README pictures.
- Name Streamlit, Notebook and List files instead of "Other" in the query lengths, and lead with real queries; procedure calls, open apps and stage listings on their own lines.
- Rewrite the three slowest checks: `sf_use_last_active`, `sf_obj_broken_views`, `sf_query_blocked_lock_waits`.

## To check
- First query after a pause only, and logged stops only, in the cache figures: 38-40% read from cache after a stop looks high.
- Query links with a masked export: hide the link when the account name is a token.
- Home card links and parts that are not in an export: not covered by the last page check.
- Change on the period before for users, roles and query tags: the checks carry no earlier period yet.

## On hold
- Guide text for the new checks (cache, short bursts, adaptive), knowledge graph, `docs/`, `STATUS.md`.
