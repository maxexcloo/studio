import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import { api } from "../../api/client.ts";
import type { ChatConversation, StudioResponse } from "../../api/types.gen.ts";

export type Conversation = ChatConversation;
export type Thread = StudioResponse<"GET /api/plugins/chat/conversations/{id}">;
export type ConversationPage = StudioResponse<"GET /api/plugins/chat/conversations">;
/** Assistant text streaming in for a running turn, by conversation ID. */
export type Drafts = Record<string, { text: string; turn: string }>;

export const chatKeys = {
  conversation: (id: string) => ["plugin", "chat", "conversation", id],
  conversations: ["plugin", "chat", "conversations"],
  drafts: ["plugin", "chat", "drafts"],
  models: ["plugin", "chat", "models"],
} as const;

export const chatQueries = {
  conversation: (id: string) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/chat/conversations/{id}", { params: { id }, signal }),
      queryKey: chatKeys.conversation(id),
    }),
  conversations: () =>
    infiniteQueryOptions({
      getNextPageParam: (page: ConversationPage) => page.nextAfter || undefined,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/plugins/chat/conversations", {
          query: { after: pageParam },
          signal,
        }),
      queryKey: chatKeys.conversations,
    }),
  /** Streaming text arrives only as events, so this never fetches. */
  drafts: () =>
    queryOptions<Drafts>({ queryFn: () => ({}), queryKey: chatKeys.drafts, staleTime: Infinity }),
  models: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/chat/models", { signal }),
      queryKey: chatKeys.models,
    }),
};
