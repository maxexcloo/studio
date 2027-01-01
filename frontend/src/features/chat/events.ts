// Chat's events keep the conversation list, open threads, and streaming replies current.
import type { QueryClient } from "@tanstack/query-core";

import { invalidate, patch, queriesUnder } from "../../data/cache/lists.ts";
import type { StudioPlugin } from "../../data/plugins/define.ts";
import { assistantKeys } from "../../data/prompts/assistant.ts";
import {
  changedWhileReading,
  chatKeys,
  type Conversation,
  type Drafts,
  type Reads,
  setDraft,
  type Thread,
} from "./conversation/cache.ts";
import { inPages, type List, patchLists, relist } from "./conversation/lists.ts";
import { withMessage } from "./conversation/sending.ts";

type Results = { ids?: number[] };

/**
 * Changes an open thread. A load under way, of the thread or its earlier messages, read the thread before this change, so the change is
 * made again on what it brings; each change can be made twice.
 */
function patchThread(client: QueryClient, id: string, change: (thread: Thread) => Thread) {
  const key = chatKeys.conversation(id);
  const apply = () => client.setQueryData<Thread>(key, (thread) => thread && change(thread));
  apply();
  changedWhileReading(id, change);
  const query = client.getQueryCache().find({ queryKey: key, exact: true });
  if (query?.state.fetchStatus === "fetching") void query.fetch().then(apply, () => {});
}

/** Changes how far chats were read, and what a load of it under way brings, as `patchThread` does. */
function patchReads(client: QueryClient, change: (reads: Reads) => Reads) {
  const apply = () => client.setQueryData<Reads>(chatKeys.reads, (reads) => reads && change(reads));
  apply();
  const query = client.getQueryCache().find({ queryKey: chatKeys.reads, exact: true });
  if (query?.state.fetchStatus === "fetching") void query.fetch().then(apply, () => {});
}

/** Drops deleted items from the IDs of what each chat has made. */
function dropResults(client: QueryClient, ids: number[]) {
  const gone = new Set(ids);
  for (const { queryKey } of queriesUnder(client, ["plugin"]))
    if (queryKey[1] === "chat" && queryKey[2] === "results")
      patch<Results>(client, queryKey, (results) =>
        results.ids?.some((id) => gone.has(id))
          ? { ...results, ids: results.ids.filter((id) => !gone.has(id)) }
          : results,
      );
}

/** Ends a conversation's streamed draft, and the one a load under way read before it ended. */
function endDraft(client: QueryClient, id: string) {
  setDraft(client, id);
  patchThread(client, id, (thread) => {
    if (client.getQueryData<Drafts>(chatKeys.drafts)?.[id] === thread.draft) setDraft(client, id);
    return thread;
  });
}

/** Adds streamed text or reasoning to a conversation's draft, starting afresh for a new turn. */
function stream(
  client: QueryClient,
  id: string,
  turn: string,
  part: "text" | "thinking",
  text: string,
) {
  const previous = client.getQueryData<Drafts>(chatKeys.drafts)?.[id];
  const draft = previous?.turn === turn ? previous : { text: "", thinking: "", turn };
  setDraft(client, id, { ...draft, [part]: draft[part] + text });
}

/** Reads again the presets, which depend on whether the account may use uncensored models. */
function accessChanged(client: QueryClient) {
  invalidate(client, { queryKey: chatKeys.presets });
}

export default {
  events: {
    "account.changed": (_, client) => accessChanged(client),
    "group.changed": (_, client) => accessChanged(client),
    "group.default": (_, client) => accessChanged(client),
    // A deleted character leaves every chat that kept it.
    "character.deleted": ({ id }, client) => {
      for (const query of client.getQueryCache().findAll({ queryKey: chatKeys.threads }))
        patchThread(client, query.queryKey[3] as string, (thread) => ({
          ...thread,
          conversation: {
            ...thread.conversation,
            characters: thread.conversation.characters?.filter((kept) => kept !== id),
          },
        }));
    },
    "chat.conversation.changed": (conversation, client) => {
      // The list leaves out chats with nothing said yet.
      const listed = conversation.preview || conversation.cover;
      relist(client, conversation.id, listed ? conversation : undefined);
      // It says nothing of the unsent text, and holds the summary of earlier messages only as that changes.
      patchThread(client, conversation.id, (thread) => {
        const { summary, summaryTo, unsent } = thread.conversation;
        return { ...thread, conversation: { summary, summaryTo, ...conversation, unsent } };
      });
    },
    "chat.conversation.deleted": ({ id }, client) => {
      relist(client, id);
      setDraft(client, id);
      client.removeQueries({ queryKey: chatKeys.conversation(id) });
      patchReads(client, ({ [id]: _, ...rest }) => rest);
    },
    "chat.delta": ({ conversationId, text, turn }, client) =>
      stream(client, conversationId, turn, "text", text),
    // A reply being written again starts from nothing.
    "chat.draft.dropped": ({ conversationId }, client) => endDraft(client, conversationId),
    "chat.message": ({ conversationId, message }, client) => {
      // The saved message replaces the text streamed for it.
      if (message.role === "assistant") endDraft(client, conversationId);
      // A queued message comes again when it is sent into the running turn.
      patchThread(client, conversationId, (thread) => {
        const messages = thread.messages ?? [];
        // One before what the thread has read comes with its page.
        const unread =
          message.id < (thread.nextBefore ?? 0) && !messages.some((each) => each.id === message.id);
        return unread ? thread : { ...thread, messages: withMessage(messages, message) };
      });
    },
    "chat.messages.deleted": ({ conversationId, ids }, client) =>
      patchThread(client, conversationId, (thread) => ({
        ...thread,
        messages: thread.messages?.filter((message) => !ids?.includes(message.id)) ?? null,
      })),
    "chat.read": ({ at, conversationId, message }, client) =>
      patchReads(client, (reads) => ({ ...reads, [conversationId]: { at, message } })),
    // Regenerating or editing replaces a conversation's messages after a point; queued ones still wait.
    "chat.messages.removed": ({ after, conversationId }, client) =>
      patchThread(client, conversationId, (thread) => ({
        ...thread,
        messages:
          thread.messages?.filter((message) => message.id <= after || message.queue) ?? null,
        // What takes their place comes as events, so the page before starts from there.
        nextBefore: thread.nextBefore && after ? Math.min(thread.nextBefore, after + 1) : 0,
      })),
    // Sent or cleared, on this device or another. Read again rather than emptied, as this may be heard
    // late, after text saved since.
    "chat.unsent.cleared": ({ conversationId }, client) => {
      const queryKey = chatKeys.conversation(conversationId);
      if (client.getQueryData<Thread>(queryKey)?.conversation.unsent)
        void client.refetchQueries({ exact: true, queryKey });
    },
    "gallery.purged": ({ ids }, client) => dropResults(client, ids ?? []),
    // What a chat makes joins what it has made as it finishes, for its viewer and its counts.
    "media.created": ({ hidden, id, origin, originRef }, client) => {
      if (hidden || origin !== "chat" || !originRef) return;
      patch<Results>(client, chatKeys.results(originRef), (results) =>
        results.ids?.includes(id) ? results : { ...results, ids: [...(results.ids ?? []), id] },
      );
    },
    "media.deleted": ({ id }, client) => dropResults(client, [id]),
    // The messages a chat offers leave out what the person now never wants.
    "taste.changed": ({ action }, client) => {
      if (action !== "preferences") return;
      invalidate(client, {
        queryKey: chatKeys.threads,
        predicate: ({ state }) => !!(state.data as Thread | undefined)?.conversation.next?.length,
      });
      invalidate(client, { queryKey: chatKeys.conversations });
      invalidate(client, { queryKey: chatKeys.search() });
    },
    "chat.thinking": ({ conversationId, text, turn }, client) =>
      stream(client, conversationId, turn, "thinking", text),
    "chat.presets.changed": (_, client) => {
      invalidate(client, { queryKey: chatKeys.presets });
      // The text models list presets among them.
      invalidate(client, { queryKey: assistantKeys.models });
    },
    "chat.turn": ({ conversationId, error, status, turn }, client) => {
      if (status !== "running") endDraft(client, conversationId);
      // A finished turn changes only the conversation's status and error.
      const settle = (conversation: Conversation) =>
        conversation.id === conversationId && conversation.turn === turn
          ? { ...conversation, error, status }
          : conversation;
      const settleAll = (list: List | undefined) => inPages(list, (items) => items.map(settle));
      patchLists(client, chatKeys.conversations, settleAll);
      patchLists(client, chatKeys.search(), settleAll);
      patchThread(client, conversationId, (thread) => ({
        ...thread,
        conversation: settle(thread.conversation),
      }));
    },
  },
  id: "chat",
} satisfies StudioPlugin;
