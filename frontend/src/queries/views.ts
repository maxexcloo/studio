import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type {
  HttpapiCollectionMediaFormInput,
  StoreCollection,
  StoreGalleryFilterInput,
} from "../api/types.gen";
// Saved views and collections: the gallery's named ways of narrowing the list.
import { keys, queries } from "../data/cache/queries";
import { optimistic, queryClient } from "./client";
import { requestsOf } from "./media";

export const useViews = () => useQuery(() => queries.views());
export const useCollections = () => useQuery(() => queries.collections());

/** The IDs of the collections holding every one of `ids`, asked only while there are some. */
export const useCollectionsHolding = (ids: () => number[]) =>
  useQuery(() => ({ ...queries.collectionsHolding(ids()), enabled: ids().length > 0 }));
/** Shows a collection as holding the items or not at once, until the server's answer lists it. */
export const markHolding = (ids: number[], collection: string, on: boolean) =>
  void queryClient.setQueryData<string[] | null>(
    queries.collectionsHolding(ids).queryKey,
    (list) => list && (on ? [...list, collection] : list.filter((id) => id !== collection)),
  );

export const useSaveView = () =>
  useMutation(() => ({
    mutationFn: ({
      id,
      name,
      filters,
    }: {
      id?: string;
      name: string;
      filters: StoreGalleryFilterInput;
    }) =>
      id
        ? api.request("PUT /api/gallery/views/{view}", {
            params: { view: id },
            body: { name, filters },
          })
        : api.request("POST /api/gallery/views", { body: { name, filters } }),
  }));
export const useDeleteView = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/gallery/views/{view}", { params: { view: id } }),
  }));
export const useAddToCollection = () =>
  useMutation(() => ({
    // A new collection is made, then filled, as a selection may be a query.
    mutationFn: async ({
      collection,
      name,
      media,
    }: {
      collection?: string;
      name?: string;
      media: HttpapiCollectionMediaFormInput;
    }) => {
      const into =
        collection ??
        (await api.request("POST /api/gallery/collections", { body: { name: name! } })).id;
      for (const body of requestsOf(media))
        await api.request("POST /api/gallery/collections/{collection}/media", {
          params: { collection: into },
          body,
        });
    },
  }));

/** Changes the cached collection list at once; the undo restores it. */
const changeCollections = (change: (list: StoreCollection[]) => StoreCollection[]) => {
  const previous = queryClient.getQueryData<StoreCollection[] | null>(keys.collections);
  queryClient.setQueryData<StoreCollection[] | null>(
    keys.collections,
    (list) => list && change(list),
  );
  return () => queryClient.setQueryData(keys.collections, previous);
};
export const useRenameCollection = () => {
  const rename = useMutation(() => ({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      api.request("PUT /api/gallery/collections/{collection}", {
        params: { collection: id },
        body: { name },
      }),
  }));
  return {
    mutate: optimistic(rename, ({ id, name }) =>
      changeCollections((list) => list.map((c) => (c.id === id ? { ...c, name } : c))),
    ),
  };
};
export const useDeleteCollection = () => {
  const remove = useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/gallery/collections/{collection}", {
        params: { collection: id },
      }),
  }));
  return {
    mutate: optimistic(remove, (id) =>
      changeCollections((list) => list.filter((c) => c.id !== id)),
    ),
  };
};
export const useRemoveFromCollection = () =>
  useMutation(() => ({
    mutationFn: async ({
      collection,
      media,
    }: {
      collection: string;
      media: HttpapiCollectionMediaFormInput;
    }) => {
      for (const body of requestsOf(media))
        await api.request("DELETE /api/gallery/collections/{collection}/media", {
          params: { collection },
          body,
        });
    },
  }));
