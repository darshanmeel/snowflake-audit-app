# UI navigation flow

How a reader moves from first load through Overview and an area's sub-tabs to the check drawer and the Guide. For each screen: the component (`path:line`) and the API endpoints it calls.

## Screen flow

```mermaid
flowchart TD
  L[Load page] --> S{GET /api/status<br/>App.tsx:901-903}
  S -->|null, loading| Dots["…" App.tsx:1082-1091]
  S -->|settings_invalid / no_database / build_incomplete| FR[FirstRunScreen<br/>first_run.tsx:132-146]
  FR -->|"How this app works ->"| G0[GuideTab, no shell<br/>App.tsx:1067-1078]
  S -->|ready| M[GET /api/meta + /api/accounts<br/>App.tsx:907-924]
  M --> F[GET /api/findings<br/>App.tsx:956-967]
  F --> H{role home<br/>App.tsx:126-128}
  H -->|cfo| MON[Money<br/>tab_money.tsx:334]
  H -->|cto| CTO[CtoOverview<br/>tab_overview.tsx:227]
  H -->|data_engineer| DE[DeOverview<br/>tab_overview_de.tsx:34]
  H -->|finops / governance| OV[AreaPage overview -> OverviewContent<br/>tab_overview.tsx:422-424]
  OV & CTO & DE & MON -->|rail item / tile / chip<br/>goTo App.tsx:1033-1040| AREA[AreaPage area<br/>primitives.tsx:656-828]
  AREA -->|rail sub-tab, or SubTabs on phone/print<br/>App.tsx:568-597, primitives.tsx:676-679| SUB[sub-tab Content + ChecksList]
  SUB -->|Open check / row<br/>DrawerBus.open| DRW[CheckDrawer<br/>drawer.tsx:90]
  DRW -->|FindingDetail, CSV| CSV[GET /api/finding/id/rows.csv]
  SUB -->|"?" GuideHelp<br/>guide_links.tsx:40-45| GC[Guide check page focus=id]
  AREA -->|"How it's worked out ->"<br/>PageFooter primitives.tsx:544-556| GA[Guide tab page focus=how-area-key]
  SUB -->|task name Ref| TP[TaskPanel<br/>task_panel.tsx:400]
```

- Initial nav: the hash, after old-key redirects and the role clamp. With no hash it is the role's home (`web/src/App.tsx:837-842`).
- Rail click → `setNav({tab, subtab})`, with focus cleared (`web/src/App.tsx:1049`). A sub-tab click keeps the tab and clears focus (`web/src/App.tsx:1050`).
- A cross-area jump (`onExternalJump`) looks up the check's home in `QUERY_HOME`. Unknown ids fall back to All findings (`web/src/App.tsx:1042-1047`, `web/src/components/tab_registry.tsx:589-603`).
- A focused check opens the drawer. Closing it clears `focus` (`web/src/components/primitives.tsx:725-729`). Changing area or sub-tab closes the drawer (`primitives.tsx:718-723`).
- AreaPage opens on the hash sub-tab when it is visible, else on the first visible sub-tab (`web/src/components/primitives.tsx:673-675`).
- An area whose checks sit on two or more sub-tabs gets a **Summary** sub-tab first (`web/src/components/tab_registry.tsx:515-518`), so it opens there: `AreaSummary` draws one card per sub-tab with its critical and warning counts (the same tally as the badges) and its worst three flagged checks, each opening that check on its sub-tab (`web/src/components/area_summary.tsx:30-141`, registered at `web/src/tabs/tab_area.tsx:502`). Waste, Coverage and Access log have no Summary.
- Warehouses' Summary adds `WarehouseHealth` under the cards: one row per warehouse with spend and idle % (sf_wh_idle_minutes), queued and spill % (query_warehouse_pressure), failed % (sf_qry_daily_by_warehouse) and auto-suspend (sf_wh_auto_suspend_tuning) (`web/src/components/area_compute.tsx:2132`, `web/src/tabs/tab_area.tsx:505`).
- **Failures** (`tab=failures`, data engineer and CTO lenses) lists task runs, queries, Snowpipe, COPY loads and dynamic table refreshes, one card per source; each row opens the check on its own sub-tab, so no check gets a second home (`FailuresPage`, `web/src/components/area_summary.tsx:148`).
- Activity › Tables takes a database, schema and table-name filter that narrows every list; Activity › Schemas a database and schema filter. A row on Storage › Unused, or in the unread-table writes card, opens Activity › Tables on that table (`openTableActivity`, web/src/components/area_activity.tsx), with a "This table" card from sf_use_table_activity.
- Activity › Databases ends with unused databases and schemas: no read in the window, with compute from sf_chg_by_database_schema and storage a month. Storage › Growth splits today's live table storage into active, Time Travel, Fail-safe and clone bytes under the monthly chart; Time Travel & Fail-safe names the clones keeping storage alive (sf_storage_clone_retained_bytes).
- Cost › By database & schema (`ApCostObjects`, web/src/components/cost_objects.tsx): sf_storage_table_compute_cost's read and write compute per table, split over the tables each statement touched (levels add up; schema and database rows are is_total_row), the whole-statement cost beside it (overlaps, never added) and storage a month; database → schema → table, a table opening Activity › Tables on it.
- Org sub-tabs (`org: true`) are hidden when none of their checks ran (`web/src/components/tab_registry.tsx:572-584`).

## Shell (every ready screen)

| Element | Component | Endpoints |
|---|---|---|
| Rail: brand, Lens, grouped pages with one count each, theme | `Rail` `App.tsx:634-652`, `SideNav` `App.tsx:599-631`, `navCountFor` `App.tsx:533-557` | (uses findings and meta) |
| Open page's sub-tabs nested under its rail entry, each with its critical count; none when the lit entry is itself a sub-tab, and never one the lens lists as its own entry. The page's own sub-tab bar then hides above 900px; print keeps only the open sub-tab | `NavSubtabs` `App.tsx:568-597`, `navSubtabKeys` `lens_nav.ts:86-97`, `subtabRowsFor` `primitives.tsx:421-433`, CSS `c_shell.css:118-120` | (uses findings) |
| Top bar: window, export status, Filters, Copy link, Save as PDF | `TopBar` `App.tsx:496-525` | `/api/meta` |
| Filters popover: attributes, tag, owner, warehouse/db/schema, accounts | `FiltersControl` `App.tsx:443-493` | `/api/tags` (`api.ts:235`), `/api/rollup` (`tag_picker.tsx:172`), `/api/warehouses`, `/api/databases` (`api.ts:227-228`) |
| Refresh | `RefreshButton` `App.tsx:280-337` | `GET /api/refresh` (polled every 3 s while running), `POST /api/refresh?days=` (`App.tsx:285-293`, `334`) |
| Settings gear (not when HOSTED) | `SettingsGearButton` `settings_panel.tsx:112` | `GET/PUT /api/settings/cost-center`, `GET/PUT /api/settings/privacy` (`api.ts:201-208`) |
| Hide the rail on a wide screen: « in the rail hides it, ☰ in the top bar brings it back; the page goes full width, the sub-tab bar shows again, and the choice is kept in localStorage `rail` | `railOpen`, `openNav` `App.tsx:809-822`, button `App.tsx:643`, CSS `c_shell.css:127-132` | (none) |
| Phone drawer below ~900px | `SideNavDrawer` `App.tsx:656-694` | same as above |
| Tag banner (Cost) | `TagScopeBanner` `tag_picker.tsx:257` | - |
| Task panel | `TaskPanelOverlay` `task_panel.tsx:400` | `/api/finding/{id}?job_id=` |
| Names | `useDims` `hooks.tsx:230-245`, `names.tsx:1-14` | `/api/dims`, `/api/accounts`, `/api/meta` |

All area content calls `GET /api/finding/{query_id}` (via `useFindingData`, `hooks.tsx:90-119`) and/or `GET /api/finding/{query_id}/aggregate` (via `useFindingAgg`, `hooks.tsx:132-159`). The drawer adds `rows.csv` (`api.ts:162-192`).

## Pages without sub-tabs, or with bespoke routes

| Tab (hash `tab=`) | Shown when | Component | Endpoints / checks read |
|---|---|---|---|
| `overview`, finops | role finops | `AreaPage` → `FinopsOverviewContent` `tab_landing.tsx:50` | finding/aggregate: `cost_dollarized_by_service_day`, `cost_period_over_period`, `overview_spend_estimate`, `sf_wh_idle_minutes`, `sf_cost_resource_monitor_coverage`... (`tab_landing.tsx`); `/api/rollup` (cost center, `tab_landing.tsx:11`) |
| `overview`, governance | role governance | `AreaPage` → `GovOverviewContent` `tab_landing.tsx:304` | finding: `access_broad_grants`, `sf_sec_users_without_mfa`, `sf_gov_sensitive_columns_unprotected` (`tab_landing.tsx`) |
| `overview`, cto | role cto (not AreaPage) | `CtoOverview` `tab_overview.tsx:227-420` | aggregate `cost_dollarized_by_service_day`, `query_queuing_waits`; finding `cost_period_over_period`, `sf_task_failures` (`tab_overview.tsx:236-240`); `/api/rollup` |
| `overview`, data_engineer | role data_engineer (not AreaPage) | `DeOverview` `tab_overview_de.tsx:34` | finding/aggregate: `sf_task_failures`, `sf_task_duration_regression`, `query_queuing_waits`, `overview_daily_credits_trend`, `query_top_by_cost`, `sf_wh_state_daily` (`tab_overview_de.tsx`, `de_blocks.tsx`) |
| `money` | CFO home; linkable from any lens | `MoneyTab` `tab_money.tsx:334` | finding/aggregate: `cost_dollarized_by_service_day`, `cost_monthly_actuals`, `sf_cost_month_end_forecast`, `sf_cost_contract_balance_burn`, `sf_cost_invoice_vs_metered`... ; `/api/rollup` |
| `actions` ("Fix these first" / CFO "What to do") | all lenses | `AreaPage` → `ActionsPanel` `tab_actions.tsx:639`, registered `tab_actions.tsx:856` | aggregate `cost_dollarized_by_service_day` (`tab_actions.tsx:647`), finding `sf_cost_contract_balance_burn`; `/api/rollup` (`useActions` `tab_actions.tsx:309`). |
| `findings` (All findings) | all lenses | `AreaPage` → `AllFindingsPanel` `tab_findings.tsx:136`, registered `:277` | none of its own: reads `allFindingsIndex` |
| `tags` | finops, cto | `TagsRoute` `App.tsx:780-796` → `TagsPage` `tab_tags.tsx:285` | `GET /api/tags/compliance`, `GET/PUT /api/settings/required-tags` (`api.ts:230-233`) |
| `guide` (How it works) | all lenses; also before ready | `GuideTab` `guide.tsx:2824-2870` | `GET /api/guide` (`guide.tsx:2830`), `GET /api/guide/sql/{id}` when the SQL is opened (`guide.tsx:2482`); the same route behind every sub-tab's and drawer's Run in Snowflake (`run_in_snowflake.tsx:46-58`, with the page's window) |

### Guide routing (`focus=`)

| `focus` | Page | Evidence |
|---|---|---|
| `how-area-<key>` | tab page | `guide.tsx:2855-2857`, `guide_links.tsx:35-37` |
| `how-troubleshooting`, `how-glossary`, `how-checks` | fixed pages | `guide.tsx:2858-2860` |
| `how-<slug>` in `GUIDE_SECTIONS` | topic page | `guide.tsx:2861-2863` |
| `<query_id>` | check page | `guide.tsx:2864-2867` |
| none | Guide home | `guide.tsx:2869` |

## Area tabs and sub-tabs

Every row: the sub-tab is registered by `registerAreaContent` (`tab_area.tsx:466-501`) → `AreaSubtabContent` (`tab_area.tsx:398-461`). That renders the page component below (from `COMPUTE_PAGES` `area_compute.tsx:2119-2199` or `AREA_CHART_PAGES` `area_pages.tsx:100-109`), then `ChecksList` (`primitives.tsx:811`). Sub-tab ownership is in `tab_registry.tsx` at the line given. Endpoints: always `GET /api/finding/{id}`. "+agg" means the page also uses `/aggregate`.

| Area (`tab=`) | Sub-tab (`subtab=`) | Registry line | Page component | Extra endpoints |
|---|---|---|---|---|
| cost (Cost) | trend | `tab_registry.tsx:55` | `CostTrendContent` `tab_cost.tsx:688` (own registration `:890`) | +agg, `/api/rollup` |
| cost | service | `:72` | `ApCostByService` `ap_cost.tsx:126` | +agg |
| cost | who | `:77` | `ApCostWho` `ap_cost.tsx:284` | |
| cost | chargeback | `:82` | `ApCostChargeback` `ap_cost.tsx:558` | `/api/rollup` (inferred; `ap_cost.tsx` uses rollup) |
| cost | before (no own ids) | `:92` | `ApCostBeforeAfter` `cost_before_after.tsx:180` | +agg |
| cost | contract | `:97` | `ApCostContract` `ap_cost.tsx:694` | |
| cost | budgets | `:102` | `ApCostBudgets` `ap_cost.tsx:880` | |
| waste (Waste & savings) | priced | `:489` | `WastePricedContent` `tab_waste.tsx:186` | +agg |
| waste | unpriced | `:490` | `WasteUnpricedContent` `tab_waste.tsx:369` | +agg |
| waste | method | `:491` | `WasteMethodContent` `tab_waste.tsx:485` | |
| warehouses | idle | `:173` | `WhIdle` `area_compute.tsx:212` | +agg |
| warehouses | sizing | `:178` | `WhSizing` `area_compute.tsx:719` | +agg |
| warehouses | load | `:183` | `WhLoad` `area_compute.tsx:939` | +agg |
| serverless | feature | `:192` | `PlServerlessFeature` `area_pipelines.tsx:1297` | |
| serverless | clustering | `:197` | `PlServerlessClustering` `area_pipelines.tsx:1437` | |
| serverless | mvso | `:202` | `PlServerlessMvso` `area_pipelines.tsx:1542` | |
| queries | heavy | `:211` | `QHeavy` `area_compute.tsx:1328` | +agg |
| queries | efficiency | `:216` | `QEfficiency` `area_compute.tsx:1437` | +agg |
| queries | failures | `:225` | `QFailures` `area_compute.tsx:1622` | +agg |
| queries | waiting | `:230` | `QWaiting` `area_compute.tsx:1813` | +agg |
| queries | team | `:236` | `QTeam` `area_compute.tsx:2003` + `QueryTagRollup` `tab_area.tsx:474-476` | `/api/rollup`, `/api/rollup/keys` |
| queries | trend (refIds only) | `:241` | `QTrend` `query_trend.tsx:82` | +agg |
| tasks | failures | `:250` | `PlTasksFailures` `area_pipelines.tsx:196` | +agg |
| tasks | cost | `:255` | `PlTasksCost` `area_pipelines.tsx:355` | |
| tasks | hygiene | `:260` | `PlTasksHygiene` `area_pipelines.tsx:586` | |
| tasks | dynamic | `:265` | `PlTasksDynamic` `area_pipelines.tsx:713` | |
| loading | pipes | `:274` | `PlLoadingPipes` `area_pipelines.tsx:911` | |
| loading | copy | `:279` | `PlLoadingCopy` `area_pipelines.tsx:1076` | |
| ai (AI & apps) | cortex | `:288` | `ApAiCortex` `area_ai_storage.tsx:346` | +agg |
| ai | apps | `:298` | `ApAiApps` `area_ai_storage.tsx:587` | |
| ai | serving | `:307` | `ApAiServing` `area_ai_storage.tsx:747` | |
| access | roles | `:316` | `ApAccessRoles` `area_governance.tsx:181` | |
| access | users | `:326` | `ApAccessUsers` `area_governance.tsx:375` | |
| access | perimeter | `:336` | `ApAccessPerimeter` `area_governance.tsx:491` | |
| access | explorer | `:347` | `ApAccessExplorer` `area_access_explorer.tsx:439` | `GET /api/access/names` (`:451`), `GET /api/access/explore` (`:460`) |
| audit | admins | `:356` | `ApAuditAdmins` `area_governance.tsx:580` | |
| audit | changes | `:361` | `ApAuditChanges` `area_governance.tsx:742` | |
| pii (PII & policies) | sensitive | `:370` | `ApPiiSensitive` `area_governance.tsx:839` | |
| pii | policies | `:375` | `ApPiiPolicies` `area_governance.tsx:931` | |
| pii | reads | `:380` | `ApPiiReads` `area_governance.tsx:1045` | |
| pii | tags | `:373` | `ApPiiTags` `area_access_log.tsx:19` | tag value → objects, who can read, who did |
| pii | quality | `:385` | `ApPiiQuality` `area_governance.tsx:1130` | |
| lineage | dependencies | `:394` | `ApLineageDeps` `area_governance.tsx:1206` | |
| lineage | explorer | `:399` | `ApLineageExplorer` `area_lineage_explorer.tsx:77` | |
| activity | databases | `:410` | `ApActivityDatabases` `area_activity.tsx:238` | |
| activity | schemas (no own ids) | `:412` | `ApActivitySchemas` `area_activity.tsx:316` | |
| activity | tables | `:413` | `ApActivityTables` `area_activity.tsx:440` | |
| activity | lastactive | `:414` | `ApActivityLastActive` `area_activity.tsx:1233` | |
| accesslog | log | `ACCESSLOG_SUBTABS` | `ApActivityAccessLog` `access_log_page.tsx` | its own tab: left panel (Overview with Look into first `/api/access/flags`, One object by type incl. Streamlit apps with owner and who can grant, One user or role), UTC-offset slider; old `activity/accesslog` links redirect (`App.tsx` `applyOldKeyRedirects`) |
| activity | users | `:415` | `ApActivityUsers` `area_activity.tsx:866` | |
| activity | objects | `:416` | `ApActivityObjects` `area_activity.tsx:1015` | |
| sharing (Sharing & org) | shares | `:423` | `ApSharingShares` `area_governance.tsx:1271` | |
| sharing | accounts (org) | `:428` | `ApSharingAccounts` `area_governance.tsx:1387` | |
| sharing | spend (org) | `:433` | `ApSharingSpend` `area_governance.tsx:1497` | |
| sharing | replication | `:442` | `ApSharingReplication` `area_governance.tsx:1596` | |
| storage | growth | `:451` | `ApStorageGrowth` `area_ai_storage.tsx:949` | |
| storage | unused | `:456` | `ApStorageUnused` `area_ai_storage.tsx:1072` | |
| storage | retention | `:461` | `ApStorageRetention` `area_ai_storage.tsx:1249` | |
| storage | backups | `:466` | `ApStorageBackups` `area_ai_storage.tsx:1425` | |
| coverage (Coverage & gaps) | sources | `:508` | `CoverageSourcesPanel` `tab_coverage.tsx:234` | `GET /api/coverage` (`tab_coverage.tsx:88-100`), finding `cost_audit_self_usage`, `sf_cost_source_freshness` |
| coverage | couldnt | `:509` | `CoverageCouldntPanel` `tab_coverage.tsx:385` | `/api/coverage` |
| coverage | limits | `:510` | `CoverageLimitsPanel` `tab_coverage.tsx:569` | `/api/coverage` |

- "+agg" comes from counting `useFindingAgg`/`useAgg` in each file (`area_compute.tsx:62`, `area_ai_storage.tsx:62-64`), not from tracing each sub-tab. The edges are marked `inferred` in `graph/extra_web.jsonl`.
- Pages with their own tiles set `ownsTiles`/`ownsLede`, so the generic tile row is skipped (`area_governance.tsx:1984`, `area_ai_storage.tsx:1516`, `area_activity.tsx:1270`, `tab_area.tsx:410-444`).

## Drawer and drill-down

```mermaid
flowchart LR
  Row[ChecksList row / tile / chart Open] -->|DrawerBus.open id, rows| Bus[(DrawerBus<br/>hash open, ocol, oval, olabel)]
  Bus --> UD[useDrawer<br/>drawer.tsx:55-57]
  UD --> CD[CheckDrawer<br/>drawer.tsx:90]
  CD -->|All rows / rows: true<br/>drawer.tsx:215| FD[FindingDetail in the full-width rows sheet]
  FD -->|outcome != ok_rows| Cards[NotAssessedCard / EmptyWindowCard / EmptyFiltersCard / ErrorCard<br/>finding_detail.tsx:688-822]
  FD -->|Download| CSV[GET /api/finding/id/rows.csv<br/>finding_detail.tsx:635-640]
```

- `ocol`/`oval` narrow the drawer to one object. Then the drawer pages through every row (`allPages`) (`web/src/components/drawer.tsx:27-30`, `92`).
- The drawer floats over the page's right side (440px at 1100px and wider; a bottom sheet below), so the page keeps its own layout (`web/src/styles/css/c_redesign.css`, `.dr`).
- Rows never render inside the drawer: "All N rows →" and "Rows →" in a checks list (`rows: true`, `web/src/components/checks_list.tsx:179`) open `FindingDetail` in a full-width sheet over the page, summary on top, the table below, CSV in its header. Back, ×, Escape or a click outside closes the sheet, then Escape closes the drawer (`web/src/components/drawer.tsx:96-102`, `214-228`).

## Issues

- `view=` is read (`nav_hash.tsx:13-17`) but `App` never writes it (`App.tsx:969-974`), and the only writer, `writeNavHash`, is unused.
