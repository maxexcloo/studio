// Conversations with Radiance chat models. Replies stream in as chat.delta events, which the chat
// plugin's handlers keep in the query cache with the list and open threads.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { api } from "studio-web";
import { type Conversation, chatQueries } from "studio-web/chat";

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

/** Radiance's chat models by ID, without a chat alias of a model already listed. */
export function useChatModels() {
  return useQuery({
    ...chatQueries.models(),
    select: (models) => {
      const cards = (models.data ?? []).flatMap((card) =>
        card && typeof card === "object" && !Array.isArray(card) && typeof card.id === "string"
          ? [{ id: card.id, parent: card.parent }]
          : [],
      );
      return cards
        .filter(({ parent }) => !cards.some(({ id }) => id === parent))
        .map(({ id }) => id);
    },
  });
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
