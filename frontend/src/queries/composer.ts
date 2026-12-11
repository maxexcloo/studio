// The composer's own data: recent prompts, the prompt assistant, the estimate and server pre-check,
// reference uploads and comparison runs.
import { useMutation, useQuery } from "@tanstack/solid-query";
import { createSignal } from "solid-js";

import { api } from "../api/client";
import type {
  ChatAssistantInputInput,
  CompareRunInputInput,
  StorePromptRecord,
  StudioRequest,
} from "../api/types.gen";
import { composerKeys, composerQueries, type PromptField } from "../data/core";
import { libraryQueries } from "../data/plugins/library/queries";
import { useChatModels } from "./chat";
import { queryClient, withRollback } from "./client";
import { useWorkDefaults } from "./settings";

type Job = StudioRequest<"POST /api/jobs/check">;

export const useRecent = (field: PromptField, q: () => string) =>
  useQuery(() => ({
    ...composerQueries.prompts(field, q()),
    select: (r) => r ?? [],
  }));
type Recents = StorePromptRecord[] | null | undefined;
/** Changes the cached Recent lists (a field's, or all) at once and restores them if the request fails. */
const optimistic = <V>(
  change: (list: StorePromptRecord[], v: V) => StorePromptRecord[],
  field?: PromptField,
) => {
  const filters = {
    queryKey: field ? [...composerKeys.promptLists, field] : composerKeys.promptLists,
  };
  return {
    onMutate: (v: V) => {
      const previous = queryClient.getQueriesData<Recents>(filters);
      queryClient.setQueriesData<Recents>(filters, (list) => list && change(list, v));
      return previous;
    },
    onError: (_e: Error, _v: V, previous?: [readonly unknown[], Recents][]) =>
      previous?.forEach(([key, data]) => queryClient.setQueryData(key, data)),
  };
};
/** Forgets every recent prompt of the field that isn't starred. */
export const useClearRecent = (field: PromptField) =>
  useMutation(() =>
    withRollback({
      mutationFn: () => api.request("DELETE /api/prompts", { query: { field } }),
      ...optimistic<void>((list) => list.filter((p) => p.pinned), field),
    }),
  );
export const useForget = () =>
  useMutation(() =>
    withRollback({
      mutationFn: (p: StorePromptRecord) =>
        api.request("DELETE /api/prompts/{id}", {
          params: { id: String(p.id) },
        }),
      ...optimistic((list, p: StorePromptRecord) => list.filter((r) => r.id !== p.id)),
    }),
  );
export const usePin = () =>
  useMutation(() =>
    withRollback({
      mutationFn: (p: StorePromptRecord) =>
        api.request("PATCH /api/prompts/{id}", {
          params: { id: String(p.id) },
          body: { pinned: !p.pinned },
        }),
      ...optimistic((list, p: StorePromptRecord) =>
        list.map((r) => (r.id === p.id ? { ...r, pinned: !p.pinned } : r)),
      ),
    }),
  );
/** Records a prompt's use on submit, so Recent counts it. */
export const recordPrompt = (prompt: string) =>
  api.request("POST /api/prompts", { body: { prompt } });

/** Library styles of one kind: the assistant's Improve Prompt styles or its change styles. */
export const useStyles = (kind: "change" | "improve") =>
  useQuery(() => ({
    ...libraryQueries.styles(kind),
    select: (r) => r.items ?? [],
  }));
export const askAssistant = (input: ChatAssistantInputInput, signal?: AbortSignal) =>
  api.request("POST /api/plugins/chat/assistant", { body: input, signal });
/** Suggested changes, or Taste's ideas for an empty prompt; none when the writer fails, so the menu just shows none. */
export const useChoices = (
  key: () => readonly unknown[],
  load: () => Promise<{ label: string; text: string }[]>,
) =>
  useQuery(() => ({
    queryKey: ["assistant", ...key()],
    queryFn: () => load().catch(() => []),
    staleTime: 10 * 60 * 1000,
  }));
/** The chat model the assistant uses: Studio's default text model, else the first one. */
export const useAssistantModel = () => {
  const work = useWorkDefaults(),
    models = useChatModels();
  return () =>
    models.data.find((m) => m.id === work.data?.textModel)?.id ?? models.data[0]?.id ?? "";
};
export const askIdeas = (model: string) =>
  api.request("POST /api/plugins/taste/prompts", { body: { model } });

/** The prompt leaves the key, so typing doesn't refetch; the estimate comes from the model's recent runs. */
export const useEstimate = (job: () => Job) =>
  useQuery(() => ({
    queryKey: ["estimate", { ...job(), request: { ...job().request, prompt: "" } }],
    // Studio rejects a draft without a prompt, so there is nothing to estimate until one is typed.
    enabled: !!job().request.prompt?.trim(),
    // An estimate is optional, so a rejected draft simply has none.
    queryFn: () =>
      api
        .request("POST /api/estimate", { body: job() })
        .catch((): { seconds?: number; credits?: number } => ({})),
    placeholderData: (previous) => previous,
  }));
export const checkJob = (job: Job) => api.request("POST /api/jobs/check", { body: job });

const [uploads, setUploads] = createSignal(0);
/** Whether a reference upload is still going, from the composer or the picker. */
export const uploading = () => uploads() > 0;
export const useUpload = () =>
  useMutation(() => ({
    mutationFn: async (files: File[]) => {
      const form = new FormData();
      files.forEach((f) => form.append("file", f));
      setUploads((n) => n + 1);
      try {
        return await api.request("POST /api/reference-assets/upload", { body: form });
      } finally {
        setUploads((n) => n - 1);
      }
    },
  }));

export const useCompareRun = () =>
  useMutation(() => ({
    mutationFn: (run: CompareRunInputInput) =>
      api.request("POST /api/plugins/compare/comparisons", { body: run }),
  }));
