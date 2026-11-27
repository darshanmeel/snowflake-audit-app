// web/src/screens/merge_parts.tsx -- at most eight sub-tabs a page: thin neighbours share one. Nothing is left out, and a link to an old
// sub-tab opens the one that has it now.
import React from "react";
import type { Screen, ScreenPart, ScreenProps } from "./registry";

export const MOST_PARTS = 8;
/** True under the first of joined parts: its headline is drawn in the page, not in the band. */
export const InJoin = React.createContext(false);

/** topic -> [label, the keys it joins]; the first key stays the sub-tab's own. */
export const MERGE: Record<string, [string, string[]][]> = {
  "compute-queries": [["How long they ran", ["dur", "long"]], ["Run again, read & written", ["rep", "io"]], ["Change & kind", ["trend", "kind"]], ["Who, tool & tags", ["who", "tags"]]],
  "obj-cleanup": [["Other tables & views", ["more", "vs"]]],
  "obj-find": [["By kind & owner", ["kinds", "owner"]], ["By database & schema", ["db", "all", "sch"]]],
  "obj-storage": [["Why it grew", ["why", "months"]], ["Old versions & Fail-safe", ["hist", "fs"]], ["Rewritten & clones", ["rew", "cln"]], ["Stages & expiry", ["stages", "exp"]]],
  "compute-warehouses": [["Idle & savings", ["idle", "save"]], ["Who starts it, what raised it", ["starts", "rise"]], ["Waits & spill", ["load", "mem"]], ["Size, adaptive & settings", ["size", "set"]]],
  "compute-ai": [["By feature & model", ["feature", "model"]], ["Who", ["who", "rows"]]],
  "pipe-broken": [["Who is hit", ["chain", "queue"]], ["Tasks & why they fail", ["tasks", "errors"]]],
  "pipe-loading": [["From file to table", ["chain", "tables"]], ["Pipes & time to land", ["pipes", "time"]]],
  "fix-first": [["Ask, decide, storage", ["ask", "storage"]]],
  "compute-containers": [["Notebooks & models", ["nb", "models"]]],
  "pipe-tasks": [["Slower", ["rise", "slower"]]],
  "pipe-dynamic": [["Spend & tables", ["spend", "tables"]], ["Awake & never", ["awake", "never"]]],
  trust: [["Fresh & sources", ["fresh", "sources"]]],
  "acc-users": [["Sign-in tries", ["tries", "new"]]],
  "org-spend": [["By service", ["svc", "less"]], ["Cloud services & overage", ["cs", "ov"]]],
};

function joined(label: string, list: ScreenPart[]): ScreenPart {
  const [first, ...rest] = list;
  function View(p: ScreenProps) {
    return <><first.View {...p} /><InJoin.Provider value={true}>{rest.map((x) => <section key={x.key} className="k-sec k-joined"><x.View {...p} /></section>)}</InJoin.Provider></>;
  }
  return { key: first.key, label, View, roles: first.roles, was: rest.map((x) => x.key), ids: list.flatMap((x) => x.ids || []) };
}
/** The screen with its thin parts joined, in the place of the first of them. */
export function joinParts(s: Screen): Screen {
  const plan = MERGE[s.topic];
  if (!plan) return s;
  const by = new Map(s.parts.map((x) => [x.key, x])), to = new Map<string, ScreenPart>(), gone = new Set<string>();
  plan.forEach(([label, keys]) => {
    const list = keys.map((k) => by.get(k)).filter((x): x is ScreenPart => !!x);
    if (list.length < 2) return;
    to.set(list[0].key, joined(label, list));
    list.slice(1).forEach((x) => gone.add(x.key));
  });
  const now = (k: string) => { const hit = [...to.values()].find((x) => (x.was || []).includes(k)); return hit ? hit.key : k; };
  return { ...s, parts: s.parts.filter((x) => !gone.has(x.key)).map((x) => to.get(x.key) || x), replaces: s.replaces && Object.fromEntries(Object.entries(s.replaces).map(([a, b]) => [a, now(b)])) };
}
