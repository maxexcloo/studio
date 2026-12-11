// Chat's events keep the conversation list, open threads, streaming replies, next steps and
// recreations current.
import type { InfiniteData, QueryClient } from "@tanstack/query-core";

import type { StudioPlugin } from "../define.ts";
import {
  chatKeys,
  type Conversation,
  type ConversationPage,
  type Drafts,
  type NextSteps,
  type Recreation,
  type Thread,
} from "./queries.ts";

type List = InfiniteData<ConversationPage, string | undefined>;

const inPages = (list: List | undefined, change: (items: Conversation[]) => Conversation[]) =>
  list && {
    ...list,
    pages: list.pages.map((page) => ({ ...page, items: change(page.items ?? []) })),
  };

/**
 * Drops a conversation from every loaded page of the list and of each search, and when it changed
 * puts it first in the list and back in place in a search, whose query decides what it holds.
 */
function relist(client: QueryClient, id: string, changed?: Conversation) {
  client.setQueriesData<List>({ queryKey: chatKeys.search() }, (list) =>
    inPages(list, (items) =>
      items.flatMap((each) => (each.id !== id ? [each] : changed ? [changed] : [])),
    ),
  );
  client.setQueryData<List>(chatKeys.conversations, (list) => {
    const pages = inPages(list, (items) => items.filter((each) => each.id !== id))?.pages;
    if (!list || !pages) return list;
    if (changed && pages[0])
      pages[0] = { ...pages[0], items: [changed, ...(pages[0].items ?? [])] };
    return { ...list, pages };
  });
}

function setDraft(client: QueryClient, id: string, draft?: Drafts[string]) {
  client.setQueryData<Drafts>(chatKeys.drafts, (drafts = {}) => {
    const { [id]: _, ...rest } = drafts;
    return draft ? { ...rest, [id]: draft } : rest;
  });
}

// Conversations whose current reply this session has seen begin: a reply already under way when
// the page opened would show a draft starting mid-sentence, so it waits for its saved message.
const begun = new Set<string>();

/** Adds streamed text or reasoning to a conversation's draft, starting afresh for a new turn. */
function stream(
  client: QueryClient,
  id: string,
  turn: string,
  part: "text" | "thinking",
  text: string,
) {
  if (!begun.has(id)) return;
  const previous = client.getQueryData<Drafts>(chatKeys.drafts)?.[id];
  const draft = previous?.turn === turn ? previous : { text: "", thinking: "", turn };
  setDraft(client, id, { ...draft, [part]: draft[part] + text });
}

export default {
  events: {
    "chat.conversation.changed": (conversation, client) => {
      relist(client, conversation.id, conversation);
      client.setQueryData<Thread>(
        chatKeys.conversation(conversation.id),
        (thread) => thread && { ...thread, conversation },
      );
    },
    "chat.conversation.deleted": ({ id }, client) => {
      relist(client, id);
      setDraft(client, id);
      client.removeQueries({ queryKey: chatKeys.conversation(id) });
    },
    "chat.delta": ({ conversationId, text, turn }, client) =>
      stream(client, conversationId, turn, "text", text),
    "chat.message": ({ conversationId, message }, client) => {
      begun.add(conversationId);
      // The saved message replaces the text streamed for it.
      if (message.role === "assistant") setDraft(client, conversationId);
      client.setQueryData<Thread>(chatKeys.conversation(conversationId), (thread) => {
        if (!thread || thread.messages?.some((each) => each.id === message.id)) return thread;
        return { ...thread, messages: [...(thread.messages ?? []), message] };
      });
    },
    "chat.messages.deleted": ({ conversationId, ids }, client) =>
      client.setQueryData<Thread>(
        chatKeys.conversation(conversationId),
        (thread) =>
          thread && {
            ...thread,
            messages: thread.messages?.filter((message) => !ids?.includes(message.id)) ?? null,
          },
      ),
    // Regenerating or editing replaces a conversation's messages after a point.
    "chat.messages.removed": ({ after, conversationId }, client) =>
      client.setQueryData<Thread>(
        chatKeys.conversation(conversationId),
        (thread) =>
          thread && {
            ...thread,
            messages: thread.messages?.filter((message) => message.id <= after) ?? null,
          },
      ),
    "chat.thinking": ({ conversationId, text, turn }, client) =>
      stream(client, conversationId, turn, "thinking", text),
    // Next steps written in the background fill the viewer's menus, or say why they can't.
    "chat.next-steps": (written, client) =>
      client.setQueryData<NextSteps>(chatKeys.nextSteps(written.mediaId, written.mode), written),
    // A prompt written in the background to recreate an item, or why it couldn't be.
    "chat.recreation": (written, client) =>
      client.setQueryData<Recreation>(chatKeys.recreation(written.mediaId, written.model), written),
    "chat.turn": ({ conversationId, error, status, turn }, client) => {
      if (status !== "running") {
        begun.delete(conversationId);
        setDraft(client, conversationId);
      }
      // A finished turn changes only the conversation's status and error.
      const settle = (conversation: Conversation) =>
        conversation.id === conversationId && conversation.turn === turn
          ? { ...conversation, error, status }
          : conversation;
      const settleAll = (list: List | undefined) => inPages(list, (items) => items.map(settle));
      client.setQueryData<List>(chatKeys.conversations, settleAll);
      client.setQueriesData<List>({ queryKey: chatKeys.search() }, settleAll);
      client.setQueryData<Thread>(
        chatKeys.conversation(conversationId),
        (thread) => thread && { ...thread, conversation: settle(thread.conversation) },
      );
    },
  },
  id: "chat",
} satisfies StudioPlugin;
