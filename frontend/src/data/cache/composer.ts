// The composer's core routes: recent prompts, reference pictures and Studio's work defaults. Their
// events keep them current; each root key is owned by `applyComposerEvent`.
import { type QueryClient } from "@tanstack/query-core";

import { api } from "../../api/client.ts";
import type { StudioEvent } from "../../api/types.gen.ts";
import { invalidate } from "./lists.ts";
import { infiniteQueryOptions, queryOptions } from "./options.ts";
import { keys } from "./queries.ts";

/** The prompt or the negative prompt, which keep their own Recent. */
export type PromptField = "negative" | "prompt";
/** The kind of work a prompt was used for; images, videos and audio each keep their own Recent. */
export type PromptKind = "audio" | "image" | "video";

export const composerKeys = {
  prompts: (field: PromptField, kind: PromptKind, search: string) => [
    "prompts",
    field,
    kind,
    search,
  ],
  promptLists: ["prompts"],
  references: ["references"],
  work: ["work"],
} as const;

export const composerQueries = {
  /** A kind's recent prompts or negative prompts, pinned first; a search reads the matches. */
  prompts: (field: PromptField, kind: PromptKind, search = "") =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/prompts", {
          query: search ? { field, kind, q: search } : { field, kind },
        }),
      queryKey: composerKeys.prompts(field, kind, search),
    }),
  references: () =>
    infiniteQueryOptions({
      getNextPageParam: (page: { nextCursor?: string }) => page.nextCursor || undefined,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        api.request("GET /api/reference-assets", { query: { cursor: pageParam } }),
      queryKey: composerKeys.references,
    }),
  /** Studio's default models and video length, which start new work. */
  work: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/settings/work"),
      queryKey: composerKeys.work,
    }),
};

export function applyComposerEvent(client: QueryClient, event: StudioEvent) {
  switch (event.type) {
    case "prompt.changed":
    case "prompt.removed":
      invalidate(client, { queryKey: composerKeys.promptLists });
      break;
    case "reference.saved":
      invalidate(client, { queryKey: composerKeys.references });
      break;
    case "settings.work":
      client.setQueryData(composerKeys.work, event.payload.work);
      break;
    // A model starting to load changes its state in the model list.
    case "model.loading":
      invalidate(client, { queryKey: keys.models });
      break;
  }
}
