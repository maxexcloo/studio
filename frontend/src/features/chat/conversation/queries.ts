// Chat on the data layer's keys and queries; its events keep conversations, threads and the streaming
// drafts current.
import { type InfiniteData, useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import { flush } from "solid-js";

import { api } from "../../../api/client";
import type { ChatConversation, ChatMessage, StudioRequest } from "../../../api/types.gen";
import { patchCached } from "../../../queries/account/settings";
import { optimistic, queryClient } from "../../../queries/client/client";
import { useObserved } from "../../../queries/client/observed";
import { chatKeys, type ChatView, chatQueries, type ConversationPage, type Thread } from "./cache";
import { relist } from "./lists";
import { sent } from "./sending";

export const useChats = (view: () => ChatView = () => ({}), enabled: () => boolean = () => true) =>
  useInfiniteQuery(() => ({ ...chatQueries.conversations(view()), enabled: enabled() }));
export const chatItems = (pages: InfiniteData<ConversationPage, unknown>) =>
  pages.pages.flatMap((p) => p.items ?? []);

/** The conversation with its newest messages, and earlier ones once read; a new one has none to read. */
export const useChat = (id: () => string) =>
  useQuery(() => {
    const options = chatQueries.conversation(id());
    return { ...options, enabled: id() !== "new" };
  });
/** The IDs of the items a chat has made. */
export const chatResults = (id: string) => ({
  queryKey: chatKeys.results(id),
  // Oldest first, the order the viewer steps through them.
  queryFn: async () => {
    const r = await api.request("GET /api/media", {
      query: { origin: "chat", "origin-ref": id, ids: "true" },
    });
    return { ...r, ids: r.ids?.toSorted((a, b) => a - b) };
  },
});
/** How many items a chat has made, for its Show in Gallery. */
export const useChatResults = (id: () => string) =>
  useQuery(() => ({
    ...chatResults(id()),
    enabled: id() !== "new",
    select: (r) => r.ids?.length ?? 0,
  }));
/** Text and reasoning streaming in for one conversation alone, so other chats' deltas never wake it. */
export const useDraft = (id: () => string) =>
  useObserved(() => ({ ...chatQueries.drafts(), select: (drafts) => drafts[id()] }));

/** Changes an open thread at once; a flush shows it before a request starts. */
export const changeThread = (id: string, change: (thread: Thread) => Thread) =>
  void queryClient.setQueryData<Thread>(
    chatKeys.conversation(id),
    (thread) => thread && change(thread),
  );
/** Copies a chat up to a message into a new chat, which `onSuccess` opens. */
export const useForkChat = (onSuccess: (id: string) => void) =>
  useMutation(() => ({
    onSuccess: (c: ChatConversation) => onSuccess(c.id),
    mutationFn: (v: { id: string; messageId: number }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/fork", {
        params: { id: v.id },
        body: { messageId: v.messageId },
      }),
  }));
export type ChatChange = StudioRequest<"PUT /api/plugins/chat/conversations/{id}">;
/** Changes what `change` names on a conversation; the rest stays. */
export const updateChat = async (id: string, change: ChatChange) => {
  // A chat just started takes changes once Studio has made it.
  await sent(id);
  return api.request("PUT /api/plugins/chat/conversations/{id}", { params: { id }, body: change });
};
export const useUpdateChat = () => {
  const save = useMutation(() => ({
    mutationFn: (v: { id: string; change: ChatChange }) => updateChat(v.id, v.change),
  }));
  return {
    mutate: optimistic(
      save,
      ({ id, change }) =>
        patchCached<Thread>(chatKeys.conversation(id), (thread) => {
          const next = { ...thread.conversation } as Record<string, unknown>;
          // As the server has it, a model without them drops a preset's sampling and fallback, and
          // how much room another has isn't known yet.
          if (change.model)
            for (const k of ["fallbackModel", "roomLeft", "temperature", "topP"]) delete next[k];
          const { enhanceDefault, ...set } = change;
          if (enhanceDefault) delete next.enhanceAddOns;
          for (const [k, v] of Object.entries(set)) if (v !== undefined) next[k] = v ?? undefined;
          return { ...thread, conversation: next as ChatConversation };
        }).rollBack,
    ),
  };
};
/** Deletes conversations, each leaving the list at once and coming back if its own delete fails. */
export const useDeleteChats = () => {
  const remove = useMutation(() => ({
    mutationFn: (c: ChatConversation) =>
      api.request("DELETE /api/plugins/chat/conversations/{id}", { params: { id: c.id } }),
  }));
  return {
    mutate: async (list: ChatConversation[]) => {
      // Every row goes before the first request, which would hold back those after it.
      for (const c of list) relist(queryClient, c.id);
      flush();
      return Promise.allSettled(
        list.map((c) =>
          remove.mutate(c).catch((error: unknown) => {
            relist(queryClient, c.id, c);
            throw error;
          }),
        ),
      );
    },
  };
};

/** A chat's messages as last read, for keys that act on the latest. */
export const messagesOf = (id: string): ChatMessage[] =>
  queryClient.getQueryData<Thread>(chatKeys.conversation(id))?.messages ?? [];
