import type { QueryClient } from "@tanstack/query-core";

import { api } from "../../../api/client.ts";
import type {
  ChatConversation,
  ChatNextStepsWritten,
  ChatRecreation,
  ChatTrailStepWritten,
  StudioResponse,
  StudioRoutes,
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
  models: ["plugin", "chat", "models"],
  nextSteps: (id: number, mode: string, context = "") =>
    ["plugin", "chat", "next-steps", id, mode, context] as const,
  presets: ["plugin", "chat", "presets"],
  recreation: (id: number, model: string) => ["plugin", "chat", "recreation", id, model],
  /** Conversations a search, sort or filter lists; every such list without one. */
  search: (view?: ChatView) =>
    view === undefined ? ["plugin", "chat", "search"] : ["plugin", "chat", "search", view],
  /** Every open conversation. */
  threads: ["plugin", "chat", "conversation"],
  tools: ["plugin", "chat", "tools"],
  trailStep: (trail: string, key: string) => ["plugin", "chat", "trail-step", trail, key],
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
  models: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/chat/models"),
      queryKey: chatKeys.models,
      // Radiance out of reach (a 424) gets the two more tries a server error does.
      retry: (failures) => failures < 2,
    }),
  /**
   * An item's next steps for a mode. Their event can fill them before the answer that they are being
   * written. A speculative ask, made before any menu is about to open, never loads a Radiance chat model.
   */
  nextSteps: (id: number, mode: string, context = "", speculative = false) => {
    const clean = context.trim();
    const key = chatKeys.nextSteps(id, mode, clean);
    return queryOptions({
      queryFn: async ({ client }): Promise<NextSteps> => {
        const writes = () => client.getQueryState(key)?.dataUpdateCount;
        const before = writes();
        const answer = await api.request("GET /api/plugins/chat/next-steps/{id}", {
          params: { id: String(id) },
          query: {
            context: clean || undefined,
            mode: mode || undefined,
            speculative: speculative ? "1" : undefined,
          },
        });
        const filled = client.getQueryData<NextSteps>(key);
        // A failure held from before is being written again; one that came meanwhile is the outcome.
        const done =
          filled && !("status" in filled) && (!("error" in filled) || writes() !== before);
        return "status" in answer && done ? filled : answer;
      },
      queryKey: key,
    });
  },
  /** The presets administrators offer to everyone. */
  presets: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/chat/presets"),
      queryKey: chatKeys.presets,
    }),
  /** A prompt recreating an item on a model. Its event can fill it before the answer that it is being written. */
  recreation: (id: number, model: string) =>
    queryOptions({
      queryFn: async ({ client }): Promise<Recreation> => {
        const answer = await api.request("GET /api/plugins/chat/recreate/{id}", {
          params: { id: String(id) },
          query: { model },
        });
        const filled = client.getQueryData<Recreation>(chatKeys.recreation(id, model));
        return !("status" in answer) || !filled || "status" in filled ? answer : filled;
      },
      queryKey: chatKeys.recreation(id, model),
    }),
  /** The tools chat offers, by name, with their titles. */
  tools: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/chat/tools"),
      queryKey: chatKeys.tools,
      staleTime: Infinity,
    }),
  /**
   * An Iterate step this page asked for, null until its event brings the outcome. Only a gap in the
   * events asks again, which leaves the outcome unknown.
   */
  trailStep: (trail: string, key: string) =>
    queryOptions<ChatTrailStepWritten | null>({
      initialData: null,
      queryFn: () => {
        throw new Error("Studio lost touch with this step. Check Iterate before sending it again.");
      },
      queryKey: chatKeys.trailStep(trail, key),
      retry: false,
      staleTime: Infinity,
    }),
};
