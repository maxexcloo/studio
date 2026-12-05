// The prompt assistant's server side: Studio's chat model (`POST /api/plugins/chat/assistant`)
// rewrites, writes negatives and soundtracks, suggests changes and applies asked-for changes;
// Taste writes ideas for an empty prompt; Library lists the change templates.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "studio-web";
import type { StudioRequest } from "studio-web/types";

import { useAccess } from "./access";
import { splitIdeas } from "./assistStore";
import { useChatModel } from "./models";

export type AssistInput = Omit<StudioRequest<"POST /api/plugins/chat/assistant">, "model">;

/** Asks the chat model; a stopped request rejects with an AbortError. */
export const askAssistant = (model: string, input: AssistInput, signal?: AbortSignal) =>
  api.request("POST /api/plugins/chat/assistant", { body: { ...input, model }, signal });

/** Suggestions stay fresh ten minutes when there are some, and are asked again when empty. */
const fresh = (list: string[]) => (list.length ? 10 * 60 * 1000 : 0);

/** The Library's change templates, for Ask for a Change. */
export function useChangeTemplates(enabled: boolean) {
  const { library } = useAccess();
  return (
    useQuery({
      enabled: enabled && library,
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/styles/{kind}", {
          params: { kind: "change" },
          signal,
        }),
      queryKey: ["composer", "change-templates"],
    }).data?.items ?? []
  );
}

/**
 * Choices loaded as a menu opens: the assistant's suggested changes for a prompt, or Taste's
 * ideas for an empty one. `load` fetches them unless fresh; `refresh` asks for new ones.
 */
export function useAssistChoices(model: string | undefined, prompt: string) {
  const client = useQueryClient();
  const access = useAccess();
  const chat = useChatModel();
  const trimmed = prompt.trim();
  const ideas = !trimmed;
  const queryKey = ["composer", ideas ? "ideas" : "suggestions", model, trimmed];
  const available = Boolean(chat && model && (ideas ? access.taste : access.assistant));
  const queryFn = async () => {
    const text = ideas
      ? (await api.request("POST /api/plugins/taste/prompts", { body: { model: chat! } })).text
      : (await askAssistant(chat!, { action: "suggest", generationModel: model, prompt: trimmed }))
          .text;
    return splitIdeas(text ?? "");
  };
  const query = useQuery({
    enabled: false,
    queryFn,
    queryKey,
    staleTime: (state) => fresh(state.state.data ?? []),
  });
  return {
    available,
    ideas,
    list: query.data,
    loading: query.isFetching,
    error: query.error,
    load: () => {
      if (available)
        void client
          .fetchQuery({ queryFn, queryKey, staleTime: (state) => fresh(state.state.data ?? []) })
          .catch(() => {});
    },
    refresh: () => {
      if (available) void client.fetchQuery({ queryFn, queryKey, staleTime: 0 }).catch(() => {});
    },
  };
}
