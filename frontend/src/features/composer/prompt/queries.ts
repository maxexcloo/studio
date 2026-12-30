// Recent prompts, and having Studio write an Iterate step.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { AssistantTrailStepInputInput, StorePromptRecord } from "../../../api/types.gen";
import {
  composerKeys,
  composerQueries,
  type PromptField,
  type PromptKind,
} from "../../../data/prompts/composer";
import { optimistic, queryClient, reportError } from "../../../queries/client/client";
import { toast } from "../../../ui/notices/toast";
import { undoable } from "../../../ui/notices/undo";

export const useRecent = (field: PromptField, kind: () => PromptKind, q: () => string) =>
  useQuery(() => ({
    ...composerQueries.prompts(field, kind(), q()),
    select: (r) => r ?? [],
  }));

type Recents = StorePromptRecord[] | null | undefined;

/** Changes the cached Recent lists (one field and kind's, or all) at once; the undo restores them. */
const changeRecents = (
  change: (list: StorePromptRecord[]) => StorePromptRecord[],
  only: [PromptField, PromptKind] | [] = [],
) => {
  const filters = { queryKey: [...composerKeys.promptLists, ...only] };
  const previous = queryClient.getQueriesData<Recents>(filters);
  queryClient.setQueriesData<Recents>(filters, (list) => list && change(list));
  return () => previous.forEach(([key, data]) => queryClient.setQueryData(key, data));
};

/**
 * Forgets every recent prompt of the field and kind that isn't pinned, once its Undo has passed, so
 * Undo only puts the list back.
 */
export const clearRecent = (field: PromptField, kind: PromptKind) => {
  const restore = changeRecents((list) => list.filter((p) => p.pinned), [field, kind]);
  const timer = setTimeout(
    () => api.request("DELETE /api/prompts", { query: { field, kind } }).catch(restore),
    8000,
  );
  undoable("Recent cleared", () => {
    clearTimeout(timer);
    restore();
  });
};

export const useForget = () => {
  const forget = useMutation(() => ({
    mutationFn: (p: StorePromptRecord) =>
      api.request("DELETE /api/prompts/{id}", { params: { id: String(p.id) } }),
  }));
  return {
    mutate: optimistic(forget, (p) => changeRecents((list) => list.filter((r) => r.id !== p.id))),
  };
};

export const usePin = () => {
  const pin = useMutation(() => ({
    mutationFn: (p: StorePromptRecord) =>
      api.request("PATCH /api/prompts/{id}", {
        params: { id: String(p.id) },
        body: { pinned: !p.pinned },
      }),
  }));
  return {
    mutate: optimistic(pin, (p) =>
      changeRecents((list) => list.map((r) => (r.id === p.id ? { ...r, pinned: !p.pinned } : r))),
    ),
  };
};

/** Pins a prompt in a kind's Recent, adding it if it isn't there. */
export const likePrompt = (prompt: string, kind: PromptKind, field: PromptField = "prompt") =>
  api
    .request("POST /api/prompts", { query: { field, kind }, body: { prompt } })
    .then(() => toast("Pinned in Recent."), reportError);

/** Has Studio write an Iterate step and queue it; its `assistant.trail-step` event brings the outcome. */
export const askTrailStep = (input: AssistantTrailStepInputInput) =>
  api.request("POST /api/assistant/trail-step", { body: input });
