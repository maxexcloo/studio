// Conversations with Radiance chat models. Replies stream in as chat.delta events, which the chat
// plugin's handlers keep in the query cache with the list and open threads.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { api } from "studio-web";
import { chatQueries } from "studio-web/chat";

import { prompt } from "@/ui/feedback";

export function useConversations() {
  const list = useInfiniteQuery(chatQueries.conversations());
  return { ...list, items: (list.data?.pages ?? []).flatMap((page) => page.items ?? []) };
}

export function useThread(id: string | undefined) {
  return useQuery({ ...chatQueries.conversation(id ?? ""), enabled: Boolean(id) });
}

/** The assistant text streaming in for a conversation's running turn. */
export function useDraft(id: string | undefined) {
  return useQuery(chatQueries.drafts()).data?.[id ?? ""]?.text;
}

/** Radiance's chat models, by ID. */
export function useChatModels() {
  const models = useQuery(chatQueries.models());
  const ids = (models.data?.data ?? []).flatMap((card) =>
    card && typeof card === "object" && "id" in card && typeof card.id === "string"
      ? [card.id]
      : [],
  );
  return { ...models, ids };
}

export const useCreateConversation = () =>
  useMutation({
    mutationFn: (body: { model: string; title: string }) =>
      api.request("POST /api/plugins/chat/conversations", { body }),
  });

export const useSendMessage = () =>
  useMutation({
    mutationFn: ({ content, id }: { content: string; id: string }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/messages", {
        body: { allowGeneration: true, content },
        params: { id },
      }),
  });

/** Renames a chat; its conversation.changed event updates the list and the open thread. */
export function useRenameConversation() {
  const rename = useMutation({
    mutationFn: ({ id, model, title }: { id: string; model: string; title: string }) =>
      api.request("PUT /api/plugins/chat/conversations/{id}", {
        body: { model, title },
        params: { id },
      }),
  });
  return async (chat: { id: string; model: string; title: string }) => {
    const title = await prompt({ confirm: "Rename", title: "Rename Chat", value: chat.title });
    if (!title || title === chat.title) return;
    rename.mutate({ id: chat.id, model: chat.model, title });
  };
}

export const useDeleteConversation = () =>
  useMutation({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/chat/conversations/{id}", { params: { id } }),
  });

/** "Now", "3 h" or "2 d". */
export const ago = (time: number) => {
  const hours = Math.round((Date.now() - time) / 3_600_000);
  return hours < 1 ? "Now" : hours < 24 ? `${hours} h` : `${Math.round(hours / 24)} d`;
};
