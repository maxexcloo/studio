// Chat's cache keys and reads, apart from the hooks in queries.ts, as the first load and the event
// handlers need only these.
import type { QueryClient } from "@tanstack/query-core";

import { api } from "../../../api/client.ts";
import type {
  ChatConversation,
  ChatRead,
  StudioResponse,
  StudioRoutes,
} from "../../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "../../../data/cache/options.ts";
import { isSending, keepRow, sentAs, underWayIn } from "./sending.ts";

export type Conversation = ChatConversation;
export type Thread = StudioResponse<"GET /api/plugins/chat/conversations/{id}">;
export type ConversationPage = StudioResponse<"GET /api/plugins/chat/conversations">;
/** What the conversation list shows: a search, filters, and a sort other than latest change first. */
export type ChatView = Omit<StudioRoutes["GET /api/plugins/chat/conversations"]["query"], "after">;
/** How far each chat was read on any of the account's devices, by its ID. */
export type Reads = Record<string, ChatRead>;
/** Assistant text, and the reasoning before it, streaming in for a running turn, by conversation ID. */
export type Drafts = Record<string, { text: string; thinking: string; turn: string }>;

export function setDraft(client: QueryClient, id: string, draft?: Drafts[string] | null) {
  client.setQueryData<Drafts>(chatKeys.drafts, (drafts = {}) => {
    const { [id]: _, ...rest } = drafts;
    return draft ? { ...rest, [id]: draft } : rest;
  });
}

export const chatKeys = {
  all: ["plugin", "chat"],
  conversation: (id: string) => ["plugin", "chat", "conversation", id],
  conversations: ["plugin", "chat", "conversations"],
  drafts: ["plugin", "chat", "drafts"],
  presets: ["plugin", "chat", "presets"],
  reads: ["plugin", "chat", "reads"],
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

type Cursor = { after?: number; before?: number };
const readPage = (id: string, { after, before }: Cursor) =>
  api.request("GET /api/plugins/chat/conversations/{id}", {
    params: { id },
    query: { after: after?.toString(), before: before?.toString() },
  });

const cachedThread = (client: QueryClient, id: string) =>
  client.getQueryData<Thread>(chatKeys.conversation(id));

/** Earlier pages being read, by conversation, with the changes made to each thread meanwhile. */
const reading = new Map<
  string,
  { changes: ((thread: Thread) => Thread)[]; done: Promise<unknown> }
>();
/** Makes a change to a thread again on the earlier page being read into it, if one is, as that page may predate it. */
export const changedWhileReading = (id: string, change: (thread: Thread) => Thread) =>
  void reading.get(id)?.changes.push(change);

/** Reads the page before a thread's first message into it; one at a time, and nothing at its start. */
export function loadOlder(client: QueryClient, id: string): Promise<unknown> {
  const already = reading.get(id);
  if (already) return already.done;
  const before = cachedThread(client, id)?.nextBefore;
  if (!before) return Promise.resolve();
  const changes: ((thread: Thread) => Thread)[] = [];
  const done = readPage(id, { before })
    .then((page) =>
      client.setQueryData<Thread>(chatKeys.conversation(id), (thread) => {
        // The thread was read again, or went, meanwhile.
        if (!thread?.nextBefore) return thread;
        const held = new Set(thread.messages?.map((m) => m.id));
        const older = (page.messages ?? []).filter((m) => !held.has(m.id));
        return changes.reduce<Thread>((now, change) => change(now), {
          ...thread,
          messages: [...older, ...(thread.messages ?? [])],
          nextBefore: page.nextBefore,
        });
      }),
    )
    .finally(() => reading.delete(id));
  reading.set(id, { changes, done });
  return done;
}

/** Reads a thread back until it holds everything from message `from` on. */
export async function loadBackTo(client: QueryClient, id: string, from: number) {
  for (;;) {
    const before = cachedThread(client, id)?.nextBefore;
    if (!before || before <= from) return;
    await loadOlder(client, id);
    // A page that brought nothing new would ask for itself forever.
    if (cachedThread(client, id)?.nextBefore === before) return;
  }
}

/** A conversation with every message, for what takes all of it; the open thread stays as it is. */
export async function readWhole(client: QueryClient, id: string): Promise<Thread> {
  const open = cachedThread(client, id);
  if (open && !open.nextBefore)
    return { ...open, messages: (open.messages ?? []).filter((m) => !isSending(m)) };
  const thread = await readPage(id, {});
  const messages = [...(thread.messages ?? [])];
  for (let after = thread.nextAfter; after;) {
    const page = await readPage(id, { after });
    messages.push(...(page.messages ?? []));
    after = page.nextAfter;
  }
  return { ...thread, messages, nextAfter: 0 };
}

export const chatQueries = {
  /**
   * The conversation with its newest messages; `loadOlder` reads those before them. Read again, it
   * goes back as far as it had, and keeps what is still being sent.
   */
  conversation: (id: string) =>
    queryOptions({
      queryFn: async ({ client }): Promise<Thread> => {
        const had = cachedThread(client, id)?.messages ?? [];
        const first = had.find((m) => !m.queue && !isSending(m))?.id;
        const waiting = underWayIn(id);
        const thread = await readPage(id, { before: 0 });
        // A reply already under way shows from what it has streamed so far.
        if (thread.draft) setDraft(client, id, thread.draft);
        let messages = thread.messages ?? [];
        let nextBefore = thread.nextBefore;
        while (nextBefore && first && first < nextBefore) {
          const page: Thread = await readPage(id, { before: nextBefore });
          messages = [...(page.messages ?? []), ...messages];
          nextBefore = page.nextBefore;
        }
        const known = new Set(had.map((m) => m.id));
        const fresh = messages.filter((m) => !known.has(m.id));
        const now = underWayIn(id);
        let sending = (cachedThread(client, id)?.messages ?? []).filter(
          (m) => waiting.has(m.id) || now.has(m.id),
        );
        for (const saved of fresh) {
          const was = sentAs(sending, saved);
          if (!was) continue;
          keepRow(saved.id, was.id);
          sending = sending.filter((m) => m !== was);
        }
        // Studio leaves out text that is empty, which is known all the same.
        const conversation = { unsent: "", ...thread.conversation };
        return { ...thread, conversation, messages: [...messages, ...sending], nextBefore };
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
  /** How far each chat was read, kept apart from the list as events tell of it alone. */
  reads: () =>
    queryOptions({
      queryFn: async (): Promise<Reads> => (await api.request("GET /api/plugins/chat/reads")) ?? {},
      queryKey: chatKeys.reads,
    }),
  /** The tools chat offers, by name, with their titles. */
  tools: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/chat/tools"),
      queryKey: chatKeys.tools,
      staleTime: Infinity,
    }),
};
