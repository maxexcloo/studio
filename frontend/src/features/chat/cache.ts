// Chat's cache keys and reads, apart from the hooks in queries.ts, as the first load and the event
// handlers need only these.
import type { QueryClient } from "@tanstack/query-core";

import { api } from "../../api/client.ts";
import type { ChatConversation, StudioResponse, StudioRoutes } from "../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "../../data/cache/options.ts";

export type Conversation = ChatConversation;
export type Thread = StudioResponse<"GET /api/plugins/chat/conversations/{id}">;
export type ConversationPage = StudioResponse<"GET /api/plugins/chat/conversations">;
/** What the conversation list shows: a search, filters, and a sort other than latest change first. */
export type ChatView = Omit<StudioRoutes["GET /api/plugins/chat/conversations"]["query"], "after">;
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
  presets: ["plugin", "chat", "presets"],
  /** The IDs of the items a chat has made; those of every chat without one. */
  results: (id?: string) =>
    id === undefined ? ["plugin", "chat", "results"] : ["plugin", "chat", "results", id],
  /** Conversations a search, sort or filter lists; every such list without one. */
  search: (view?: ChatView) =>
    view === undefined ? ["plugin", "chat", "search"] : ["plugin", "chat", "search", view],
  /** Every open conversation. */
  threads: ["plugin", "chat", "conversation"],
  tools: ["plugin", "chat", "tools"],
} as const;

export const chatQueries = {
  /** The conversation with every message, read 100 at a time. */
  conversation: (id: string) =>
    queryOptions({
      queryFn: async ({ client }) => {
        const read = (after?: number) =>
          api.request("GET /api/plugins/chat/conversations/{id}", {
            params: { id },
            query: { after: after ? String(after) : undefined },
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
  /**
   * Every conversation, latest change first, or those a view's search (over titles and messages)
   * and filters keep, in its sort.
   */
  conversations: (view: ChatView = {}) =>
    infiniteQueryOptions({
      getNextPageParam: (page: ConversationPage) => page.nextAfter || undefined,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        api.request("GET /api/plugins/chat/conversations", {
          query: { ...view, after: pageParam },
        }),
      queryKey: Object.values(view).some(Boolean) ? chatKeys.search(view) : chatKeys.conversations,
    }),
  /** Streaming text arrives only as events, so this never fetches. */
  drafts: () =>
    queryOptions<Drafts>({ queryFn: () => ({}), queryKey: chatKeys.drafts, staleTime: Infinity }),
  /** The presets administrators offer to everyone. */
  presets: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/chat/presets"),
      queryKey: chatKeys.presets,
    }),
  /** The tools chat offers, by name, with their titles. */
  tools: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/chat/tools"),
      queryKey: chatKeys.tools,
      staleTime: Infinity,
    }),
};
