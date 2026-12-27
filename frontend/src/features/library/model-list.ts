import { createMemo, type Accessor } from "solid-js";

import { matches } from "../../lib/search";
import { byName, collate } from "../../lib/sort";
import { useUsage } from "../../queries/admin";
import { awaiting } from "../../queries/client";
import { useLibraryItems, useLibraryModels } from "../../queries/library";
import { useModels } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import type { Stat } from "../../ui/stat-table";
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
import { reviewMark } from "./review";
import { NO_FAMILY, typeOrder } from "./type-groups";

const VARIANT_SUFFIX = /^(.+?)\s+\(([^)]*\d[^)]*)\)$/;
const VARIANT_ID =
  /^(.+?)-(?:bf16|fp16|fp8|fp4|i8g?|iq\d+[a-z]*|q\d+[a-z0-9_]*|fast|\d+step(?:-[a-z0-9]+)?)$/i;

/** Radiance's models as Models lists them: searched, filtered and sorted, with their facets and runs. */
export function useModelList(
  q: Accessor<string>,
  type: Accessor<string>,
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
  const flagged = createMemo(
    () =>
      new Set(
        (models.data ?? [])
          .filter((row) => row.uncensored)
          .map((row) => (row.model as unknown as Card).id),
      ),
  );
  const uncensoredOf = (id: string) => flagged().has(id);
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
    const all = new Map<
      string,
      { runs: number; failed: number; starred: number; marked: number }
    >();
    for (const u of usage.data ?? []) {
      const r = all.get(u.model) ?? { runs: 0, failed: 0, starred: 0, marked: 0 };
      all.set(u.model, {
        runs: r.runs + u.completed + u.failed,
        failed: r.failed + u.failed,
        starred: r.starred + u.starred,
        marked: r.marked + u.marked,
      });
    }
    return all;
  });
  const useOf = (id: string) => (runs().get(id)?.runs ? runs().get(id) : undefined);
  const usedOf = (id: string): Stat[] => {
    const u = useOf(id);
    if (!u) return [];
    return [
      ["Runs", u.runs.toLocaleString("en-AU")],
      ["Failed", u.failed ? `${Math.round((u.failed / u.runs) * 100)}%` : undefined],
      ["Liked", u.marked ? `${Math.round((u.starred / u.marked) * 100)}%` : undefined],
    ];
  };
  const facetsOf = (m: Card): Facets => ({
    Content: uncensoredOf(m.id) ? "Uncensored" : "Censored",
    Family: named(m.id)?.familyName ?? NO_FAMILY,
    Guide: guideOf(m.id) ?? "No Guide",
    // Only administrators review, so only they can filter on it.
    Reviewed: admin() ? reviewMark(savedOf(m.id)) || "Reviewed" : "",
    Status: statusOf(m),
  });
  const typeOf = (m: Card) => kindOf(m) ?? "Other";
  const admin = () => isAdmin(me);
  // Each pool lists once, without its members. Administrators see every such card; others one row per model they pick: not quant variants, and only models that make something.
  const listed = createMemo(() => {
    const raw = (models.data ?? []).map((row) => row.model as unknown as Card);
    if (admin()) return raw;
    const candidates = raw.filter(generates);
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
          [...new Set(listed().map((m) => facetsOf(m)[f]))].filter(Boolean).sort(collate),
        ]),
      ) as Record<Facet, string[]>,
  );
  // The types listed, for Show.
  const types = createMemo(() => [...new Set(listed().map(typeOf))].sort(typeOrder));
  const cards = createMemo(() => {
    const by = sorting.by,
      sign = sorting.descending ? -1 : 1,
      search = q(),
      chosen = filters();
    // Each row's sort keys, worked out once rather than inside the comparator.
    const rows = listed()
      .map((m) => ({ m, name: nameOf(m.id), type: typeOf(m), facets: facetsOf(m) }))
      .filter(
        (r) =>
          (!types().includes(type()) || r.type === type()) &&
          matches(
            [r.m.id, r.name, r.type, savedOf(r.m.id)?.description, ...Object.values(r.facets)].join(
              " ",
            ),
            search,
          ) &&
          FACETS.every((f) => !chosen[f] || r.facets[f] === chosen[f]),
      )
      .map((r) => ({ ...r, saved: savedOf(r.m.id) }));
    // Updated lists the newest first, as its menu offers that direction first; names break ties A–Z either way.
    const byField = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
      by === "Updated" ? (b.saved?.savedAt ?? 0) - (a.saved?.savedAt ?? 0) : byName(a, b);
    return rows.sort((a, b) => sign * byField(a, b) || byName(a, b)).map((r) => r.m);
  });
  return {
    pending: () => awaiting(models, names, records, guides, usage),
    cards,
    types,
    options,
    named,
    typeOf,
    nameOf,
    savedOf,
    uncensoredOf,
    keyOf,
    guideOf,
    usedOf,
    guides,
  };
}
