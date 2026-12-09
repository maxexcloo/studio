import { useMutation, useQuery } from "@tanstack/solid-query";
// Saved views and collections: the gallery's named ways of narrowing the list.
import type { StoreGalleryFilterInput } from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { keys } from "./keys";

export const useViews = () =>
  useQuery(() => ({ queryKey: keys.views, queryFn: () => api.request("GET /api/gallery/views") }));
export const useCollections = () =>
  useQuery(() => ({
    queryKey: keys.collections,
    queryFn: () => api.request("GET /api/gallery/collections"),
  }));

const refreshViews = () => queryClient.invalidateQueries({ queryKey: keys.views });
const refreshCollections = () => queryClient.invalidateQueries({ queryKey: keys.collections });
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
    onSuccess: refreshViews,
  }));
export const useDeleteView = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/gallery/views/{view}", { params: { view: id } }),
    onSuccess: refreshViews,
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
    onSuccess: refreshCollections,
  }));
