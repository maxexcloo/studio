// Chat: conversations and their messages, kept current by Studio's chat events. Streaming text and
// reasoning live in a small store beside the cache, so each delta touches only the reply being written.
import { type InfiniteData, useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import { createStore } from "solid-js";
import type { ChatConversation, ChatMessage, StoreJob, StudioRoutes } from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { onEvent } from "./events";

export type ChatModel = { id: string; name: string; cloud: boolean };
export type Thread = StudioRoutes["GET /api/plugins/chat/conversations/{id}"]["response"];
type Page = StudioRoutes["GET /api/plugins/chat/conversations"]["response"];
type Pages = InfiniteData<Page, string | undefined>;
const keys = { chats: (q = "") => ["chats", q] };
/** An open conversation's query key. */
export const chatKey = (id: string) => ["chat", id];

export const useChats = (q: () => string) =>
  useInfiniteQuery(() => ({
    queryKey: keys.chats(q()),
    queryFn: ({ pageParam }) =>
      api.request("GET /api/plugins/chat/conversations", {
        query: { after: pageParam, q: q() || undefined },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextAfter || undefined,
  }));
export const chatItems = (pages: InfiniteData<Page, unknown>) =>
  pages.pages.flatMap((p) => p.items ?? []);

/** The conversation with every message, read a page at a time. */
export const useChat = (id: () => string) =>
  useQuery(() => ({
    enabled: id() !== "new",
    queryKey: chatKey(id()),
    queryFn: async ({ signal }) => {
      const read = (after?: number) =>
        api.request("GET /api/plugins/chat/conversations/{id}", {
          params: { id: id() },
          query: { after: after ? String(after) : undefined },
          signal,
        });
      const thread = await read();
      const messages = thread.messages ?? [];
      for (let after = thread.nextAfter; after;) {
        const page = await read(after);
        messages.push(...(page.messages ?? []));
        after = page.nextAfter;
      }
      return { ...thread, messages, nextAfter: 0 };
    },
  }));
/** Radiance's chat models, then the Cloud plugin's. */
export const useChatModels = () =>
  useQuery(() => ({
    queryKey: ["chat-models"],
    queryFn: async () =>
      ((await api.request("GET /api/plugins/chat/models")).data ?? []).flatMap((card) => {
        const c = card as { id?: string; name?: string; cloud?: boolean } | null;
        return c?.id ? [{ id: c.id, name: c.name || c.id, cloud: c.cloud === true }] : [];
      }) as ChatModel[],
  }));
/** The tools chat offers, by name, with their titles. */
export const useChatTools = () =>
  useQuery(() => ({
    queryKey: ["chat-tools"],
    queryFn: async () => (await api.request("GET /api/plugins/chat/tools")) ?? {},
    staleTime: Infinity,
  }));
/** A job a tool queued; job events keep it current. */
export const useChatJob = (id: () => number) =>
  useQuery(() => ({
    queryKey: ["chat-job", id()],
    queryFn: () => api.request("GET /api/jobs/{id}", { params: { id: String(id()) } }),
  }));

/** Text and reasoning arriving for each conversation's running turn, and how long each finished reply thought. */
export const [live, setLive] = createStore<
  Record<
    string,
    { text: string; thinking: string; turn: string; started: number; thought?: number }
  >
>({});
export const [thoughts, setThoughts] = createStore<Record<number, { secs: number; text: string }>>(
  {},
);

const patchThread = (id: string, patch: (t: Thread) => Thread) =>
  queryClient.setQueryData<Thread>(chatKey(id), (t) => t && patch(t));
const patchLists = (change: (items: ChatConversation[]) => ChatConversation[]) =>
  queryClient.setQueriesData<Pages>(
    { queryKey: ["chats"] },
    (list) =>
      list && { ...list, pages: list.pages.map((p) => ({ ...p, items: change(p.items ?? []) })) },
  );
const stream = (id: string, turn: string, part: "text" | "thinking", text: string) =>
  setLive((l) => {
    if (l[id]?.turn !== turn) l[id] = { text: "", thinking: "", turn, started: Date.now() };
    const r = l[id];
    if (part === "text" && r.thinking && r.thought === undefined)
      r.thought = Math.max(1, Math.round((Date.now() - r.started) / 1000));
    r[part] += text;
  });

onEvent("chat.thinking", ({ conversationId, text, turn }) =>
  stream(conversationId, turn, "thinking", text),
);
onEvent("chat.delta", ({ conversationId, text, turn }) =>
  stream(conversationId, turn, "text", text),
);
onEvent("chat.message", ({ conversationId, message }) => {
  patchThread(conversationId, (t) => {
    const list = t.messages ?? [];
    return list.some((m) => m.id === message.id) ? t : { ...t, messages: [...list, message] };
  });
  // The saved reply replaces the streamed text; its reasoning stays folded above it.
  if (message.role === "assistant")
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
onEvent("chat.turn", ({ conversationId, error, status, turn }) => {
  if (status !== "running")
    setLive((l) => {
      delete l[conversationId];
    });
  const settle = (c: ChatConversation) =>
    c.id === conversationId && c.turn === turn ? { ...c, error, status } : c;
  patchLists((items) => items.map(settle));
  patchThread(conversationId, (t) => ({ ...t, conversation: settle(t.conversation) }));
});
onEvent("chat.conversation.changed", (c) => {
  patchThread(c.id, (t) => ({ ...t, conversation: c }));
  // Changed conversations lead the list; searches keep their own order.
  queryClient.setQueryData<Pages>(keys.chats(), (list) => {
    if (!list) return list;
    const pages = list.pages.map((p) => ({
      ...p,
      items: (p.items ?? []).filter((x) => x.id !== c.id),
    }));
    pages[0] = { ...pages[0], items: [c, ...(pages[0].items ?? [])] };
    return { ...list, pages };
  });
  queryClient.setQueriesData<Pages>(
    { queryKey: ["chats"], predicate: (q) => q.queryKey[1] !== "" },
    (list) =>
      list && {
        ...list,
        pages: list.pages.map((p) => ({
          ...p,
          items: (p.items ?? []).map((x) => (x.id === c.id ? c : x)),
        })),
      },
  );
});
onEvent("chat.conversation.deleted", ({ id }) => {
  patchLists((items) => items.filter((c) => c.id !== id));
  queryClient.removeQueries({ queryKey: chatKey(id) });
});
for (const type of [
  "job.queued",
  "job.progress",
  "job.done",
  "job.failed",
  "job.cancelled",
] as const)
  onEvent(type, (job) =>
    queryClient.setQueryData<StoreJob>(["chat-job", job.id], (old) => old && job),
  );

/** Starts a chat; its first message follows straight away. */
export const createChat = (model: string, title: string) =>
  api.request("POST /api/plugins/chat/conversations", { body: { model, title } });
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
    mutationFn: ({ id, model }: { id: string; model?: string }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/regenerate", {
        params: { id },
        body: { allowGeneration: true, model },
      }),
  }));
export const useEditMessage = (onSuccess?: () => void) =>
  useMutation(() => ({
    onSuccess,
    mutationFn: (v: { id: string; message: ChatMessage; content: string; model?: string }) =>
      api.request("PUT /api/plugins/chat/conversations/{id}/messages/{messageId}", {
        params: { id: v.id, messageId: String(v.message.id) },
        body: {
          allowGeneration: true,
          content: v.content,
          images: v.message.images,
          model: v.model,
        },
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

/** A new conversation's title: the first line of its first message. */
export const titleFrom = (message: string) => {
  const line = message.trim().split("\n")[0].trim();
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
};
