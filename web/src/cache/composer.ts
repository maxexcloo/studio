// The composer's core routes: recent prompts, reference pictures and Studio's work defaults. Their
// events keep them current; each root key is owned by `applyComposerEvent`.
import { infiniteQueryOptions, queryOptions, type QueryClient } from "@tanstack/react-query";

import { api } from "../api/client.ts";
import type { StudioEvent } from "../api/types.gen.ts";
import { keys } from "./queries.ts";

export const composerKeys = {
  prompts: (search: string) => ["prompts", search],
  promptLists: ["prompts"],
  references: ["references"],
  work: ["work"],
} as const;

export const composerQueries = {
  /** Recent prompts, pinned first; a search reads the matches. */
  prompts: (search = "") =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/prompts", { query: search ? { q: search } : {}, signal }),
      queryKey: composerKeys.prompts(search),
    }),
  references: () =>
    infiniteQueryOptions({
      getNextPageParam: (page: { nextCursor?: string }) => page.nextCursor || undefined,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/reference-assets", { query: { cursor: pageParam }, signal }),
      queryKey: composerKeys.references,
    }),
  /** Studio's default models and video length, which start new work. */
  work: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/settings/work", { signal }),
      queryKey: composerKeys.work,
    }),
};

export function applyComposerEvent(client: QueryClient, event: StudioEvent) {
  switch (event.type) {
    case "prompt.changed":
    case "prompt.removed":
      void client.invalidateQueries({ queryKey: composerKeys.promptLists });
      break;
    case "reference.saved":
    case "reference.deleted":
      void client.invalidateQueries({ queryKey: composerKeys.references });
      break;
    case "settings.work":
      client.setQueryData(composerKeys.work, event.payload.work);
      break;
    // A model starting to load changes its state in the model list.
    case "model.loading":
      void client.invalidateQueries({ queryKey: keys.models });
      break;
  }
}
