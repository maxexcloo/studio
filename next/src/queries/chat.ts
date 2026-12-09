import { useMutation, useQuery } from "@tanstack/solid-query";
// Chat: conversations and their messages, kept current by Studio's chat events. Streaming text and
// reasoning live in a small store beside the cache, so each delta touches only the reply being written.
import { createStore } from "solid-js";
import type { ChatConversation, ChatMessage, StudioRoutes } from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { onEvent } from "./events";
import { keys } from "./keys";

export type ChatModel = { id: string; name: string; backend: "radiance" | "cloud"; ready: boolean };
type Thread = StudioRoutes["GET /api/plugins/chat/conversations/{id}"]["response"];

export const useChats = (q: () => string) =>
  useQuery(() => ({
    queryKey: keys.chats(q()),
    queryFn: async () =>
      (await api.request("GET /api/plugins/chat/conversations", { query: q() ? { q: q() } : {} }))
        .items ?? [],
  }));
export const useChat = (id: () => string) =>
  useQuery(() => ({
    queryKey: keys.chat(id()),
    queryFn: () =>
      api.request("GET /api/plugins/chat/conversations/{id}", { params: { id: id() } }),
  }));
export const useChatModels = () =>
  useQuery(() => ({
    queryKey: ["chat-models"],
    queryFn: async () =>
      ((await api.request("GET /api/plugins/chat/models")).data ?? []) as unknown as ChatModel[],
  }));

/** Text and reasoning arriving for each conversation's reply, and how long each finished reply thought. */
export const [live, setLive] = createStore<
  Record<string, { text: string; thinking: string; started: number; thought?: number }>
>({});
export const [thoughts, setThoughts] = createStore<Record<number, { secs: number; text: string }>>(
  {},
);

const patchThread = (id: string, patch: (t: Thread) => Thread) =>
  queryClient.setQueryData<Thread>(keys.chat(id), (t) => t && patch(t));
const patchLists = (c: ChatConversation) =>
  queryClient.setQueriesData<ChatConversation[]>({ queryKey: ["chats"] }, (list) =>
    list?.map((x) => (x.id === c.id ? c : x)),
  );

onEvent("chat.thinking", ({ conversationId, text }) =>
  setLive((l) => {
    const r = (l[conversationId] ??= { text: "", thinking: "", started: Date.now() });
    r.thinking += text;
  }),
);
onEvent("chat.delta", ({ conversationId, text }) =>
  setLive((l) => {
    const r = (l[conversationId] ??= { text: "", thinking: "", started: Date.now() });
    if (r.thinking && r.thought === undefined)
      r.thought = Math.max(1, Math.round((Date.now() - r.started) / 1000));
    r.text += text;
  }),
);
onEvent("chat.message", ({ conversationId, message }) => {
  patchThread(conversationId, (t) => {
    const list = t.messages ?? [],
      at = list.findIndex((m) => m.id === message.id);
    return {
      ...t,
      messages: at < 0 ? [...list, message] : list.map((m) => (m.id === message.id ? message : m)),
    };
  });
  // The finished reply replaces the streamed text; its reasoning stays folded above it.
  if (message.role === "assistant" && message.content)
    setLive((l) => {
      const r = l[conversationId];
      if (r?.thinking)
        setThoughts((t) => {
          t[message.id] = { secs: r.thought ?? 1, text: r.thinking };
        });
      delete l[conversationId];
    });
});
onEvent("chat.messages.removed", ({ conversationId, after }) =>
  patchThread(conversationId, (t) => ({
    ...t,
    messages: (t.messages ?? []).filter((m) => m.id <= after),
  })),
);
onEvent("chat.turn", ({ conversationId }) =>
  setLive((l) => {
    delete l[conversationId];
  }),
);
onEvent("chat.conversation.changed", (c) => {
  patchThread(c.id, (t) => ({ ...t, conversation: c }));
  patchLists(c);
  void queryClient.invalidateQueries({ queryKey: ["chats"] });
});
onEvent("chat.conversation.deleted", ({ id }) => {
  queryClient.setQueriesData<ChatConversation[]>({ queryKey: ["chats"] }, (list) =>
    list?.filter((c) => c.id !== id),
  );
  queryClient.removeQueries({ queryKey: keys.chat(id) });
});

/** Starts a chat; its first message follows straight away. */
export const createChat = (model: string) =>
  api.request("POST /api/plugins/chat/conversations", { body: { model } });
/** Sends without the shared failure toast: the thread shows a failed send in place, with the text put back. */
export const sendMessage = (
  id: string,
  body: { content: string; images?: number[]; model?: string },
) =>
  api.request("POST /api/plugins/chat/conversations/{id}/messages", {
    params: { id },
    body: { ...body, allowGeneration: true },
  });

export const useStop = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("POST /api/plugins/chat/conversations/{id}/stop", { params: { id } }),
  }));
export const useRegenerate = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("POST /api/plugins/chat/conversations/{id}/regenerate", {
        params: { id },
        body: {},
      }),
  }));
export const useEditMessage = () =>
  useMutation(() => ({
    mutationFn: ({ id, message, content }: { id: string; message: ChatMessage; content: string }) =>
      api.request("PUT /api/plugins/chat/conversations/{id}/messages/{messageId}", {
        params: { id, messageId: String(message.id) },
        body: { content, images: message.images },
      }),
  }));
export const useRenameChat = () =>
  useMutation(() => ({
    mutationFn: (c: Pick<ChatConversation, "id" | "title" | "model">) =>
      api.request("PUT /api/plugins/chat/conversations/{id}", {
        params: { id: c.id },
        body: { title: c.title, model: c.model },
      }),
  }));
export const useDeleteChat = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/chat/conversations/{id}", { params: { id } }),
  }));
