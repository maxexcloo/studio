import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { StoreGalleryFilterInput } from "../api/types.gen";
// Saved views and collections: the gallery's named ways of narrowing the list.
import { queries } from "../data/core";

export const useViews = () => useQuery(() => queries.views());
export const useCollections = () => useQuery(() => queries.collections());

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
    mutationFn: ({
      collection,
      name,
      ids,
    }: {
      collection?: string;
      name?: string;
      ids: number[];
    }) =>
      collection
        ? api.request("POST /api/gallery/collections/{collection}/media", {
            params: { collection },
            body: { ids },
          })
        : api.request("POST /api/gallery/collections", { body: { name: name!, mediaIds: ids } }),
  }));
