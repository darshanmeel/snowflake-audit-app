# UI navigation flow

How a reader moves from first load through Overview and an area's sub-tabs to the check drawer and the Guide. For each screen: the component (`path:line`) and the API endpoints it calls.

## Screen flow

```mermaid
flowchart TD
  L[Load page] --> S{GET /api/status<br/>App.tsx:889-891}
  S -->|null, loading| Dots["…" App.tsx:1068-1077]
  S -->|settings_invalid / no_database / build_incomplete| FR[FirstRunScreen<br/>first_run.tsx:132-146]
  FR -->|"How this app works ->"| G0[GuideTab, no shell<br/>App.tsx:1053-1064]
  S -->|ready| M[GET /api/meta + /api/accounts<br/>App.tsx:895-910]
  M --> F[GET /api/findings<br/>App.tsx:942-953]
  F --> H{role home<br/>App.tsx:126-128}
  H -->|cfo| MON[Money<br/>tab_money.tsx:333]
  H -->|cto| CTO[CtoOverview<br/>tab_overview.tsx:226]
  H -->|data_engineer| DE[DeOverview<br/>tab_overview_de.tsx:33]
  H -->|finops / governance| OV[AreaPage overview -> OverviewContent<br/>tab_overview.tsx:421-423]
  OV & CTO & DE & MON -->|rail item / tile / chip<br/>goTo App.tsx:1019-1026| AREA[AreaPage area<br/>primitives.tsx:642-802]
  AREA -->|rail sub-tab, or SubTabs on phone/print<br/>App.tsx:560-589, primitives.tsx:662-665| SUB[sub-tab Content + ChecksList]
  SUB -->|Open check / row<br/>DrawerBus.open| DRW[CheckDrawer<br/>drawer.tsx:89]
  DRW -->|FindingDetail, CSV| CSV[GET /api/finding/id/rows.csv]
  SUB -->|"?" GuideHelp<br/>guide_links.tsx:40-45| GC[Guide check page focus=id]
  AREA -->|"How it's worked out ->"<br/>PageFooter primitives.tsx:530-542| GA[Guide tab page focus=how-area-key]
  SUB -->|task name Ref| TP[TaskPanel<br/>task_panel.tsx:399]
```

- Initial nav: the hash, after old-key redirects and the role clamp. With no hash it is the role's home (`web/src/App.tsx:827-832`).
- Rail click → `setNav({tab, subtab})`, with focus cleared (`web/src/App.tsx:1035`). A sub-tab click keeps the tab and clears focus (`web/src/App.tsx:1036`).
- A cross-area jump (`onExternalJump`) looks up the check's home in `QUERY_HOME`. Unknown ids fall back to All findings (`web/src/App.tsx:1028-1033`, `web/src/components/tab_registry.tsx:574-588`).
- A focused check opens the drawer. Closing it clears `focus` (`web/src/components/primitives.tsx:711-715`). Changing area or sub-tab closes the drawer (`primitives.tsx:704-709`).
- AreaPage opens on the hash sub-tab when it is visible, else on the first visible sub-tab (`web/src/components/primitives.tsx:659-661`).
- An area whose checks sit on two or more sub-tabs gets a **Summary** sub-tab first (`web/src/components/tab_registry.tsx:509-512`), so it opens there: `AreaSummary` draws one card per sub-tab with its critical and warning counts (the same tally as the badges) and its worst three flagged checks, each opening that check on its sub-tab (`web/src/components/area_summary.tsx:26-108`, registered at `web/src/tabs/tab_area.tsx:495`). Waste, Coverage and Access log have no Summary.
- Org sub-tabs (`org: true`) are hidden when none of their checks ran (`web/src/components/tab_registry.tsx:557-569`).

## Shell (every ready screen)

| Element | Component | Endpoints |
|---|---|---|
| Rail: brand, Lens, grouped pages with one count each, theme | `Rail` `App.tsx:626-644`, `SideNav` `App.tsx:591-623`, `navCountFor` `App.tsx:531-550` | (uses findings and meta) |
| Open page's sub-tabs nested under its rail entry, each with its critical count; none when the lit entry is itself a sub-tab, and never one the lens lists as its own entry. The page's own sub-tab bar then hides above 900px; print keeps only the open sub-tab | `NavSubtabs` `App.tsx:560-589`, `navSubtabKeys` `lens_nav.ts:84-95`, `subtabRowsFor` `primitives.tsx:407-419`, CSS `c_shell.css:118-120` | (uses findings) |
| Top bar: window, export status, Filters, Copy link, Save as PDF | `TopBar` `App.tsx:494-523` | `/api/meta` |
| Filters popover: attributes, tag, owner, warehouse/db/schema, accounts | `FiltersControl` `App.tsx:441-491` | `/api/tags` (`api.ts:235`), `/api/rollup` (`tag_picker.tsx:171`), `/api/warehouses`, `/api/databases` (`api.ts:227-228`) |
| Refresh | `RefreshButton` `App.tsx:280-337` | `GET /api/refresh` (polled every 3 s while running), `POST /api/refresh?days=` (`App.tsx:285-293`, `334`) |
| Settings gear (not when HOSTED) | `SettingsGearButton` `settings_panel.tsx:112` | `GET/PUT /api/settings/cost-center`, `GET/PUT /api/settings/privacy` (`api.ts:201-208`) |
| Hide the rail on a wide screen: « in the rail hides it, ☰ in the top bar brings it back; the page goes full width, the sub-tab bar shows again, and the choice is kept in localStorage `rail` | `railOpen`, `openNav` `App.tsx:801-814`, button `App.tsx:635`, CSS `c_shell.css:127-132` | (none) |
| Phone drawer below ~900px | `SideNavDrawer` `App.tsx:648-686` | same as above |
| Tag banner (Cost) | `TagScopeBanner` `tag_picker.tsx:256` | - |
| Task panel | `TaskPanelOverlay` `task_panel.tsx:399` | `/api/finding/{id}?job_id=` |
| Names | `useDims` `hooks.tsx:229-244`, `names.tsx:1-14` | `/api/dims`, `/api/accounts`, `/api/meta` |

All area content calls `GET /api/finding/{query_id}` (via `useFindingData`, `hooks.tsx:89-118`) and/or `GET /api/finding/{query_id}/aggregate` (via `useFindingAgg`, `hooks.tsx:131-158`). The drawer adds `rows.csv` (`api.ts:162-192`).

## Pages without sub-tabs, or with bespoke routes

| Tab (hash `tab=`) | Shown when | Component | Endpoints / checks read |
|---|---|---|---|
| `overview`, finops | role finops | `AreaPage` → `FinopsOverviewContent` `tab_landing.tsx:49` | finding/aggregate: `cost_dollarized_by_service_day`, `cost_period_over_period`, `overview_spend_estimate`, `sf_wh_idle_minutes`, `sf_cost_resource_monitor_coverage`... (`tab_landing.tsx`); `/api/rollup` (cost center, `tab_landing.tsx:11`) |
| `overview`, governance | role governance | `AreaPage` → `GovOverviewContent` `tab_landing.tsx:299` | finding: `access_broad_grants`, `sf_sec_users_without_mfa`, `sf_gov_sensitive_columns_unprotected` (`tab_landing.tsx`) |
| `overview`, cto | role cto (not AreaPage) | `CtoOverview` `tab_overview.tsx:226-419` | aggregate `cost_dollarized_by_service_day`, `query_queuing_waits`; finding `cost_period_over_period`, `sf_task_failures` (`tab_overview.tsx:235-239`); `/api/rollup` |
| `overview`, data_engineer | role data_engineer (not AreaPage) | `DeOverview` `tab_overview_de.tsx:33` | finding/aggregate: `sf_task_failures`, `sf_task_duration_regression`, `query_queuing_waits`, `overview_daily_credits_trend`, `query_top_by_cost`, `sf_wh_state_daily` (`tab_overview_de.tsx`, `de_blocks.tsx`) |
| `money` | CFO home; linkable from any lens | `MoneyTab` `tab_money.tsx:333` | finding/aggregate: `cost_dollarized_by_service_day`, `cost_monthly_actuals`, `sf_cost_month_end_forecast`, `sf_cost_contract_balance_burn`, `sf_cost_invoice_vs_metered`... ; `/api/rollup` |
| `actions` ("Fix these first" / CFO "What to do") | all lenses | `AreaPage` → `ActionsPanel` `tab_actions.tsx:638`, registered `tab_actions.tsx:855` | aggregate `cost_dollarized_by_service_day` (`tab_actions.tsx:646`), finding `sf_cost_contract_balance_burn`; `/api/rollup` (`useActions` `tab_actions.tsx:308`). |
| `findings` (All findings) | all lenses | `AreaPage` → `AllFindingsPanel` `tab_findings.tsx:133`, registered `:277` | none of its own: reads `allFindingsIndex` |
| `tags` | finops, cto | `TagsRoute` `App.tsx:772-788` → `TagsPage` `tab_tags.tsx:285` | `GET /api/tags/compliance`, `GET/PUT /api/settings/required-tags` (`api.ts:230-233`) |
| `guide` (How it works) | all lenses; also before ready | `GuideTab` `guide.tsx:2797-2843` | `GET /api/guide` (`guide.tsx:2803`), `GET /api/guide/sql/{id}` when the SQL is opened (`guide.tsx:2455`); the same route behind every sub-tab's and drawer's Run in Snowflake (`run_in_snowflake.tsx:46-58`, with the page's window) |

### Guide routing (`focus=`)

| `focus` | Page | Evidence |
|---|---|---|
| `how-area-<key>` | tab page | `guide.tsx:2828-2830`, `guide_links.tsx:35-37` |
| `how-troubleshooting`, `how-glossary`, `how-checks` | fixed pages | `guide.tsx:2831-2833` |
| `how-<slug>` in `GUIDE_SECTIONS` | topic page | `guide.tsx:2834-2836` |
| `<query_id>` | check page | `guide.tsx:2837-2840` |
| none | Guide home | `guide.tsx:2842` |

## Area tabs and sub-tabs

Every row: the sub-tab is registered by `registerAreaContent` (`tab_area.tsx:459-494`) → `AreaSubtabContent` (`tab_area.tsx:391-454`). That renders the page component below (from `COMPUTE_PAGES` `area_compute.tsx:2076-2079` or `AREA_CHART_PAGES` `area_pages.tsx:98-107`), then `ChecksList` (`primitives.tsx:785`). Sub-tab ownership is in `tab_registry.tsx` at the line given. Endpoints: always `GET /api/finding/{id}`. "+agg" means the page also uses `/aggregate`.

| Area (`tab=`) | Sub-tab (`subtab=`) | Registry line | Page component | Extra endpoints |
|---|---|---|---|---|
| cost (Cost) | trend | `tab_registry.tsx:55` | `CostTrendContent` `tab_cost.tsx:686` (own registration `:890`) | +agg, `/api/rollup` |
| cost | service | `:72` | `ApCostByService` `ap_cost.tsx:125` | +agg |
| cost | who | `:77` | `ApCostWho` `ap_cost.tsx:283` | |
| cost | chargeback | `:82` | `ApCostChargeback` `ap_cost.tsx:557` | `/api/rollup` (inferred; `ap_cost.tsx` uses rollup) |
| cost | before (no own ids) | `:92` | `ApCostBeforeAfter` `cost_before_after.tsx:180` | +agg |
| cost | contract | `:97` | `ApCostContract` `ap_cost.tsx:693` | |
| cost | budgets | `:102` | `ApCostBudgets` `ap_cost.tsx:879` | |
| waste (Waste & savings) | priced | `:489` | `WastePricedContent` `tab_waste.tsx:185` | +agg |
| waste | unpriced | `:490` | `WasteUnpricedContent` `tab_waste.tsx:366` | +agg |
| waste | method | `:491` | `WasteMethodContent` `tab_waste.tsx:482` | |
| warehouses | idle | `:173` | `WhIdle` `area_compute.tsx:210` | +agg |
| warehouses | sizing | `:178` | `WhSizing` `area_compute.tsx:711` | +agg |
| warehouses | load | `:183` | `WhLoad` `area_compute.tsx:931` | +agg |
| serverless | feature | `:192` | `PlServerlessFeature` `area_pipelines.tsx:1292` | |
| serverless | clustering | `:197` | `PlServerlessClustering` `area_pipelines.tsx:1432` | |
| serverless | mvso | `:202` | `PlServerlessMvso` `area_pipelines.tsx:1537` | |
| queries | heavy | `:211` | `QHeavy` `area_compute.tsx:1320` | +agg |
| queries | efficiency | `:216` | `QEfficiency` `area_compute.tsx:1429` | +agg |
| queries | failures | `:225` | `QFailures` `area_compute.tsx:1611` | +agg |
| queries | waiting | `:230` | `QWaiting` `area_compute.tsx:1802` | +agg |
| queries | team | `:236` | `QTeam` `area_compute.tsx:1960` + `QueryTagRollup` `tab_area.tsx:467-469` | `/api/rollup`, `/api/rollup/keys` |
| queries | trend (refIds only) | `:241` | `QTrend` `query_trend.tsx:81` | +agg |
| tasks | failures | `:250` | `PlTasksFailures` `area_pipelines.tsx:195` | +agg |
| tasks | cost | `:255` | `PlTasksCost` `area_pipelines.tsx:352` | |
| tasks | hygiene | `:260` | `PlTasksHygiene` `area_pipelines.tsx:581` | |
| tasks | dynamic | `:265` | `PlTasksDynamic` `area_pipelines.tsx:708` | |
| loading | pipes | `:274` | `PlLoadingPipes` `area_pipelines.tsx:906` | |
| loading | copy | `:279` | `PlLoadingCopy` `area_pipelines.tsx:1071` | |
| ai (AI & apps) | cortex | `:288` | `ApAiCortex` `area_ai_storage.tsx:343` | +agg |
| ai | apps | `:298` | `ApAiApps` `area_ai_storage.tsx:567` | |
| ai | serving | `:307` | `ApAiServing` `area_ai_storage.tsx:724` | |
| access | roles | `:316` | `ApAccessRoles` `area_governance.tsx:180` | |
| access | users | `:326` | `ApAccessUsers` `area_governance.tsx:374` | |
| access | perimeter | `:336` | `ApAccessPerimeter` `area_governance.tsx:490` | |
| access | explorer | `:347` | `ApAccessExplorer` `area_access_explorer.tsx:439` | `GET /api/access/names` (`:451`), `GET /api/access/explore` (`:460`) |
| audit | admins | `:356` | `ApAuditAdmins` `area_governance.tsx:577` | |
| audit | changes | `:361` | `ApAuditChanges` `area_governance.tsx:739` | |
| pii (PII & policies) | sensitive | `:370` | `ApPiiSensitive` `area_governance.tsx:836` | |
| pii | policies | `:375` | `ApPiiPolicies` `area_governance.tsx:928` | |
| pii | reads | `:380` | `ApPiiReads` `area_governance.tsx:1042` | |
| pii | tags | `:373` | `ApPiiTags` `area_access_log.tsx:19` | tag value → objects, who can read, who did |
| pii | quality | `:385` | `ApPiiQuality` `area_governance.tsx:1127` | |
| lineage | dependencies | `:394` | `ApLineageDeps` `area_governance.tsx:1203` | |
| lineage | explorer | `:399` | `ApLineageExplorer` `area_lineage_explorer.tsx:77` | |
| activity | databases | `:410` | `ApActivityDatabases` `area_activity.tsx:78` | |
| activity | schemas (no own ids) | `:412` | `ApActivitySchemas` `area_activity.tsx:152` | |
| activity | tables | `:413` | `ApActivityTables` `area_activity.tsx:263` | |
| activity | lastactive | `:414` | `ApActivityLastActive` `area_activity.tsx:990` | |
| accesslog | log | `ACCESSLOG_SUBTABS` | `ApActivityAccessLog` `access_log_page.tsx` | its own tab: left panel (Overview with Look into first `/api/access/flags`, One object by type incl. Streamlit apps with owner and who can grant, One user or role), UTC-offset slider; old `activity/accesslog` links redirect (`App.tsx` `applyOldKeyRedirects`) |
| activity | users | `:415` | `ApActivityUsers` `area_activity.tsx:623` | |
| activity | objects | `:416` | `ApActivityObjects` `area_activity.tsx:772` | |
| sharing (Sharing & org) | shares | `:423` | `ApSharingShares` `area_governance.tsx:1268` | |
| sharing | accounts (org) | `:428` | `ApSharingAccounts` `area_governance.tsx:1384` | |
| sharing | spend (org) | `:433` | `ApSharingSpend` `area_governance.tsx:1494` | |
| sharing | replication | `:442` | `ApSharingReplication` `area_governance.tsx:1593` | |
| storage | growth | `:451` | `ApStorageGrowth` `area_ai_storage.tsx:908` | |
| storage | unused | `:456` | `ApStorageUnused` `area_ai_storage.tsx:1015` | |
| storage | retention | `:461` | `ApStorageRetention` `area_ai_storage.tsx:1160` | |
| storage | backups | `:466` | `ApStorageBackups` `area_ai_storage.tsx:1308` | |
| coverage (Coverage & gaps) | sources | `:508` | `CoverageSourcesPanel` `tab_coverage.tsx:233` | `GET /api/coverage` (`tab_coverage.tsx:87-99`), finding `cost_audit_self_usage`, `sf_cost_source_freshness` |
| coverage | couldnt | `:509` | `CoverageCouldntPanel` `tab_coverage.tsx:384` | `/api/coverage` |
| coverage | limits | `:510` | `CoverageLimitsPanel` `tab_coverage.tsx:555` | `/api/coverage` |

- "+agg" comes from counting `useFindingAgg`/`useAgg` in each file (`area_compute.tsx:60`, `area_ai_storage.tsx:59-61`), not from tracing each sub-tab. The edges are marked `inferred` in `graph/extra_web.jsonl`.
- Pages with their own tiles set `ownsTiles`/`ownsLede`, so the generic tile row is skipped (`area_governance.tsx:1981`, `area_ai_storage.tsx:1399`, `area_activity.tsx:1027`, `tab_area.tsx:403-437`).

## Drawer and drill-down

```mermaid
flowchart LR
  Row[ChecksList row / tile / chart Open] -->|DrawerBus.open id, rows| Bus[(DrawerBus<br/>hash open, ocol, oval, olabel)]
  Bus --> UD[useDrawer<br/>drawer.tsx:54-56]
  UD --> CD[CheckDrawer<br/>drawer.tsx:89]
  CD -->|All rows / rows: true<br/>drawer.tsx:214| FD[FindingDetail in the full-width rows sheet]
  FD -->|outcome != ok_rows| Cards[NotAssessedCard / EmptyWindowCard / EmptyFiltersCard / ErrorCard<br/>finding_detail.tsx:688-822]
  FD -->|Download| CSV[GET /api/finding/id/rows.csv<br/>finding_detail.tsx:635-640]
```

- `ocol`/`oval` narrow the drawer to one object. Then the drawer pages through every row (`allPages`) (`web/src/components/drawer.tsx:26-29`, `92`).
- The drawer floats over the page's right side (440px at 1100px and wider; a bottom sheet below), so the page keeps its own layout (`web/src/styles/css/c_redesign.css`, `.dr`).
- Rows never render inside the drawer: "All N rows →" and "Rows →" in a checks list (`rows: true`, `web/src/components/checks_list.tsx:177`) open `FindingDetail` in a full-width sheet over the page, summary on top, the table below, CSV in its header. Back, ×, Escape or a click outside closes the sheet, then Escape closes the drawer (`web/src/components/drawer.tsx:95-101`, `214-228`).

## Issues

- `view=` is read (`nav_hash.tsx:13-17`) but `App` never writes it (`App.tsx:955-960`), and the only writer, `writeNavHash`, is unused.
