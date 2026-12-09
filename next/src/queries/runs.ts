import { useInfiniteQuery, useMutation } from "@tanstack/solid-query";
import { queries, type SetFilter } from "studio-web/core";

import { api } from "../api/client";

/** The Runs view's list: a run per generation, as Studio groups them. */
export const useRuns = (filter: () => SetFilter) => useInfiniteQuery(() => queries.sets(filter()));
export const useRenameRun = () =>
  useMutation(() => ({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      api.request("PUT /api/sets/{set}", { params: { set: id }, body: { title } }),
  }));
