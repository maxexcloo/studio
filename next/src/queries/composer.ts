// The composer's own data: recent prompts, the prompt assistant, the estimate and server pre-check,
// reference uploads and comparison runs.
import { useMutation, useQuery } from "@tanstack/solid-query";
import type {
  ChatAssistantInputInput,
  CompareRunInputInput,
  JSONValue,
  StorePromptRecord,
} from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";

type Job = { kind: string; model: string; request: JSONValue };
const recentKey = (q: string) => ["prompts", q];

export const useRecent = (q: () => string) =>
  useQuery(() => ({
    queryKey: recentKey(q()),
    queryFn: async () =>
      (await api.request("GET /api/prompts", { query: q() ? { q: q() } : {} })) ?? [],
    staleTime: 0,
  }));
const refreshRecent = () => queryClient.invalidateQueries({ queryKey: ["prompts"] });
export const useForget = () =>
  useMutation(() => ({
    mutationFn: (p: StorePromptRecord) =>
      api.request("DELETE /api/prompts/{id}", { params: { id: String(p.id) } }),
    onSuccess: refreshRecent,
  }));
export const usePin = () =>
  useMutation(() => ({
    mutationFn: (p: StorePromptRecord) =>
      api.request("PATCH /api/prompts/{id}", {
        params: { id: String(p.id) },
        body: { pinned: !p.pinned },
      }),
    onSuccess: refreshRecent,
  }));
/** Records a prompt's use on submit, so Recent counts it. */
export const recordPrompt = (prompt: string) =>
  api.request("POST /api/prompts", { body: { prompt } }).then(refreshRecent);

/** Library styles of one kind: the assistant's Improve Prompt styles or its change styles. */
export const useStyles = (kind: "change" | "improve") =>
  useQuery(() => ({
    queryKey: ["styles", kind],
    queryFn: async () =>
      (await api.request("GET /api/plugins/library/styles/{kind}", { params: { kind } })).items ??
      [],
  }));
export const askAssistant = (input: ChatAssistantInputInput) =>
  api.request("POST /api/plugins/chat/assistant", { body: input });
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
export const askIdeas = (model: string) =>
  api.request("POST /api/plugins/taste/prompts", { body: { model } });

/** The prompt leaves the key, so typing doesn't refetch; the estimate comes from the model's recent runs. */
export const useEstimate = (job: () => Job) =>
  useQuery(() => ({
    queryKey: ["estimate", { ...job(), request: { ...(job().request as object), prompt: "" } }],
    // An estimate is optional, so a rejected draft (no prompt yet) simply has none.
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
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["media"] }),
  }));

export const useCompareRun = () =>
  useMutation(() => ({
    mutationFn: (run: CompareRunInputInput) =>
      api.request("POST /api/plugins/compare/comparisons", { body: run }),
  }));
