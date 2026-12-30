// The composer's core routes: recent prompts and Studio's work defaults. Their
// events keep them current; each root key is owned by `applyComposerEvent`.
import { type QueryClient } from "@tanstack/query-core";

import { api } from "../../api/client.ts";
import type { StudioEvent } from "../../api/types.gen.ts";
import { invalidate, refreshSoon } from "../cache/lists.ts";
import { queryOptions } from "../cache/options.ts";
import { keys } from "../cache/queries.ts";
import { noteModelWait } from "../models/model-wait.ts";

/** The prompt or the negative prompt, which keep their own Recent. */
export type PromptField = "negative" | "prompt";
/** The kind of work a prompt was used for; images, videos and audio each keep their own Recent. */
export type PromptKind = "audio" | "image" | "video";

export const composerKeys = {
  /** How long a draft would take, given without its prompts, so typing asks for no other. */
  estimate: (draft: object) => ["estimate", draft],
  prompts: (field: PromptField, kind: PromptKind, search: string) => [
    "prompts",
    field,
    kind,
    search,
  ],
  /** Every Recent list, or those of one field and kind. */
  promptLists: (only: readonly [PromptField, PromptKind] | readonly [] = []) => [
    "prompts",
    ...only,
  ],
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
      invalidate(client, { queryKey: composerKeys.promptLists() });
      break;
    case "settings.work":
      client.setQueryData(composerKeys.work, event.payload.work);
      break;
    // Whether Studio's uncensored models are among them follows the account's access.
    case "account.changed":
    case "group.changed":
    case "group.default":
      invalidate(client, { queryKey: composerKeys.work });
      break;
    // A model starting to load changes its state in the model list, as the job it loads for does too.
    case "model.loading":
      refreshSoon(client, keys.models);
      break;
    case "model.waiting":
      noteModelWait(event.payload);
      break;
  }
}
