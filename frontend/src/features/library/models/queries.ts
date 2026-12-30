// What only the model list asks: duplicates and merging them, and what Radiance keeps loaded.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import { libraryQueries } from "../../../data/library/library";
import { libraryKeys } from "../../../data/library/library-keys";
import { queryClient } from "../../../queries/client/client";
import { refresh } from "../../../queries/library/library";

export const useDuplicates = (kind: () => string) =>
  useQuery(() => ({ ...libraryQueries.duplicates(kind()), select: (r) => r ?? {} }));

export const useRadianceAction = () =>
  useMutation(() => ({
    mutationFn: (p: { name: string; action: "load" | "park" | "unload" | "pin" | "unpin" }) =>
      api.request("POST /api/library/radiance/models/{name}/{action}", { params: p }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.models }),
  }));

/** Folds `sources` into `target`, whose own settings win, and deletes the sources. */
export const useMerge = () =>
  useMutation(() => ({
    mutationFn: (p: {
      kind: string;
      target: { id: string; version: number };
      sources: { id: string; version: number }[];
    }) =>
      api.request("POST /api/library/merge/{kind}", {
        params: { kind: p.kind },
        body: { target: p.target, sources: p.sources },
      }),
    onSuccess: refresh,
  }));
