// Saved views and collections in Gallery's view select. A saved view stores a filter; a collection
// is a hand-picked list of up to 100 items. Saved and deleted events keep both lists current.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, queries, useStudioEvent } from "studio-web";
import type { StoreGalleryFilterInput, StoreView } from "studio-web/types";

import { confirm, notify, prompt } from "@/ui/feedback";
import type { Action } from "@/ui/types";

import { type GalleryState, initialGallery, type View } from "./gallery";

const COLLECTIONS = ["collections"] as const;
/** Studio's limit on a collection's items (store.ValidSelection). */
const COLLECTION_LIMIT = 100;

/** The stored filter for the gallery's current choices. */
function storedFilter(state: GalleryState): StoreGalleryFilterInput {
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
function stateOf(view: StoreView): GalleryState {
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

export function useGalleryViews(state: GalleryState, change: (next: GalleryState) => void) {
  const client = useQueryClient();
  const views = useQuery(queries.views()).data ?? [];
  const collections =
    useQuery({
      queryFn: ({ signal }) => api.request("GET /api/gallery/collections", { signal }),
      queryKey: COLLECTIONS,
    }).data ?? [];
  const refresh = () => void client.invalidateQueries({ queryKey: COLLECTIONS });
  useStudioEvent("gallery.collection.saved", refresh);
  useStudioEvent("gallery.collection.deleted", refresh);
  const failed = (error: Error) => notify(error.message, "warning");
  const saveView = useMutation({
    mutationFn: ({ id, name }: { id?: string; name: string }) =>
      id
        ? api.request("PUT /api/gallery/views/{view}", {
            body: { filters: storedFilter(state), name },
            params: { view: id },
          })
        : api.request("POST /api/gallery/views", { body: { filters: storedFilter(state), name } }),
    onError: failed,
    onSuccess: (view) => change({ ...state, saved: view.id }),
  });
  const saveCollection = useMutation({
    mutationFn: ({ id, mediaIds, name }: { id?: string; mediaIds?: number[]; name: string }) =>
      id
        ? api.request("PUT /api/gallery/collections/{collection}", {
            body: { ...(mediaIds ? { mediaIds } : {}), name },
            params: { collection: id },
          })
        : api.request("POST /api/gallery/collections", {
            body: { mediaIds: mediaIds ?? [], name },
          }),
    onError: failed,
    onSuccess: refresh,
  });
  const deleteMutation = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: "collection" | "view" }) =>
      kind === "view"
        ? api.request("DELETE /api/gallery/views/{view}", { params: { view: id } })
        : api.request("DELETE /api/gallery/collections/{collection}", {
            params: { collection: id },
          }),
    onError: failed,
    onSuccess: () => {
      refresh();
      change(initialGallery);
    },
  });

  const savedView = views.find((view) => view.id === state.saved);
  const collection = collections.find((each) => each.id === state.collection);
  const value = savedView
    ? `view:${savedView.id}`
    : collection && !state.saved
      ? `collection:${collection.id}`
      : state.view;

  const options = [
    ...views.map((view) => ({
      icon: "filter" as const,
      label: view.name,
      value: `view:${view.id}`,
    })),
    ...collections.map((each) => ({
      icon: "bookmark" as const,
      label: `${each.name} (${each.count})`,
      value: `collection:${each.id}`,
    })),
  ];

  /** Handles a saved view or collection choice; false for the built-in views. */
  const choose = (choice: string) => {
    const [kind, id] = choice.split(":");
    const view = kind === "view" && views.find((each) => each.id === id);
    if (view) change(stateOf(view));
    else if (kind === "collection" && id) change({ ...initialGallery, collection: id });
    else return false;
    return true;
  };

  const rename = async (kind: "collection" | "view", id: string, current: string) => {
    const name = await prompt({ confirm: "Rename", title: "Rename", value: current });
    if (!name || name === current) return;
    if (kind === "view") saveView.mutate({ id, name });
    else saveCollection.mutate({ id, name });
  };
  const remove = async (kind: "collection" | "view", id: string, name: string) => {
    const title = kind === "view" ? "Delete View" : "Delete Collection";
    const message = kind === "view" ? name : `${name}. Its media stays in the gallery.`;
    if (await confirm({ confirm: "Delete", message, title })) deleteMutation.mutate({ id, kind });
  };

  const current = savedView
    ? { id: savedView.id, kind: "view" as const, name: savedView.name }
    : collection
      ? { id: collection.id, kind: "collection" as const, name: collection.name }
      : undefined;
  const viewActions: Action[] = [
    {
      icon: "add",
      key: "save-view",
      onPress: async () => {
        const name = await prompt({ confirm: "Save", title: "Save View", placeholder: "Name" });
        if (name) saveView.mutate({ name });
      },
      title: "Save View",
    },
    {
      icon: "bookmark",
      key: "new-collection",
      onPress: async () => {
        const title = "New Collection";
        const name = await prompt({ confirm: "Create", placeholder: "Name", title });
        if (name) saveCollection.mutate({ name });
      },
      title: "New Collection",
    },
    ...(current
      ? [
          {
            icon: "edit" as const,
            key: "rename",
            onPress: () => void rename(current.kind, current.id, current.name),
            title: `Rename ${current.name}`,
          },
          {
            destructive: true,
            icon: "trash" as const,
            key: "delete-view",
            onPress: () => void remove(current.kind, current.id, current.name),
            title: `Delete ${current.name}`,
          },
        ]
      : []),
  ];

  /** Adds media to a collection named by the user, creating it when no collection has that name. */
  const addToCollection = async (ids: number[], then: () => void) => {
    const name = await prompt({
      confirm: "Add",
      message: collections.length ? `Existing: ${collections.map((c) => c.name).join(", ")}` : "",
      placeholder: "Collection name",
      title: "Add to Collection",
    });
    if (!name) return;
    const target = collections.find((each) => each.name.toLowerCase() === name.toLowerCase());
    let members: number[] = [];
    if (target) {
      const page = await api.request("GET /api/media", {
        query: { collection: target.id, limit: String(COLLECTION_LIMIT) },
      });
      members = (page.items ?? []).map((item) => item.id);
    }
    const mediaIds = [...new Set([...members, ...ids])];
    if (mediaIds.length > COLLECTION_LIMIT)
      return notify(`A collection holds at most ${COLLECTION_LIMIT} items`, "warning");
    saveCollection.mutate({ id: target?.id, mediaIds, name: target?.name ?? name });
    then();
  };

  return { addToCollection, choose, options, value, viewActions };
}
