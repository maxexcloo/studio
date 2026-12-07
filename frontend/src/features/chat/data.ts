// Conversations with Radiance's and the Cloud plugin's chat models. Replies stream in as
// chat.delta events, which the chat plugin's handlers keep in the query cache with the list and
// open threads.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { api } from "studio-web";
import { type Conversation, chatQueries } from "studio-web/chat";

import { useModelName } from "../generation/composer/models";

export type { Conversation };

export function useConversations() {
  const list = useInfiniteQuery(chatQueries.conversations());
  return { list, items: (list.data?.pages ?? []).flatMap((page) => page.items ?? []) };
}

export function useThread(id: string | undefined) {
  return useQuery({ ...chatQueries.conversation(id ?? ""), enabled: Boolean(id) });
}

/** The assistant text streaming in for a conversation's running turn. */
export function useStreaming(id: string | undefined) {
  return useQuery({ ...chatQueries.drafts(), select: (drafts) => drafts[id ?? ""]?.text }).data;
}

export type ChatModel = { id: string; name: string; cloud: boolean };
type ChatModelList = Awaited<
  ReturnType<NonNullable<ReturnType<typeof chatQueries.models>["queryFn"]>>
>;

/**
 * Radiance's chat models, without a chat alias of a model already listed, then the Cloud
 * plugin's, which Studio names.
 */
export function useChatModels() {
  const modelName = useModelName();
  const select = useCallback(
    (models: ChatModelList) => {
      const cards = (models.data ?? []).flatMap((card) =>
        card && typeof card === "object" && !Array.isArray(card) && typeof card.id === "string"
          ? [{ cloud: card.cloud === true, id: card.id, name: card.name, parent: card.parent }]
          : [],
      );
      return cards
        .filter(({ parent }) => !cards.some(({ id }) => id === parent))
        .map(({ cloud, id, name }): ChatModel => ({
          cloud,
          id,
          name: typeof name === "string" ? name : modelName(id),
        }));
    },
    [modelName],
  );
  return useQuery({ ...chatQueries.models(), select });
}

/** A conversation's model as the chat picker names it. */
export function useChatModelName() {
  const models = useChatModels().data;
  const modelName = useModelName();
  return (id: string) => models?.find((model) => model.id === id)?.name ?? modelName(id);
}

export const useCreateConversation = () =>
  useMutation({
    mutationFn: (body: { model: string; title: string }) =>
      api.request("POST /api/plugins/chat/conversations", { body }),
  });

export const useSendMessage = () =>
  useMutation({
    mutationFn: ({ content, id, images }: { content: string; id: string; images: number[] }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/messages", {
        body: { allowGeneration: true, content, images },
        params: { id },
      }),
  });

/** Renames a conversation or changes its model; its event updates the list and the thread. */
export const useUpdateConversation = (inlineError = false) =>
  useMutation({
    meta: { inlineError },
    mutationFn: ({ id, model, title }: Conversation) =>
      api.request("PUT /api/plugins/chat/conversations/{id}", {
        body: { model, title },
        params: { id },
      }),
  });

export const useDeleteConversation = () =>
  useMutation({
    meta: { inlineError: true },
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/chat/conversations/{id}", { params: { id } }),
  });

/** A new conversation's title: the first line of its first message. */
export const titleFrom = (message: string) => {
  const line = message.trim().split("\n")[0].trim();
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
};

export const running = (conversation?: Conversation) => conversation?.status === "running";
