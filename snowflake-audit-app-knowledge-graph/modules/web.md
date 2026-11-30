# Web UI (`web/src`)

React 18 + TypeScript single-page app, built by Vite into `app/web/dist` and served by FastAPI. It has no router: one root `App`, a URL hash that holds all state, and a registry that maps area → sub-tab → check ids.

Sources opened: `web/src/App.tsx`, `main.tsx`, `api.ts`, `types.ts`, `area_content.ts`, `range_store.ts`, `format.tsx`, `components/{tab_registry,lens_nav,nav_hash,hash_state,primitives,area_pages,area_*,drawer,checks_list,findings_table,finding_detail,guide,guide_links,overview_tile,waste_total,hooks,scope,first_run,names,filters,tag_picker,tag_rollup,settings_panel,task_panel,print_summary}` (print_summary: `MoneyPrintHeader` only), `tabs/*.tsx`, `test/*`, `web/package.json`, `web/vite.config.ts`.

## Build and boot

```mermaid
flowchart LR
  SRC[web/src/*.tsx] -->|npm run build| VITE[vite build]
  VITE --> DIST[app/web/dist + source-hash.txt]
  DIST -->|served by| API[FastAPI app/api/app.py]
  API -->|index.html sets window.APP_BRAND / APP_HOSTED| MAIN[main.tsx]
  MAIN --> APP[App.tsx]
  DEV[npm run dev] -->|proxy /api -> 127.0.0.1:8010| API
```

- Scripts: `dev`, `build`, `test` (vitest), `typecheck` (`web/package.json:6-11`). Runtime deps are only `react` and `react-dom` 18.3.1 (`web/package.json:12-15`).
- The build writes to `../app/web/dist`. The dev server proxies `/api` to `127.0.0.1:8010`. Tests run in jsdom (`web/vite.config.ts:41-47`).
- `sourceHash()` hashes every git-tracked file under `web/`, with CRLF read as LF, into `dist/source-hash.txt`. `tests/test_build_web.py` recomputes it, so a source change without a rebuild fails the tests (`web/vite.config.ts:11-28`).
- `main.tsx` imports every stylesheet, then mounts on `#audit-root` (the Streamlit deploy) or else `#root` (`web/src/main.tsx:1-55`).
- `BRAND_NAME` and `HOSTED` come from `window.APP_BRAND` and `window.APP_HOSTED`, which the server injects (`web/src/api.ts:6-10`). `HOSTED` hides Refresh and Settings (`web/src/App.tsx:151-153`, `490`, `646`).

## Component tree

```mermaid
flowchart TD
  App[App<br/>App.tsx:817-1252]
  App -->|status != ready| FR[FirstRunScreen<br/>first_run.tsx:132-146]
  App -->|status != ready and tab=guide| GT0[GuideTab]
  App --> Rail[Rail: brand, LensSelect, SideNav, ThemeToggle<br/>App.tsx:653-671]
  App --> Top[TopBar: WindowControl, SnapshotStatus, FiltersControl, PageCopyLink, Save as PDF<br/>App.tsx:514-544]
  Top --> Fil[FiltersControl popover: AttributeFilters, TagPicker, OwnerFilter, DimFilters, AccountsControl, Refresh, Settings<br/>App.tsx:461-511]
  App --> Drw[SideNavDrawer below ~900px<br/>App.tsx:675-713]
  App --> Body{nav.tab}
  Body -->|most tabs| AP[AreaPage<br/>primitives.tsx:671-844]
  Body -->|money| Money[MoneyTab<br/>tab_money.tsx:344]
  Body -->|overview + cto| Cto[CtoOverview<br/>tab_overview.tsx:227]
  Body -->|overview + data_engineer| De[DeOverview<br/>tab_overview_de.tsx:34]
  Body -->|tags| Tags[TagsRoute -> TagsPage<br/>App.tsx:799-815]
  Body -->|guide| GT[GuideTab<br/>guide.tsx:2824-2870]
  AP --> PI[PageIntro + SubTabs + notes]
  AP --> CT[AreaContent.get area,subtab -> Content]
  AP --> CL[ChecksList<br/>checks_list.tsx:132]
  AP --> CD[CheckDrawer<br/>drawer.tsx:98]
  CD --> FD[FindingDetail<br/>finding_detail.tsx]
  App --> TP[TaskPanelOverlay<br/>task_panel.tsx:400]
```

| Part | Responsibility | Evidence |
|---|---|---|
| `App` | Shell only: filters, role, nav state, hash sync, loads status/meta/accounts/findings. It never draws an area's content. | `web/src/App.tsx:1-6`, `758-1168` |
| `AreaPage` | Generic frame for every area: PageIntro, SubTabs, notes, the registered Content, ChecksList and the drawer | `web/src/components/primitives.tsx:611-784` |
| `AreaContent` | Registry of `(area, subtab) -> Component`. Each tab module registers itself when it loads | `web/src/area_content.ts:1-16` |
| `tab_registry` | `AREA_REGISTRY` (area → sub-tabs → owned `ids` and reference `refIds`), `AREA_ORDER`, `WASTE_ITEMS`, `QUERY_HOME`, old-key redirects | `web/src/components/tab_registry.tsx:1-9`, `484-589` |
| `tab_area.tsx` | `AreaSubtabContent`: page component or tiles + up to 2 charts. Registered for every drill-down sub-tab | `web/src/tabs/tab_area.tsx:398-500` |
| `area_pages.tsx` | `AREA_CHART_PAGES` map plus `ApPanel` (one check → one chart, or the reason there is none) | `web/src/components/area_pages.tsx:60-93`, `181-190` |
| `area_compute.tsx` | Warehouses and Queries sub-tab pages (`COMPUTE_PAGES`) | `web/src/components/area_compute.tsx:2129-2223` |
| `area_governance.tsx` | Access, Audit, PII, Lineage and Sharing pages (`GOV_CHART_PAGES`) | `web/src/components/area_governance.tsx:2010-2017` |
| `area_ai_storage.tsx` | AI and Storage pages, plus the shared `useCheck`, `chkOf` and `useLede` | `web/src/components/area_ai_storage.tsx:55-85`, `327-330`, `1301-1305` |
| `area_activity.tsx` | Activity pages | `web/src/components/area_activity.tsx:1289-1292` |
| `access_log_page.tsx` | Activity › Access log: left panel (Overview, One object, One person), UTC-offset slider, shared `ByCard` and `StatementsCard` | `web/src/components/access_log_page.tsx` |
| `area_access_log.tsx` | PII › Tags, and the suggested-tags and downloads blocks of PII | `web/src/components/area_access_log.tsx` |
| `area_policies.tsx` | PII › Masking & row policies blocks (who saw clear text, who can bypass, policy use) and Audit › Changes policy changes | `web/src/components/area_policies.tsx` |
| `use_json.ts` | GET hook for the routes that are not check findings (/api/access/*, /api/policies/*) | `web/src/components/use_json.ts` |
| `area_pipelines.tsx` | Tasks, Loading and Serverless pages | `web/src/components/area_pages.tsx:22`, `184-186` |
| `profile.tsx` | Object profile (tab `profile`, hash `pk`/`pid`): search, tables by use and the costliest tables (`TopTables`, `/api/profile/top`), then one table, object, query shape or query tag from `/api/profile/checks`; `openProfile`, `ProfileLink`, `PROFILE_COLS` (columns whose value opens a profile, used by the rows sheet); `LineageMap` (upstream, the object, downstream), `AccessBlock` (user and role counts, roles that grant it), `FactGrid`, the check window for opened groups and lineage sides | `web/src/components/profile.tsx` |
| `storage_mix.tsx` | What storage is made of: `StorageSplit` (live, Time Travel, Fail-safe, clones as one bar), used by a table's profile and by `StorageMix` on Storage › Summary (the account and its 8 biggest databases, from the per-schema rows of `sf_storage_monthly_by_type`) | `web/src/components/storage_mix.tsx` |
| `shapes.tsx` | Query-shape names: `useShapeNames` fetches `sf_query_shape_names` + `sf_query_shape_objects` only for the shapes on screen, by hash in batches of 100 (`match=`), and `useTagShapes` the shapes of one query tag; `shapeName` picks tag, task, table, then a description (`tagName` reads dbt and BI-tool JSON tags; a tool-only tag adds the table); `ShapeLabel` shows the hash in grey | `web/src/components/shapes.tsx` |
| `check_inline.tsx` | The top of a check's own window (drawer.tsx): in short, worst flagged objects (under $50 folded into one line), fixes cheapest first, how to read, All rows / Run in Snowflake / CSV / Mark done | `web/src/components/check_inline.tsx` |
| `wh_timeline.tsx` | Warehouses › Load & scaling "When it ran": one warehouse's runs (`sf_wh_run_intervals`, fetched with `match=warehouse_id:<id>`) as 14 day rows of UTC hour bars | `web/src/components/wh_timeline.tsx` |
| `fixes.tsx` | Fixes marked done (`/api/fixes`): `MarkDone`, `FixesToTrack` on Cost › Before & after; hidden when hosted | `web/src/components/fixes.tsx` |
| `drawer.tsx` | `DrawerBus` (one open drawer, mirrored to `open=`), `CheckDrawer` | `web/src/components/drawer.tsx:8-46` |
| `run_in_snowflake.tsx` | Run in Snowflake: button on each sub-tab (`AreaPage`, all its check ids) and each check drawer; a side panel with a how-to, the query picker, where the window ends (export, today, a picked day plus days back; the page's window unless days back is picked, and a snapshot check's own look-back), Copy and the SQL (the two ALTER SESSION statements, then SHOW steps, then the query) | `web/src/components/run_in_snowflake.tsx:34-173` |
| `waste_total.tsx` | The one waste, saving and storage-per-month calculation | `web/src/components/waste_total.tsx:1-12`, `143-193` |
| `overview_tile.tsx` | `SummaryTile`, `tileFromFinding`, the money cut-off, window labels | `web/src/components/overview_tile.tsx:137-171`, `237-274`, `283-348` |
| `scope.tsx` | Wording for why a check did not run, and for filter reach | `web/src/components/scope.tsx:1-62` |
| `names.tsx` | "name (id)" lookup cache, `TaskFocus` store (`task=` hash key) | `web/src/components/names.tsx:1-14`, `118-136` |
| `guide.tsx` | The How it works page from `GET /api/guide` | `web/src/components/guide.tsx:1-6`, `2736-2782` |
| `first_run.tsx` | The four `/api/status` states, each with the next command to run | `web/src/components/first_run.tsx:1-8`, `132-146` |

## Data flow and API calls

```mermaid
sequenceDiagram
  participant A as App
  participant API as FastAPI
  participant P as Page content
  A->>API: GET /api/status
  alt state != ready
    A-->>A: FirstRunScreen
  else ready
    A->>API: GET /api/meta (cost_cutoff, windows, checks_ran, price_basis)
    A->>API: GET /api/accounts
    A->>API: GET /api/findings?window&account_ids&tag&owner&warehouse...
    A->>P: findings, filters, meta
    P->>API: GET /api/finding/{id} (useFindingData) or /aggregate (useFindingAgg)
  end
```

- `App` calls `Api.status()` first and loads the rest only when `state === "ready"` (`web/src/App.tsx:511-534`). On `meta` it sets the cost cut-off and opens on `meta.open_window` unless the hash named a window (`web/src/App.tsx:519-525`).
- Findings are re-fetched when the window, the accounts or any filter key changes. Each finding gets `export_price` (`web/src/App.tsx:566-577`).
- `Api` is a thin `fetch` wrapper. Only Settings and Tags write, with `PUT`, and only to local config (`web/src/api.ts:46-79`, `197-287`).
- The tag, owner and warehouse/database/schema filters live in module-level state. `App` sets them during its own render, before any child fetches (`web/src/api.ts:95-173`, `web/src/App.tsx:502-506`). They ride along on `findings`, `finding`, `aggregate` and the CSV download (`web/src/api.ts:180-184`, `245-286`). A task-scoped `finding` drops the tag and owner filters (`web/src/api.ts:260-275`). Test: `web/src/test/filters.test.ts:17-45`.
  - Example: tag `{cost:center:[fin,ops], team:[]}`, owner `"  alice "`, warehouse `WH_A`, schema `DB.S` → `/api/finding/q1?window=30&account_ids=acct1&tag=cost%3Acenter:fin&tag=cost%3Acenter:ops&tag=team&owner=alice&warehouse=WH_A&schema=DB.S` (`web/src/test/filters.test.ts:20-32`).
- The data hooks return `{phase, outcome, data, error}`. The memo key includes every filter key, so a filter change refetches (`web/src/components/hooks.tsx:90-159`, `web/src/types.ts:59-64`).
- An API error becomes `"<status> <detail>"`. Example: 404 with `{detail:"unknown check"}` → `"404 unknown check"` (`web/src/api.ts:46-59`, `web/src/test/filters.test.ts:52-55`).
- Legacy spellings live only in `api.ts`: the `account_id` column, the `account_ids` param, rollup level `workspace` and `net_dbus` columns (`web/src/api.ts:81-93`).

Endpoints the live UI calls (see `flows/ui-navigation.md` for each screen): `/api/status`, `/api/meta`, `/api/accounts`, `/api/findings`, `/api/finding/{id}`, `/aggregate`, `/rows.csv`, `/api/dims`, `/api/coverage`, `/api/refresh` (GET/POST), `/api/guide`, `/api/guide/sql/{id}`, `/api/tags`, `/api/tag_origins`, `/api/tags/compliance`, `/api/settings/{cost-center,privacy,required-tags}` (GET/PUT), `/api/warehouses`, `/api/databases`, `/api/rollup`, `/api/rollup/keys`, `/api/access/names`, `/api/access/explore`.

## State and the URL hash

One place reads and writes `location.hash`: `HashState`. It holds plain `key=value` pairs, uses `replaceState` (no history entries), and each writer touches only its own keys (`web/src/components/hash_state.tsx:1-56`). Links that set `window.location.hash` directly (Guide links, the first-run link) do fire `hashchange`, which `App` listens to (`web/src/components/guide_links.tsx:40-45`, `web/src/components/first_run.tsx:18-24`, `web/src/App.tsx:501-502`).

| Key | Meaning | Writer | Reader |
|---|---|---|---|
| `tab`, `subtab`, `domain`, `focus` | page, sub-tab, domain, focused check | `App.tsx:988-993` | `readNavHash` `nav_hash.tsx:7-21`, `App.tsx:856-861` |
| `view` | status view (`overview`, `critical`...) | (none in live code) | `nav_hash.tsx:4`, `13-17` |
| `w` | window days | `App.tsx:991` | `filtersFromHash` `App.tsx:724-743` |
| `role` | lens; absent = finops | `App.tsx:880` | `App.tsx:850-854`, `823-824` |
| `ws` | account ids; absent = all | `App.tsx:995-999` | `accountSetFromHash` `App.tsx:745-748` |
| `attr_<key>` | account attribute filters | `HashState.setGroup` `App.tsx:1001-1007` | `App.tsx:728-731` |
| `tags` | tag filter, JSON `[[key,display,values,(1=all)]]` | `App.tsx:1009-1013` | `App.tsx:732-736` |
| `owner` | owner filter text | `App.tsx:916` | `App.tsx:847`, `821-822` |
| `wh`, `db`, `sch`, `tbl` | warehouse/database/schema/table filter, `|`-separated | `setDimFilter` `api.ts:150-160` | `api.ts:138-144` |
| `open`, `ocol`, `oval`, `olabel` | open drawer check and row filter | `DrawerBus` `drawer.tsx:33-60` | `drawer.tsx:35-41` |
| `task` | open task panel | `names.tsx:132` | `names.tsx:136` |
| `explore`, `to`, `open` | Access explorer start (read once at module load) | links | `area_access_explorer.tsx:27-33` |

- Tokens are checked against `^[A-Za-z0-9_.:-]{1,200}$`. A `tab` outside the accepted list makes the whole nav read null (`web/src/components/nav_hash.tsx:5-21`).
  - Example: `#tab=cost&subtab=trend&focus=sf_cost_x&view=critical` with valid tabs `[cost, overview]` → `{tab:cost, subtab:trend, view:critical, focusQueryId:sf_cost_x, domain:null}`. With only `[overview]` → `null`. `subtab=<script>` → `null` (`web/src/test/hash_state.test.ts:35-48`).
- `HashState.set({w:7, tab:null, subtab:""})` on `#role=cto&w=30&tab=cost` leaves `role=cto&w=7` (`web/src/test/hash_state.test.ts:11-19`).
- Old keys are redirected: tabs such as `query→queries`, `mlai→ai`, `governance→access`; `access/admins` → `audit`; `lineage/usage` → `activity/databases`; old sub-tab keys such as `config→idle` (`web/src/components/tab_registry.tsx:560-567`, `web/src/components/frame_nav.ts:196`).
- Accepted tabs: `AREA_ORDER` plus `guide`, `money`, `tags` and the old keys (`web/src/components/frame_nav.ts:177`).
- Kept in localStorage only: `role` and `theme` (`web/src/App.tsx:91-98`, `157-199`).

## Filters: accounts

- With all accounts ticked, the API gets `account_ids=[]`, which means "every account". Account > None, or an attribute filter that matches no account, sends the sentinel `__no_account_matches_filters__` instead (`web/src/App.tsx:84`, `877-889`).
  - Example: 3 accounts, all ticked → `[]`. None ticked → `["__no_account_matches_filters__"]`. With all ticked, clicking one account means "just this one" (`web/src/App.tsx:608-616`).
- The Account picker is hidden below 2 accounts (`web/src/App.tsx:270`).
- The Filters button counts active filters: attribute keys + tag groups + owner + dim filters + a narrowed account set (`web/src/App.tsx:711`).

## Menu and screens

- The menu is `frame_nav.ts`: 10 areas, their topics, and each topic's parts. The role picks which ones it lists (see [flows/roles.md](../flows/roles.md)) (`web/src/components/frame_nav.ts:1-3`).
- A redesigned topic is a file `web/src/screens/<topic>.screen.tsx` that exports `screen`. Its parts replace the topic's old pages, and `replaces` maps each old page to its new part so saved links still land (`web/src/screens/registry.ts:1-3`, `web/src/screens/registry.ts:22-23`). The folder holds the screens and their shared kits (`topic_kit.tsx`, `totals.ts`, `cost_kit.tsx`).
- Example: Pipelines › Broken now (`web/src/screens/pipe-broken.screen.tsx`) gets its Late or stopped data part from `web/src/screens/pipe_rhythm.tsx` (see [logic/write-rhythm.md](../logic/write-rhythm.md)).

## Tests (vitest, jsdom)

| File | What it pins |
|---|---|
| `web/src/test/roles.test.ts:14-104` | The menu per role, old links, the address the app writes (flows/roles.md) |
| `web/src/test/honesty.test.tsx:18-55` | `ApPanel` draws a chart only on `ok_rows`. It shows "–"+reason, "No data for this in …", "…" |
| `web/src/test/hash_state.test.ts:8-57` | Additive hash writes, token checking, `navHref` merge |
| `web/src/test/filters.test.ts:9-56` | Filters reach the query string; task scope; error text |
| `web/src/test/tag_picker.test.ts:7-39` | A just-picked tag name filters nothing until a value is unticked |
| `web/src/test/access_explorer.test.ts:4-44` | `cutPoints` (roles on every path), `dormantUsers` (90-day rule) |

## Issues found

- **Dead code:** `StateNote` and `NoDataBlock` were removed, but their CSS rules remain in `web/src/styles/styles.css` (not verified line by line).
- **summaryOnly is never true:** `App` always passes `summaryOnly={false}` (`App.tsx:1210`), so `AreaPage`'s summary mode and `summaryGoTo` (`primitives.tsx:766-768`, `906-916`) never run. `setCanDrill(true)` is constant (`App.tsx:918`). The comment saying the CTO lens picks "summary or full drill-down" is stale (`App.tsx:113-115`).
- **STATUS.md conflict:** STATUS.md says "don't keep compatibility with older versions" (`STATUS.md:66`), yet the UI keeps old-hash redirects (`tab_registry.tsx:559-567`, `App.tsx:755-771`) and the Databricks-era names (`api.ts:81-81`).
- **Hash key clash (inferred):** the Access explorer reads `open=` as "schema box to open" (`area_access_explorer.tsx:32-33`), while `DrawerBus` reads the same `open=` as the drawer's check id (`drawer.tsx:38-39`). A shared explorer link therefore also sets the drawer target. It is harmless while the value is not a query id, because no finding matches (`primitives.tsx:743`).
- **Registry comment wrong:** the header says every id sits in exactly one sub-tab (`tab_registry.tsx:4`). `sf_use_query_profile` and `sf_use_top_query_shapes` sit in both Activity › Tables `ids` and Activity › Users `refIds` (`tab_registry.tsx:405`, `415`). `QUERY_HOME` keeps the first, Tables (`tab_registry.tsx:591`).
