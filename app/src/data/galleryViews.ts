// Saved views and collections. A saved view stores a filter; a collection is a hand-picked list of
// up to 100 items. Studio's events keep both lists current.
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, queries } from "studio-web";
import type { StoreGalleryFilterInput, StoreView } from "studio-web/types";

import { type GalleryState, initialGallery, type View } from "./gallery";

/** Studio's limit on a collection's items (store.ValidSelection). */
export const COLLECTION_LIMIT = 100;

/** The stored filter for the gallery's current choices. */
export function storedFilter(state: GalleryState): StoreGalleryFilterInput {
  return {
    ...(state.view === "image" || state.view === "video" ? { kind: state.view } : {}),
    ...(state.view === "trash" ? { trash: true } : {}),
    ...(state.query.trim() ? { q: state.query.trim() } : {}),
    ...(state.rating !== "all" ? { verdict: state.rating } : {}),
    ...(state.newest ? {} : { sort: "oldest" }),
    ...(state.set ? { set: state.set } : {}),
    ...(state.collection ? { collection: state.collection } : {}),
  };
}

/** A saved view's filter as gallery choices; filters the gallery has no control for are dropped. */
export function stateOf(view: StoreView): GalleryState {
  const filter = (view.filters ?? {}) as StoreGalleryFilterInput;
  const kind: View = filter.kind === "image" || filter.kind === "video" ? filter.kind : "all";
  const rating = filter.verdict === "like" || filter.verdict === "dislike" ? filter.verdict : "all";
  return {
    ...initialGallery,
    ...(filter.collection ? { collection: filter.collection } : {}),
    newest: filter.sort !== "oldest",
    query: filter.q ?? "",
    rating,
    saved: view.id,
    ...(filter.set ? { set: filter.set } : {}),
    view: filter.trash ? "trash" : kind,
  };
}

/**
 * Every member of a collection, trashed ones included, since saving replaces the whole list.
 * Studio has no add or remove member route yet.
 */
export async function collectionMembers(id: string) {
  const query = { collection: id, limit: String(COLLECTION_LIMIT) };
  const [kept, trashed] = await Promise.all([
    api.request("GET /api/media", { query }),
    api.request("GET /api/media", { query: { ...query, trash: "1" } }),
  ]);
  return [...(kept.items ?? []), ...(trashed.items ?? [])].map((item) => item.id);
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
  const remove = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: "collection" | "view" }) =>
      kind === "view"
        ? api.request("DELETE /api/gallery/views/{view}", { params: { view: id } })
        : api.request("DELETE /api/gallery/collections/{collection}", {
            params: { collection: id },
          }),
  });
  return { collections, remove, saveCollection, saveView, views };
}
