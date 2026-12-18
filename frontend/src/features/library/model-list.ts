import { createMemo, type Accessor } from "solid-js";

import { count } from "../../lib/format";
import { byName } from "../../lib/sort";
import { useUsage } from "../../queries/admin";
import { useLibraryItems, useLibraryModels } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { useMe } from "../../queries/settings";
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
import { useFilesShown } from "./parts";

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
  // A model's guide is filed under its family, or its own ID without one.
  const keyOf = (id: string) => named(id)?.family || id;
  const guideOf = (id: string) => guides.data?.find((g) => g.id === keyOf(id))?.name;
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
  const named = (id: string) => names.data?.find((m) => m.id === id);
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
  const filesShown = useFilesShown();
  // One row per model a person picks: a pool, not its members, and only models that make something.
  const listed = () =>
    (models.data ?? [])
      .filter((row) => filesShown() || (!row.member && generates(row.model as unknown as Card)))
      .map((row) => row.model as unknown as Card);
  const options = createMemo(
    () =>
      Object.fromEntries(
        FACETS.map((f) => [f, [...new Set(listed().map((m) => facetsOf(m)[f]))].sort()]),
      ) as Record<Facet, string[]>,
  );
  const cards = createMemo(() => {
    const by = sorting.by,
      sign = sorting.descending ? -1 : 1,
      search = q().trim().toLowerCase(),
      chosen = filters();
    // Each row's sort keys, worked out once rather than inside the comparator.
    const rows = listed()
      .map((m) => ({ m, name: modelName(names.data, m.id), facets: facetsOf(m) }))
      .filter(
        (r) =>
          [
            r.m.id,
            r.name,
            records.data?.find((e) => e.id === r.m.id)?.description,
            ...Object.values(r.facets),
          ]
            .join(" ")
            .toLowerCase()
            .includes(search) && FACETS.every((f) => !chosen[f] || r.facets[f] === chosen[f]),
      )
      .map((r) => ({ ...r, runs: useOf(r.m.id)?.runs ?? 0 }));
    const byField = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
      by === "Runs"
        ? a.runs - b.runs
        : by === "Name"
          ? 0
          : a.facets[by].localeCompare(b.facets[by]);
    return rows.sort((a, b) => sign * (byField(a, b) || byName(a, b))).map((r) => r.m);
  });
  return { cards, options, named, keyOf, guideOf, usedOf, names, guides, records };
}
