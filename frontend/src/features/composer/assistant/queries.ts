// The changes and ideas the AI tools offer.
import { useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { StorePromptStep } from "../../../api/types.gen";
import { assistantKeys } from "../../../data/prompts/assistant";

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
    queryKey: assistantKeys.choices(key()),
    enabled: enabled(),
    queryFn: () =>
      load().then(
        (list): { list: typeof list; error?: string } => ({ list }),
        (e: Error) => ({ list: [], error: e.message }),
      ),
    staleTime: 10 * 60 * 1000,
  }));

export const askIdeas = (body: {
  model: string;
  generationModel?: string;
  loras: string[];
  referenceIds: number[];
  offered: string[];
}) => api.request("POST /api/plugins/taste/prompts", { body });
