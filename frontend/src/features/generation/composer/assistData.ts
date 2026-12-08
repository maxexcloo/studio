// The prompt assistant's server side: Studio's chat model (`POST /api/plugins/chat/assistant`)
// rewrites in a style, writes negatives and soundtracks, suggests changes and applies asked-for
// changes; Taste writes ideas for an empty prompt; Library lists the styles.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "studio-web";
import { libraryKeys } from "studio-web/library";
import type { StudioRequest } from "studio-web/types";

import { recordOpened } from "../../settings/recordUsage";
import { useAccess } from "./access";
import type { Choice } from "./assistMenu";
import { ideaLabel, splitIdeas } from "./assistStore";
import { useChatModel } from "./models";

export type AssistInput = Omit<StudioRequest<"POST /api/plugins/chat/assistant">, "model">;

/** Asks the chat model; a stopped request rejects with an AbortError. */
export const askAssistant = (model: string, input: AssistInput, signal?: AbortSignal) =>
  api.request("POST /api/plugins/chat/assistant", { body: { ...input, model }, signal });

/** Suggestions stay fresh ten minutes when there are some, and are asked again when empty. */
const fresh = (list: unknown[]) => (list.length ? 10 * 60 * 1000 : 0);

/** Built-in and Library styles of one kind (Improve Prompt, Animate, change); Library events refresh them. */
export function useStyles(kind: "animate" | "change" | "improve", enabled: boolean) {
  return (
    useQuery({
      enabled,
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/styles/{kind}", { params: { kind }, signal }),
      queryKey: libraryKeys.styles(kind),
      select: (answer) => answer.items ?? [],
    }).data ?? []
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
  const queryFn = async (): Promise<Choice[]> => {
    if (!ideas) {
      const { steps } = await askAssistant(chat!, {
        action: "suggest",
        generationModel: model,
        prompt: trimmed,
      });
      return (steps ?? []).map(({ brief, label, request }) => ({ brief, label, text: request }));
    }
    const { text } = await api.request("POST /api/plugins/taste/prompts", {
      body: { model: chat! },
    });
    return splitIdeas(text ?? "").map((idea) => ({ label: ideaLabel(idea), text: idea }));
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
      if (!available) return;
      const loaded = client.fetchQuery({
        queryFn,
        queryKey,
        staleTime: (state) => fresh(state.state.data ?? []),
      });
      recordOpened("composer", loaded);
    },
    refresh: () => {
      if (available) void client.fetchQuery({ queryFn, queryKey, staleTime: 0 }).catch(() => {});
    },
  };
}
