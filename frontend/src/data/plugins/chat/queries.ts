import type { QueryClient } from "@tanstack/query-core";

import { api } from "../../../api/client.ts";
import type {
  ChatConversation,
  ChatNextStepsWritten,
  ChatRecreation,
  StudioResponse,
} from "../../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "../../cache/options.ts";

export type Conversation = ChatConversation;
export type Thread = StudioResponse<"GET /api/plugins/chat/conversations/{id}">;
export type ConversationPage = StudioResponse<"GET /api/plugins/chat/conversations">;
/** An item's next steps for a mode: written, still being written (202), or why they weren't. */
export type NextSteps =
  | StudioResponse<"GET /api/plugins/chat/next-steps/{id}">
  | ChatNextStepsWritten;
/** A prompt recreating an item on a model: written, still being written (202), or why it wasn't. */
export type Recreation = StudioResponse<"GET /api/plugins/chat/recreate/{id}"> | ChatRecreation;
/** Assistant text, and the reasoning before it, streaming in for a running turn, by conversation ID. */
export type Drafts = Record<string, { text: string; thinking: string; turn: string }>;

export function setDraft(client: QueryClient, id: string, draft?: Drafts[string] | null) {
  client.setQueryData<Drafts>(chatKeys.drafts, (drafts = {}) => {
    const { [id]: _, ...rest } = drafts;
    return draft ? { ...rest, [id]: draft } : rest;
  });
}

export const chatKeys = {
  conversation: (id: string) => ["plugin", "chat", "conversation", id],
  conversations: ["plugin", "chat", "conversations"],
  drafts: ["plugin", "chat", "drafts"],
  models: ["plugin", "chat", "models"],
  nextSteps: (id: number, mode: string) => ["plugin", "chat", "next-steps", id, mode],
  recreation: (id: number, model: string) => ["plugin", "chat", "recreation", id, model],
  /** Conversations whose title or messages contain a query; every search without one. */
  search: (query?: string) =>
    query === undefined ? ["plugin", "chat", "search"] : ["plugin", "chat", "search", query],
  tools: ["plugin", "chat", "tools"],
} as const;

export const chatQueries = {
  /** The conversation with every message, read 100 at a time. */
  conversation: (id: string) =>
    queryOptions({
      queryFn: async ({ client, signal }) => {
        const read = (after?: number) =>
          api.request("GET /api/plugins/chat/conversations/{id}", {
            params: { id },
            query: { after: after ? String(after) : undefined },
            signal,
          });
        const thread = await read();
        // A reply already under way shows from what it has streamed so far.
        if (thread.draft) setDraft(client, id, thread.draft);
        const messages = thread.messages ?? [];
        for (let after = thread.nextAfter; after;) {
          const page = await read(after);
          messages.push(...(page.messages ?? []));
          after = page.nextAfter;
        }
        return { ...thread, messages, nextAfter: 0 };
      },
      queryKey: chatKeys.conversation(id),
    }),
  /** Every conversation, newest change first, or with a query those whose title or messages contain it. */
  conversations: (query = "") =>
    infiniteQueryOptions({
      getNextPageParam: (page: ConversationPage) => page.nextAfter || undefined,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/plugins/chat/conversations", {
          query: { after: pageParam, q: query || undefined },
          signal,
        }),
      queryKey: query ? chatKeys.search(query) : chatKeys.conversations,
    }),
  /** Streaming text arrives only as events, so this never fetches. */
  drafts: () =>
    queryOptions<Drafts>({ queryFn: () => ({}), queryKey: chatKeys.drafts, staleTime: Infinity }),
  models: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/chat/models", { signal }),
      queryKey: chatKeys.models,
    }),
  /** The tools chat offers, by name, with their titles. */
  tools: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/chat/tools", { signal }),
      queryKey: chatKeys.tools,
      staleTime: Infinity,
    }),
};
