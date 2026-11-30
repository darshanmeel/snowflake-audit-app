# Role lenses

A role ("View as") picks which areas and sub-tabs the menu lists and where the app lands. It is a persona, never a permission: every role reads the same data, and a link opens any page for any role (`web/src/App.tsx:89-90`, `web/src/components/frame_nav.ts:8`).

## Role → menu → home

```mermaid
flowchart LR
  R{role<br/>hash role= > localStorage > data_engineer<br/>App.tsx:457-461} --> A[ROLE_AREA_IDS<br/>frame_nav.ts:99-104]
  A --> P[ROLE_PAGES<br/>frame_nav.ts:109-122]
  P --> M[areasForRole: the menu<br/>frame_nav.ts:246]
  R --> H[homeForRole<br/>cfo -> money, others -> overview<br/>frame_nav.ts:242]
```

- Roles: `finops`, `data_engineer`, `governance`, `cto`, `cfo` (`web/src/components/frame_nav.ts:14`). Labels come from `ROLE_LABEL` (`web/src/components/frame_nav.ts:15`), and the role menu's one-line descriptions from `ROLE_MENU` (`web/src/components/frame_nav.ts:17-20`).
- The menu is 10 areas, each with topics, and each topic with parts (sub-tabs) (`web/src/components/frame_nav.ts:1-3`).
- Stored in the hash as `role=` and in localStorage `role` (`web/src/App.tsx:93`, `web/src/App.tsx:473`). Switching role jumps to the new role's home (`web/src/App.tsx:476`).

## Areas per role (`ROLE_AREA_IDS`)

| Role | Areas |
|---|---|
| Data engineer | All |
| CTO | All, most topics as their Overview or a few sub-tabs |
| FinOps | Today, Cost, Compute, Performance, Objects, Organization, Trust |
| Governance | Today, Objects, Access, Governance, Audit, Organization, Trust |
| CFO | Today, Cost, Organization, Trust |

## Sub-tabs per role (`ROLE_PAGES`)

- A topic listed with `"*"` shows every part, and a topic listed with keys shows only those keys. An area with no topic named for the role lists everything (`web/src/components/frame_nav.ts:106-108`).
- A topic that isn't listed, inside an area where other topics are listed, shows its Overview (`main`) only (`web/src/components/frame_nav.ts:246-252`).
- FinOps: Queries, Storage, Cost per object and Clean up in full. Governance: Lineage, Activity and Shares in full. CTO and CFO: mostly `main`, with a few named sub-tabs (`web/src/components/frame_nav.ts:110-121`).

## Links

- `pageForLink` turns any saved `(tab, subtab)` link into its page for the role. Old tab and sub-tab keys go through `OLD_TAB_REDIRECTS` / `OLD_SUBTAB_REDIRECTS`. Topics that joined another topic go through `MOVED_TOPICS`; for example, `obj-databases` opens `obj-find` (`web/src/components/frame_nav.ts:196`, `web/src/components/frame_nav.ts:177`).
- `placeOf` gives the area, topic and part of a page, and whether the role's menu hides it (`web/src/components/frame_nav.ts:220`).
- `roleAreasFor` filters Actions and All findings to the role's areas (`web/src/components/frame_nav.ts:253`).

## Tests (`web/src/test/roles.test.ts`)

| Rule | Test |
|---|---|
| 10 areas; each role its own | `web/src/test/roles.test.ts:15` |
| CTO: an overview of every area, no object lists | `web/src/test/roles.test.ts:25` |
| Every registry sub-tab has exactly one place | `web/src/test/roles.test.ts:43` |
| A sub-tab no topic lists still opens beside its area's pages | `web/src/test/roles.test.ts:50` |
| Actions and All findings follow the menu's areas | `web/src/test/roles.test.ts:57` |
| Every old tab and sub-tab opens its own page, for every role | `web/src/test/roles.test.ts:64` |
