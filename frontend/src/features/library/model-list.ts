import { createMemo, type Accessor } from "solid-js";

import { count } from "../../lib/format";
import { byName } from "../../lib/sort";
import { useUsage } from "../../queries/admin";
import { useLibraryItems, useLibraryModels } from "../../queries/library";
import { useModels } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import {
  FACETS,
  generates,
  kindOf,
  statusOf,
  type Card,
  type Facet,
  type Facets,
  type Filters,
  type ModelSort,
} from "./model-view";

const VARIANT_SUFFIX = /^(.+?)\s+\(([^)]*\d[^)]*)\)$/;
const VARIANT_ID =
  /^(.+?)-(?:bf16|fp16|fp8|fp4|i8g?|iq\d+[a-z]*|q\d+[a-z0-9_]*|fast|\d+step(?:-[a-z0-9]+)?)$/i;

/** Radiance's models as Models lists them: searched, filtered and sorted, with their facets and runs. */
export function useModelList(
  q: Accessor<string>,
  filters: Accessor<Filters>,
  sorting: { by: ModelSort; descending: boolean },
) {
  const models = useLibraryModels();
  const names = useModels();
  const records = useLibraryItems(() => "models");
  const guides = useLibraryItems(() => "guides");
  const namedMap = createMemo(() => new Map((names.data ?? []).map((m) => [m.id, m])));
  const guideMap = createMemo(() => new Map((guides.data ?? []).map((g) => [g.id, g.name])));
  const recordMap = createMemo(() => new Map((records.data ?? []).map((r) => [r.id, r])));
  const named = (id: string) => namedMap().get(id);
  const cardNames = createMemo(
    () => new Map((models.data ?? []).map((row) => [(row.model as unknown as Card).id, row.name])),
  );
  const nameOf = (id: string) => named(id)?.name || cardNames().get(id) || id;
  const savedOf = (id: string) => recordMap().get(id);
  // A model's guide is filed under its family, or its own ID without one.
  const keyOf = (id: string) => named(id)?.family || id;
  const guideOf = (id: string) => guideMap().get(keyOf(id));
  const me = useMe();
  const usage = useUsage(
    () => 30,
    () => String(me.data?.id ?? ""),
  );
  const runs = createMemo(() => {
    const all = new Map<string, { runs: number; failed: number }>();
    for (const u of usage.data ?? []) {
      const r = all.get(u.model) ?? { runs: 0, failed: 0 };
      all.set(u.model, { runs: r.runs + u.completed + u.failed, failed: r.failed + u.failed });
    }
    return all;
  });
  const useOf = (id: string) => (runs().get(id)?.runs ? runs().get(id) : undefined);
  const usedOf = (id: string) => {
    const u = useOf(id);
    if (!u) return undefined;
    const failed = u.failed ? ` · ${Math.round((u.failed / u.runs) * 100)}% Failed` : "";
    return `${count(u.runs, "Run")}${failed}`;
  };
  const facetsOf = (m: Card): Facets => ({
    Family: named(m.id)?.familyName ?? "No Family",
    Guide: guideOf(m.id) ?? "No Guide",
    Status: statusOf(m),
    Type: kindOf(m) ?? "Other",
  });
  const admin = () => isAdmin(me);
  // Administrators see every card; others one row per model they pick: a pool, not its members or quant variants, and only models that make something.
  const listed = createMemo(() => {
    const raw = models.data ?? [];
    if (admin()) return raw.map((row) => row.model as unknown as Card);
    const hidden = new Set<string>();
    for (const row of raw) {
      const m = row.model as unknown as Card;
      if (row.member) hidden.add(m.id);
      for (const member of m.pool ?? []) hidden.add(member);
      if (m.routes_to && m.routes_to !== m.id) hidden.add(m.routes_to);
    }
    const candidates = raw
      .map((row) => row.model as unknown as Card)
      .filter((m) => !hidden.has(m.id) && generates(m));
    const baseNames = new Set(candidates.map((m) => nameOf(m.id).trim().toLowerCase()));
    const baseIds = new Set(candidates.map((m) => m.id.toLowerCase()));
    return candidates.filter((m) => {
      const nameMatch = VARIANT_SUFFIX.exec(nameOf(m.id).trim());
      if (nameMatch && baseNames.has(nameMatch[1]!.trim().toLowerCase())) return false;
      const idMatch = VARIANT_ID.exec(m.id);
      if (idMatch && baseIds.has(idMatch[1]!.toLowerCase())) return false;
      return true;
    });
  });
  const options = createMemo(
    () =>
      Object.fromEntries(
        FACETS.map((f) => [
          f,
          [...new Set(listed().map((m) => facetsOf(m)[f]))].sort((a, b) => a.localeCompare(b)),
        ]),
      ) as Record<Facet, string[]>,
  );
  const cards = createMemo(() => {
    const by = sorting.by,
      sign = sorting.descending ? -1 : 1,
      search = q().trim().toLowerCase(),
      chosen = filters();
    // Each row's sort keys, worked out once rather than inside the comparator.
    const rows = listed()
      .map((m) => ({ m, name: nameOf(m.id), facets: facetsOf(m) }))
      .filter(
        (r) =>
          [r.m.id, r.name, savedOf(r.m.id)?.description, ...Object.values(r.facets)]
            .join(" ")
            .toLowerCase()
            .includes(search) && FACETS.every((f) => !chosen[f] || r.facets[f] === chosen[f]),
      )
      .map((r) => ({ ...r, runs: useOf(r.m.id)?.runs ?? 0 }));
    // Runs list the most first, as their menu offers that direction first; names break ties A–Z either way.
    const byField = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
      by === "Runs"
        ? b.runs - a.runs
        : by === "Name"
          ? byName(a, b)
          : a.facets[by].localeCompare(b.facets[by]);
    return rows.sort((a, b) => sign * byField(a, b) || byName(a, b)).map((r) => r.m);
  });
  return { cards, options, named, nameOf, savedOf, keyOf, guideOf, usedOf, guides };
}
