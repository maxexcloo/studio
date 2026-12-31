// The text models the assistant and Chat write with, which Studio picks where nobody chose one, and
// asking the assistant to write.
import { useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type { AssistantInputInput } from "../../api/types.gen";
import { assistantQueries } from "../../data/prompts/assistant";
import { queryClient, shared } from "../client/client";
import { answered, unanswered, useModels } from "./models";

/** A chat model; `images` says its card reads images, `documents` that it reads PDFs, `thinking` the levels it can be set to think at, none where it doesn't think, and `member` marks a pool's member, which a picker leaves out. */
export type ChatModel = {
  id: string;
  name: string;
  cloud: boolean;
  images: boolean;
  documents: boolean;
  thinking: string[];
  /** What each level the model has refused is asked at in its place, "" for the model's own. */
  thinkingInstead: Record<string, string>;
  member: boolean;
  /** No administrator has reviewed its Library record, so pickers leave it out. */
  unreviewed: boolean;
  /** An administrator has turned it off, so pickers leave it out too. */
  disabled: boolean;
  /** Set on a preset, whose `id` and `name` are its own and the rest its model's: that model, its name and whether everyone has the preset. */
  preset?: { model: string; name: string; everyone: boolean };
};
/**
 * Radiance's chat models by name, then the Cloud plugin's and the presets the account may use. While
 * Radiance is `unanswered` the list may lack its models or never come, so read it with `ready` or
 * `answered`, and take none it lacks for one that is gone.
 */
export const useChatModels = shared(() => {
  return useQuery(
    () => ({
      ...assistantQueries.models(),
      select: (r) =>
        (r.data ?? []).flatMap((card) => {
          const c = card as {
            id?: string;
            name?: string;
            cloud?: boolean;
            member?: boolean;
            unreviewed?: boolean;
            disabled?: boolean;
            preset?: ChatModel["preset"];
            thinking?: string[];
            thinkingInstead?: Record<string, string>;
            capabilities?: { image?: boolean; documents?: boolean };
          } | null;
          return c?.id
            ? [
                {
                  id: c.id,
                  name: c.name || c.id,
                  cloud: c.cloud === true,
                  images: c.capabilities?.image === true,
                  documents: c.capabilities?.documents === true,
                  thinking: c.thinking ?? [],
                  thinkingInstead: c.thinkingInstead ?? {},
                  member: c.member === true,
                  unreviewed: c.unreviewed === true,
                  disabled: c.disabled === true,
                  preset: c.preset,
                },
              ]
            : [];
        }) as ChatModel[],
    }),
    () => queryClient,
  );
});
/** What a person is told while Radiance's chat models can't be had; undefined once they can. */
export const unavailableModels = (models: ReturnType<typeof useChatModels>) =>
  !unanswered(models)
    ? undefined
    : answered(models).some((m) => m.cloud)
      ? "Only cloud models are available."
      : "Chat models are unavailable.";
/** A chat model's family as model menus head it, a preset under its model's: Cloud, its Radiance family, else Other. */
export function useChatFamily() {
  const models = useModels();
  return (m: ChatModel) =>
    m.cloud
      ? "Cloud"
      : (answered(models).find((x) => x.id === (m.preset?.model ?? m.id))?.familyName ?? "Other");
}
/** The text model writers and new chats use when nobody named one, as the server resolves it. */
export const useTextModel = () =>
  useQuery(() => ({ ...assistantQueries.models(), select: (r) => r.default }));
/** That model with none of the account's own chosen, which Settings › Models names while it is unset. */
export const useAutomaticTextModel = () =>
  useQuery(() => ({ ...assistantQueries.models(), select: (r) => r.automatic }));
/** Whether the assistant has a model that reads images, which Inspect Image and Fix This need. */
export const useReadsImages = () =>
  useQuery(() => ({ ...assistantQueries.models(), select: (r) => r.vision }));

export const askAssistant = (input: AssistantInputInput, signal?: AbortSignal) =>
  api.request("POST /api/assistant", { body: input, signal });

/** The chat model the assistant writes with, the default text model; empty until it is known. */
export const useAssistantModel = () => {
  const text = useTextModel();
  return () => (text.isSuccess ? (text.data ?? "") : "");
};
