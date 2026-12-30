import { type Accessor, createMemo } from "solid-js";

import type { JSONValue, LibraryEntry } from "../../../api/types.gen";
import { dataOf } from "../../../app/library/library-data";
import { matches } from "../../../lib/lists/search";
import { byName, collate } from "../../../lib/lists/sort";
import { whole } from "../../../lib/values/format";
import { useUsage } from "../../../queries/account/admin";
import { useMe } from "../../../queries/account/settings";
import { awaiting, noop } from "../../../queries/client/client";
import { useLibraryItems } from "../../../queries/library/library";
import { useModels } from "../../../queries/models/models";
import { SPEEDS } from "../../../ui/menus/menu-items";
import type { Stat } from "../../../ui/rows/stat-table";
import { reviewMark } from "../list/review";
import { NO_FAMILY, typeOrder } from "../list/type-groups";
import { blank } from "../record/editor";
import { useLibraryModels, useSaveItem } from "../record/queries";
import {
  type Card,
  type Facet,
  FACETS,
  type Facets,
  type Filters,
  kindOf,
  type ModelSort,
  statusOf,
} from "./model-view";

/**
 * A model's record to change: its own, else a new one as its editor would make. A new one is
 * marked reviewed, as a model without a record counts as reviewed and would else leave the choosers.
 */
export const modelRecord = (
  saved: LibraryEntry | undefined,
  m: { id: string; kind: string; name: string },
): LibraryEntry =>
  saved ?? { ...blank("models"), id: m.id, name: m.name, data: { kind: m.kind }, review: true };

/** Whether a model is turned on: it is without a record, or with one that doesn't say otherwise. */
export const turnedOn = (e?: LibraryEntry) => !e || dataOf(e).enabled !== false;

/** Turns models on or off for everyone's choosers and Studio's own picks, saving those that change. */
export function useTurnModels() {
  const save = useSaveItem();
  return (records: LibraryEntry[], on: boolean) => {
    for (const e of records)
      if (turnedOn(e) !== on)
        void save
          .mutate({
            ...e,
            data: { ...(e.data as object), enabled: on ? undefined : false } as JSONValue,
          })
          .catch(noop);
  };
}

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
  const saysSo = createMemo(
    () =>
      new Set(
        (models.data ?? [])
          .filter((row) => row.namedUncensored)
          .map((row) => (row.model as unknown as Card).id),
      ),
  );
  /** Whether a model's own name says it is uncensored, which no mark takes back. */
  const namedUncensored = (id: string) => saysSo().has(id);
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
      ["Runs", whole(u.runs)],
      ["Failed", u.failed ? `${Math.round((u.failed / u.runs) * 100)}%` : undefined],
      ["Liked", u.marked ? `${Math.round((u.starred / u.marked) * 100)}%` : undefined],
    ];
  };
  const facetsOf = (m: Card): Facets => ({
    Content: uncensoredOf(m.id) ? "Uncensored" : "Censored",
    Family: named(m.id)?.familyName ?? NO_FAMILY,
    Guide: guideOf(m.id) ?? "No Guide",
    Reviewed: reviewMark(savedOf(m.id)) || "Reviewed",
    Speed: SPEEDS[named(m.id)?.capabilities.speed ?? ""] ?? "",
    Status: turnedOn(savedOf(m.id)) ? statusOf(m) : "Disabled",
  });
  const typeOf = (m: Card) => kindOf(m) ?? "Other";
  // Each pool lists once, without its members.
  const listed = createMemo(() => (models.data ?? []).map((row) => row.model as unknown as Card));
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
    listed,
    cards,
    types,
    options,
    named,
    typeOf,
    nameOf,
    savedOf,
    uncensoredOf,
    namedUncensored,
    keyOf,
    guideOf,
    usedOf,
    guides,
  };
}
