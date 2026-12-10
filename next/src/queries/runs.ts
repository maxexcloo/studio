import { useInfiniteQuery, useMutation } from "@tanstack/solid-query";
import { api } from "studio-web/client";
import { queries, type SetFilter } from "studio-web/core";

/** The Runs view's list: a run per generation, as Studio groups them. */
export const useRuns = (filter: () => SetFilter) => useInfiniteQuery(() => queries.sets(filter()));
export const useRenameRun = () =>
  useMutation(() => ({
    mutationFn: ({ id, title }: { id: number; title: string }) =>
      api.request("PUT /api/sets/{set}", { params: { set: String(id) }, body: { title } }),
  }));
