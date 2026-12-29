// The text models the assistant and Chat write with, and which Studio picks where nobody chose one.
import { useQuery } from "@tanstack/solid-query";

import { assistantQueries } from "../data/core";
import { queryClient, shared } from "./client";
import { useModels } from "./models";

/** A chat model; `images` says its card reads images, `documents` that it reads PDFs, `reasoning` that it thinks before replying, and `member` marks a pool's member, which a picker leaves out. */
export type ChatModel = {
  id: string;
  name: string;
  cloud: boolean;
  images: boolean;
  documents: boolean;
  reasoning: boolean;
  member: boolean;
  /** No administrator has reviewed its Library record, so pickers leave it out. */
  unreviewed: boolean;
  /** An administrator has turned it off, so pickers leave it out too. */
  disabled: boolean;
};
/** Radiance's chat models by name, then the Cloud plugin's. */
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
            capabilities?: { image?: boolean; documents?: boolean; reasoning?: boolean };
          } | null;
          return c?.id
            ? [
                {
                  id: c.id,
                  name: c.name || c.id,
                  cloud: c.cloud === true,
                  images: c.capabilities?.image === true,
                  documents: c.capabilities?.documents === true,
                  reasoning: c.capabilities?.reasoning === true,
                  member: c.member === true,
                  unreviewed: c.unreviewed === true,
                  disabled: c.disabled === true,
                },
              ]
            : [];
        }) as ChatModel[],
    }),
    () => queryClient,
  );
});
/** A chat model's family as model menus head it: Cloud, its Radiance family, else Other. */
export function useChatFamily() {
  const models = useModels();
  return (m: ChatModel) =>
    m.cloud ? "Cloud" : (models.data?.find((x) => x.id === m.id)?.familyName ?? "Other");
}
/** The text model writers and new chats use when nobody chose one: Studio's text default, else assistant.model, else a loaded one. */
export const useTextModel = () =>
  useQuery(() => ({ ...assistantQueries.models(), select: (r) => r.default }));
/** The text model writers use in its place while the account has Uncensored Writing on; empty when none fits. */
export const useUncensoredTextModel = () =>
  useQuery(() => ({ ...assistantQueries.models(), select: (r) => r.uncensored }));
/** That model with no text model chosen at all, which Administration › Generation names beside Automatic. */
export const useAutomaticTextModel = () =>
  useQuery(() => ({ ...assistantQueries.models(), select: (r) => r.automatic }));
/** Whether the assistant has a model that reads images, which Inspect Image and Fix This need. */
export const useReadsImages = () =>
  useQuery(() => ({ ...assistantQueries.models(), select: (r) => r.vision }));
