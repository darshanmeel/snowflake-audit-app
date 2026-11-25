// web/src/screens/thing_reach.tsx -- what a role or a user may do on which object, and who holds a role, walked through every role
// on the way (/api/access/explore, the same paths as Access > Look one up).
import React from "react";
import { fmtInt } from "../format";
import { getJson } from "../api";
import { CxBars } from "../components/cx";
import { LoadingRows, ObjectLink } from "../components/kit";
import { openProfile } from "../components/profile";
import { Gone } from "./cost_kit";
import { Rows, Section, n1 } from "./topic_kit";
import type { Col } from "./topic_kit";
import type { Src } from "./totals";
import type { ThingCtx } from "./thing_page";
import type { Row } from "../types";

const ID = "sf_acc_grant_links";
const CLASS_WORD: Record<string, string> = { read: "read", write: "change", own: "own", use: "use", admin: "manage" };
interface Reach { data: Row | null; error: string | null }
function useReach(kind: "role" | "user", c: ThingCtx): Reach {
  const [st, setSt] = React.useState<Reach>({ data: null, error: null });
  const acc = c.p.filters.accountIds, acct = acc && acc.length === 1 ? acc[0] : "";
  React.useEffect(() => {
    let live = true;
    setSt({ data: null, error: null });
    getJson("/api/access/explore", { kind, name: c.id, ...(acct ? { account_id: acct } : {}) }).then((d: any) => { if (live) setSt({ data: d, error: null }); })
      .catch((e: Error) => { if (live) setSt({ data: null, error: /404|no role|no user/.test(String(e.message)) ? "no grant of it is in this export" : String(e.message) }); });
    return () => { live = false; };
  }, [kind, c.id, acct]);
  return st;
}
const srcOfRows = (rows: Row[]): Src => ({ id: ID, loading: false, rows, data: null, disc: 0, why: null, shown: rows.length, total: rows.length, cut: false, empty: !rows.length, truncatedAt: null });
const kindWord = (on: unknown) => String(on || "object").replace(/_/g, " ").toLowerCase();

/** One row per object: every right on it, and the roles the right comes through. */
export function objectsOf(grants: Row[], self: string): Row[] {
  const by = new Map<string, Row>();
  grants.forEach((g) => {
    const key = `${g.granted_on}|${g.object}`, was = by.get(key), via = (g.direct ? [] : (g.holders || [])).filter((x: string) => x !== self);
    if (was) { was._rights.add(g.privilege); was._cls.add(g.cls); via.forEach((x: string) => was._via.add(x)); was._direct = was._direct || !!g.direct; }
    else by.set(key, { object: g.object, granted_on: g.granted_on, queries: g.queries ?? null, _rights: new Set([g.privilege]), _cls: new Set([g.cls]), _via: new Set(via), _direct: !!g.direct });
  });
  return [...by.values()].map((r) => ({ object: r.object, kind: kindWord(r.granted_on), can: [...r._cls].map((x) => CLASS_WORD[x] || x).join(", "), rights: [...r._rights].sort().join(", "), through: r._direct ? "directly" : [...r._via].sort().join(", ") || "directly", queries: r.queries }))
    .sort((a, b) => (b.queries ?? -1) - (a.queries ?? -1) || String(a.object).localeCompare(String(b.object)));
}

export function WhatItOpens({ kind, c }: { kind: "role" | "user"; c: ThingCtx }) {
  const st = useReach(kind, c);
  if (st.error) return <Gone title="What it opens is not shown" why={st.error} />;
  if (!st.data) return <LoadingRows rows={6} />;
  const rows = objectsOf(st.data.grants || [], c.id), db = new Map<string, number>(), kinds = new Map<string, number>();
  rows.forEach((r) => { kinds.set(r.kind, (kinds.get(r.kind) || 0) + 1); if (String(r.object).includes(".")) { const d = String(r.object).split(".")[0]; db.set(d, (db.get(d) || 0) + 1); } });
  const open = (r: Row) => { const k = r.kind === "database" ? "database" : r.kind === "warehouse" ? "warehouse" : r.kind === "table" || r.kind === "view" ? "table" : "object"; openProfile(c.p.goTo, k as any, String(r.object)); };
  const cols: Col[] = [
    { k: "object", label: "Object", width: "minmax(240px, 2.4fr)", value: (r) => String(r.object), render: (r) => <ObjectLink kind={r.kind === "role" || r.kind === "account" || r.kind === "integration" ? "none" : r.kind === "view" ? "view" : r.kind === "table" ? "table" : r.kind === "database" ? "database" : r.kind === "warehouse" ? "warehouse" : "object"} name={String(r.object)} id={String(r.object)} goTo={c.p.goTo} /> },
    { k: "kind", label: "Kind" }, { k: "can", label: "It may" }, { k: "rights", label: "Rights", width: "minmax(150px, 1.4fr)", help: "The privileges granted." },
    { k: "through", label: "Through", width: "minmax(150px, 1.2fr)", help: "The roles the right comes from; directly: granted to it." }, { k: "queries", label: "Queries on it", help: "Queries of everyone on the object in the last 30 days; empty when not recorded." },
  ];
  const top = [...db].sort((a, b) => b[1] - a[1]);
  if (!rows.length) return <p className="k-sm k-mut k-none">It holds no right on any object in this export.</p>;
  return (
    <>
      <Section title={`It opens ${n1(rows.length, "object")}: ${[...kinds].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${fmtInt(v)} ${k}${v === 1 ? "" : "s"}`).join(", ")}${kinds.size > 4 ? " and more" : ""}`}>
        {top.length > 1 && <CxBars ariaLabel="Objects by database" layout="grid" n={6} noun="databases" items={top.map(([k, v]) => ({ key: k, label: k, value: v, valueText: n1(v, "object"), onClick: () => openProfile(c.p.goTo, "database", k) }))} />}
      </Section>
      <Section title="Every object, the most used first"><Rows p={c.p} s={srcOfRows(rows)} cols={cols} n={25} noun="objects" keyCol="object" onOpen={open} /></Section>
    </>
  );
}

export function WhoHolds({ c }: { c: ThingCtx }) {
  const st = useReach("role", c);
  if (st.error) return <Gone title="Who holds it is not shown" why={st.error} />;
  if (!st.data) return <LoadingRows rows={6} />;
  const all: Row[] = (st.data.holders || []).filter((h: Row) => !(h.kind === "role" && h.name === c.id)), users = all.filter((h) => h.kind === "user"), roles = all.filter((h) => h.kind === "role");
  const rows = all.map((h) => ({ name: h.name, kind: h.kind, through: ((h.paths && h.paths[0]) || []).slice(1, -1).filter((x: string) => x !== c.id).join(" → ") || "directly", depth: h.depth, admin: h.admin ? "yes" : "no" }));
  const cols: Col[] = [{ k: "name", label: "Who", width: "minmax(200px, 2fr)", value: (r) => String(r.name), render: (r) => <ObjectLink kind={String(r.kind)} name={String(r.name)} id={String(r.name)} goTo={c.p.goTo} /> }, { k: "kind", label: "Kind" }, { k: "through", label: "Through", width: "minmax(200px, 2fr)" }, { k: "admin", label: "By an admin role" }];
  return <Section title={all.length ? `${n1(users.length, "user")} and ${n1(roles.length, "role")} hold it, directly or through a role` : "Nobody holds it"}>{rows.length > 0 && <Rows p={c.p} s={srcOfRows(rows)} cols={cols} n={25} noun="holders" keyCol="name" onOpen={(r) => openProfile(c.p.goTo, r.kind as any, String(r.name))} />}</Section>;
}
