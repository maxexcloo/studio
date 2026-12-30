// The composer's own data: recent prompts, the prompt assistant, the estimate and server pre-check,
// reference uploads and comparison runs.
import { useMutation, useQuery } from "@tanstack/solid-query";
import { createSignal } from "solid-js";

import { api } from "../api/client";
import type {
  AssistantInputInput,
  AssistantTrailStepInputInput,
  CompareRunInputInput,
  StorePromptRecord,
  StorePromptStep,
  StudioRequest,
} from "../api/types.gen";
import { libraryQueries } from "../data/library/library";
import {
  composerKeys,
  composerQueries,
  type PromptField,
  type PromptKind,
} from "../data/prompts/composer";
import { toast } from "../ui/notices/toast";
import { undoable } from "../ui/notices/undo";
import { useTextModel } from "./assistant";
import { optimistic, queryClient, reportError } from "./client";
import { sendUpload } from "./uploads";

type Job = StudioRequest<"POST /api/jobs/check">;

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

/**
 * Library templates of one kind: the assistant's Improve Prompt, Animate (with modifiers) or change
 * templates. One no administrator has reviewed is left out unless `keep` names it, as already chosen.
 */
export const useTemplates = (
  kind: "animate" | "change" | "improve",
  keep: () => string[] = () => [],
) =>
  useQuery(() => {
    const kept = keep();
    return {
      ...libraryQueries.templates(kind),
      select: (r) => (r.items ?? []).filter((t) => !t.unreviewed || kept.includes(t.id)),
    };
  });
export const askAssistant = (input: AssistantInputInput, signal?: AbortSignal) =>
  api.request("POST /api/assistant", { body: input, signal });
/** Has Studio write an Iterate step and queue it; its `assistant.trail-step` event brings the outcome. */
export const askTrailStep = (input: AssistantTrailStepInputInput) =>
  api.request("POST /api/assistant/trail-step", { body: input });
/** How many images a moodboard takes, as the server allows. */
export const BOARD = { min: 3, max: 10 };
/** A change or prompt a menu offers, with the steps that led to a prompt for its Prompt History. */
export type PromptChoice = {
  label: string;
  brief?: string;
  text: string;
  steps?: StorePromptStep[];
};
/** Suggested changes, or Taste's ideas for an empty prompt; none when the writer fails, with why. */
export const useChoices = (
  key: () => readonly unknown[],
  load: () => Promise<PromptChoice[]>,
  enabled: () => boolean = () => true,
) =>
  useQuery(() => ({
    queryKey: ["assistant", ...key()],
    enabled: enabled(),
    queryFn: () =>
      load().then(
        (list): { list: typeof list; error?: string } => ({ list }),
        (e: Error) => ({ list: [], error: e.message }),
      ),
    staleTime: 10 * 60 * 1000,
  }));
/** The chat model the assistant writes with, the default text model; empty until it is known. */
export const useAssistantModel = () => {
  const text = useTextModel();
  return () => (text.isSuccess ? (text.data ?? "") : "");
};
export const askIdeas = (body: {
  model: string;
  generationModel?: string;
  referenceIds: number[];
  offered: string[];
}) => api.request("POST /api/plugins/taste/prompts", { body });

/** The prompts leave the key, so typing doesn't refetch; the estimate comes from the model's recent runs. */
export const useEstimate = (job: () => Job) =>
  useQuery(() => ({
    queryKey: [
      "estimate",
      { ...job(), request: { ...job().request, prompt: "", negative: undefined } },
    ],
    // Studio rejects a draft without a prompt, so there is nothing to estimate until one is typed.
    enabled: !!job().request.prompt?.trim(),
    // An estimate is optional, so a rejected draft simply has none.
    queryFn: () =>
      api
        .request("POST /api/estimate", { body: job() })
        .catch((): { seconds?: number; wait?: number; credits?: number } => ({})),
    placeholderData: (previous) => previous,
  }));
export const checkJob = (job: Job) => api.request("POST /api/jobs/check", { body: job });

const [uploads, setUploads] = createSignal(0);
/** Whether a reference upload is still going, from the composer or the picker. */
export const uploading = () => uploads() > 0;
const referenceUpload = "POST /api/reference-assets/upload";
/**
 * Uploads references, answering for each file: what it became, or why it was refused. Activity
 * shows the upload's progress and any failure.
 */
export const useUploadReferences = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: async (files: File[]) => {
      const form = new FormData();
      files.forEach((f) => form.append("file", f));
      setUploads((n) => n + 1);
      try {
        return (
          (await sendUpload(
            referenceUpload,
            api.url(referenceUpload),
            form,
            files.length === 1 ? files[0]!.name : `${files.length} Files`,
          )) ?? []
        );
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
