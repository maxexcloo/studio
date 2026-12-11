// The composer's own data: recent prompts, the prompt assistant, the estimate and server pre-check,
// reference uploads and comparison runs.
import { useMutation, useQuery } from "@tanstack/solid-query";
import { api } from "studio-web/client";
import { composerQueries, type PromptField } from "studio-web/core";
import { libraryQueries } from "studio-web/library";
import type {
  ChatAssistantInputInput,
  CompareRunInputInput,
  StorePromptRecord,
  StudioRequest,
} from "studio-web/types";

import { useChatModels } from "./chat";
import { useWorkDefaults } from "./settings";

type Job = StudioRequest<"POST /api/jobs/check">;

export const useRecent = (field: PromptField, q: () => string) =>
  useQuery(() => ({ ...composerQueries.prompts(field, q()), select: (r) => r ?? [] }));
/** Forgets every recent prompt of the field that isn't starred. */
export const useClearRecent = (field: PromptField) =>
  useMutation(() => ({
    mutationFn: () => api.request("DELETE /api/prompts", { query: { field } }),
  }));
export const useForget = () =>
  useMutation(() => ({
    mutationFn: (p: StorePromptRecord) =>
      api.request("DELETE /api/prompts/{id}", { params: { id: String(p.id) } }),
  }));
export const usePin = () =>
  useMutation(() => ({
    mutationFn: (p: StorePromptRecord) =>
      api.request("PATCH /api/prompts/{id}", {
        params: { id: String(p.id) },
        body: { pinned: !p.pinned },
      }),
  }));
/** Records a prompt's use on submit, so Recent counts it. */
export const recordPrompt = (prompt: string) =>
  api.request("POST /api/prompts", { body: { prompt } });

/** Library styles of one kind: the assistant's Improve Prompt styles or its change styles. */
export const useStyles = (kind: "change" | "improve") =>
  useQuery(() => ({ ...libraryQueries.styles(kind), select: (r) => r.items ?? [] }));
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

export const useUpload = () =>
  useMutation(() => ({
    mutationFn: (files: File[]) => {
      const form = new FormData();
      files.forEach((f) => form.append("file", f));
      return api.request("POST /api/reference-assets/upload", { body: form });
    },
  }));

export const useCompareRun = () =>
  useMutation(() => ({
    mutationFn: (run: CompareRunInputInput) =>
      api.request("POST /api/plugins/compare/comparisons", { body: run }),
  }));
