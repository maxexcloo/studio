// Saved views: the gallery's filters kept under a name.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { StoreGalleryFilterInput } from "../../../api/types.gen";
import { queries } from "../../../data/cache/queries";

export const useViews = () => useQuery(() => queries.views());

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
