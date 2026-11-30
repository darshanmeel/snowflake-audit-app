# snowflake-audit-app knowledge graph

A git-ignored map of the repo: Markdown pages for flows, rules, modules, data, processes and documents, plus a JSONL graph where every node and edge cites `path:line`.

## Use it

- Start at [index.md](index.md): big picture, entry points, and a "where to look" table for every page.
- Look things up in the graph by id with grep, for example:
  - `grep '"id": "checks:sf_wh_idle_minutes"' graph/nodes.jsonl`
  - `grep '"to": "table:SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY"' graph/edges.jsonl` (who reads a view)
  - `grep '"from": "endpoint:GET /api/findings"' graph/edges.jsonl`
- Id shapes: `file:<path>`, `module:<path>`, `function:<path>:<name>`, `endpoint:GET /api/...`, `checks:<query_id>`, `common:<name>`, `table:SNOWFLAKE.ACCOUNT_USAGE.X`, `ui_screen:<tab>/<subtab>`, `business_rule:<name>`, `flow:<name>`, `process:<name>`.
- `status`: `extracted` (parsed from code), `verified` (opened and checked by a reader), `documented` (taken from a doc), `inferred` (not traced line by line), `logical` / `optional` (data-model joins).

## Rebuild

```
python snowflake-audit-app-knowledge-graph/_scripts/extract.py        # code -> nodes.jsonl, edges.jsonl, meta.json
python snowflake-audit-app-knowledge-graph/_scripts/merge_extras.py   # + graph/extra_*.jsonl, recounts meta.json
```

- `nodes.jsonl`, `edges.jsonl` and `meta.json` are not in git; run both scripts after a clone or pull.
- Always run both, in that order: the merge appends to what `extract.py` just wrote, so it is repeatable.
- The merge dedupes nodes by id and edges by (from, to, type) and drops edges whose endpoints don't exist. Last run dropped 10.
- `_scripts/gen_queries_tables.py` and `_scripts/gen_extra_queries.py` rebuild the tables in `modules/queries.md` / `data/snowflake-views.md` and `graph/extra_queries.jsonl`.

## Built at

- Commit `e3c81fc1f05ce9b79222d1478b60503f17989ee5` (`meta.json` `git_commit`).
- `meta.json` `file_hashes` lets an update find changed files.

## Counts (recomputed from graph/*.jsonl)

6,488 nodes, 13,476 edges.

| Node type | n | Node type | n |
|---|---|---|---|
| function | 3230 | endpoint | 50 |
| file | 906 | example_data | 32 |
| table | 511 | cli_command | 31 |
| test_case | 506 | folder | 30 |
| query | 429 | sql_include | 23 |
| module | 288 | role | 19 |
| ui_screen | 103 | config | 17 |
| business_rule | 99 | process | 17 |
| class | 71 | flow | 8 |
| document | 56 | secret_ref | 8 |
| view | 53 | external_system | 1 |

| Edge type | n | Edge type | n |
|---|---|---|---|
| contains | 5009 | documents | 98 |
| calls | 2707 | exposes | 50 |
| imports | 1981 | triggers | 43 |
| reads | 1389 | configures | 30 |
| illustrates | 712 | grants | 15 |
| implements | 559 | derived_from | 15 |
| writes | 361 | fk | 6 |
| part_of | 307 | deploys | 4 |
| depends_on | 190 |  |  |

## Coverage

- Files: 726 of 1,257 tracked files mapped. The other 531 are generated or binary and skipped on purpose: `app/web/dist/`, `tools/export_kit/queries/` (copies of `app/queries`), `web/src/styles/fonts/`, and this graph folder itself.
- Nodes without `path:line`: 0. Edges without evidence: 0.
- Citation check: 46 extracted and model-written nodes/edges sampled and opened; 44 matched, 2 were wrong (4 edges citing them) and were fixed. Every cited line range in the extras (1,715) and pages (1,841) was checked against the file's length; 7 out-of-range citations (5 in pages, 2 in extras) were fixed.
- No absolute local paths, secrets or real account names in any page; names shown come from the repo's own placeholders and fake data (`tests/fake_snowflake/`, `.env.example`).
