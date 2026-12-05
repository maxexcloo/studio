// Saved views and collections. A saved view stores a filter; a collection is a hand-picked list of
// up to 100 items. Studio's events keep both lists current.
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, queries } from "studio-web";
import type { StoreGalleryFilterInput, StoreView } from "studio-web/types";

import { type GalleryState, initialGallery, type Sort, type View } from "@/state/gallery";

const VIEW_FILTERS: Partial<Record<View, StoreGalleryFilterInput>> = {
  comparisons: { comparison: "compared" },
  image: { kind: "image" },
  review: { review: "pending" },
  trash: { trash: true },
  uploads: { source: "upload" },
  video: { kind: "video" },
};

const SORTS: Sort[] = ["disliked", "liked", "oldest", "random", "variety"];
const list = (values: string[]) => (values.length ? values : undefined);

/** The stored filter for the gallery's current choices; the date scrubber's place is not kept. */
export function storedFilter(state: GalleryState): StoreGalleryFilterInput {
  const filter: StoreGalleryFilterInput = {
    ...VIEW_FILTERS[state.view],
    aspects: list(state.aspects),
    loras: list(state.loras),
    models: list(state.models),
    origins: list(state.origins),
    sizes: list(state.sizes),
    tags: list(state.tags),
  };
  if (state.collection) filter.collection = state.collection;
  if (state.comparison && state.view !== "comparisons") filter.comparison = state.comparison;
  if (state.favourite) filter.favourite = true;
  if (state.originals) filter.originals = true;
  if (state.unviewed) filter.viewed = false;
  if (state.query.trim()) filter.q = state.query.trim();
  if (state.rating !== "all") filter.verdict = state.rating;
  if (state.sort !== "newest") filter.sort = state.sort;
  if (state.set) filter.set = state.set;
  return Object.fromEntries(
    Object.entries(filter).filter(([, value]) => value !== undefined),
  ) as StoreGalleryFilterInput;
}

function viewOf(filter: StoreGalleryFilterInput): View {
  if (filter.trash) return "trash";
  if (filter.source === "upload") return "uploads";
  if (filter.review === "pending") return "review";
  if (filter.kind === "image" || filter.kind === "video") return filter.kind;
  return filter.comparison === "compared" ? "comparisons" : "all";
}

/** A saved view's filter as gallery choices. */
export function stateOf(view: StoreView): GalleryState {
  const filter = (view.filters ?? {}) as StoreGalleryFilterInput;
  const shown = viewOf(filter);
  const comparison = filter.comparison === "compared" || filter.comparison === "standalone";
  return {
    ...initialGallery,
    aspects: filter.aspects ?? [],
    ...(filter.collection ? { collection: filter.collection } : {}),
    ...(comparison && shown !== "comparisons"
      ? { comparison: filter.comparison as "compared" | "standalone" }
      : {}),
    favourite: filter.favourite === true,
    loras: filter.loras ?? [],
    models: filter.models ?? [],
    origins: filter.origins ?? [],
    originals: filter.originals === true,
    query: filter.q ?? "",
    rating: filter.verdict === "like" || filter.verdict === "dislike" ? filter.verdict : "all",
    saved: view.id,
    ...(filter.set ? { set: filter.set } : {}),
    sizes: filter.sizes ?? [],
    sort: SORTS.find((sort) => sort === filter.sort) ?? "newest",
    tags: filter.tags ?? [],
    unviewed: filter.viewed === false,
    view: shown,
  };
}

export type CollectionSave = { id?: string; mediaIds?: number[]; name: string };

export function useGalleryLists() {
  const views = useQuery(queries.views()).data ?? [];
  const collections = useQuery(queries.collections()).data ?? [];
  const saveView = useMutation({
    mutationFn: ({
      filters,
      id,
      name,
    }: {
      filters: StoreGalleryFilterInput;
      id?: string;
      name: string;
    }) =>
      id
        ? api.request("PUT /api/gallery/views/{view}", {
            body: { filters, name },
            params: { view: id },
          })
        : api.request("POST /api/gallery/views", { body: { filters, name } }),
  });
  const saveCollection = useMutation({
    mutationFn: ({ id, mediaIds, name }: CollectionSave) =>
      id
        ? api.request("PUT /api/gallery/collections/{collection}", {
            body: { ...(mediaIds ? { mediaIds } : {}), name },
            params: { collection: id },
          })
        : api.request("POST /api/gallery/collections", {
            body: { mediaIds: mediaIds ?? [], name },
          }),
  });
  /** Studio adds members atomically and refuses past the collection's limit. */
  const addMembers = useMutation({
    mutationFn: ({ id, ids }: { id: string; ids: number[] }) =>
      api.request("POST /api/gallery/collections/{collection}/media", {
        body: { ids },
        params: { collection: id },
      }),
  });
  const remove = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: "collection" | "view" }) =>
      kind === "view"
        ? api.request("DELETE /api/gallery/views/{view}", { params: { view: id } })
        : api.request("DELETE /api/gallery/collections/{collection}", {
            params: { collection: id },
          }),
  });
  return { addMembers, collections, remove, saveCollection, saveView, views };
}
