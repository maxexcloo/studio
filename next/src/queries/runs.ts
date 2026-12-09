import { infiniteQueryOptions, useInfiniteQuery, useMutation } from "@tanstack/solid-query";
import type { StudioRoutes } from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { onEvent } from "./events";

type RunFilter = Omit<StudioRoutes["GET /api/sets"]["query"], "cursor" | "limit">;

/** The Runs view's list: a run per generation, as Studio groups them. */
export const useRuns = (filter: () => RunFilter) =>
  useInfiniteQuery(() =>
    infiniteQueryOptions({
      queryKey: ["sets", filter()],
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/sets", {
          query: { ...filter(), cursor: pageParam, limit: "100" },
          signal,
        }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page) => page.nextCursor,
    }),
  );
export const useRenameRun = () =>
  useMutation(() => ({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      api.request("PUT /api/sets/{set}", { params: { set: id }, body: { title } }),
  }));
// A renamed run retitles its card and its items.
onEvent("set.updated", () => void queryClient.invalidateQueries({ queryKey: ["sets"] }));
