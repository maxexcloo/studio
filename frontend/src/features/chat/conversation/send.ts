// Starting a chat and sending a message, each shown in its thread before Studio answers.
import { flush } from "solid-js";

import { api } from "../../../api/client";
import type {
  ChatConversation,
  ChatFile,
  ChatMessage,
  StudioRequest,
} from "../../../api/types.gen";
import { queryClient } from "../../../queries/client/client";
import { chatKeys, type Thread } from "./cache";
import { changeThread } from "./queries";
import { inTurn, markSending, nextSending, replying, unless } from "./sending";

/** The browser's time zone, in which Chat reads the person's days. */
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** What a message carries: its words, pictures by media ID and stored files. */
export type Outgoing = { content: string; images?: number[]; files?: ChatFile[] };
export const asSent = ({ content, files, images }: Outgoing): ChatMessage => {
  const id = nextSending();
  // A turn of its own, so the reply before it reads as finished.
  return { content, files, id, images, role: "user", turn: `sending:${id}` };
};

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** A new chat's ID, as Studio makes them. */
const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(26)), (n) => ALPHABET[n % 32]).join("");

/**
 * Starts a chat with all its settings and its first message, in one request. It opens at once
 * under its own ID, the message showing in it; `made` fails when Studio refuses it, and there is
 * then no such chat.
 */
export function startChat(
  setup: Omit<StudioRequest<"POST /api/plugins/chat/conversations">, "id" | "message">,
  message: Outgoing,
) {
  const id = newId();
  const shown = asSent(message);
  const end = markSending(id, shown.id);
  // A setting left out here is the account's or a preset's, which the first event brings.
  const settings = Object.fromEntries(Object.entries(setup).filter(([, v]) => v != null));
  const conversation = {
    ...settings,
    id,
    model: setup.model,
    status: "running",
    title: setup.title || "New Conversation",
    updatedAt: Date.now(),
  } as ChatConversation;
  queryClient.setQueryData<Thread>(chatKeys.conversation(id), {
    conversation,
    draft: null,
    messages: [shown],
    nextAfter: 0,
  });
  flush();
  const made = inTurn(id, () =>
    api.request("POST /api/plugins/chat/conversations", {
      body: {
        ...setup,
        id,
        message: { ...message, files: message.files?.map((f) => f.id), timeZone: timeZone() },
      },
    }),
  ).finally(end);
  return { id, made };
}
/** Drops a chat Studio never made. */
export const forgetChat = (id: string) =>
  queryClient.removeQueries({ queryKey: chatKeys.conversation(id) });

/**
 * Sends a message, which shows in its thread at once and goes again if it fails. Without the shared
 * failure toast: the thread shows a failed send in place, with the text put back.
 */
export async function sendMessage(
  id: string,
  { model, steer, ...message }: Outgoing & { model?: string; steer?: boolean },
) {
  const shown = asSent(message);
  const end = markSending(id, shown.id);
  let was: ChatConversation | undefined;
  changeThread(id, (thread) => {
    was = thread.conversation;
    // While a reply runs it waits below, as Studio's queue has it.
    const queue = was.status !== "running" ? undefined : steer ? "steer" : "next";
    return {
      ...thread,
      conversation: queue ? was : replying(was),
      messages: [...(thread.messages ?? []), { ...shown, queue }],
    };
  });
  flush();
  try {
    return await inTurn(id, () =>
      api.request("POST /api/plugins/chat/conversations/{id}/messages", {
        params: { id },
        body: {
          ...message,
          files: message.files?.map((f) => f.id),
          model,
          steer,
          timeZone: timeZone(),
        },
      }),
    );
  } catch (error) {
    changeThread(id, (thread) => ({
      ...thread,
      conversation:
        was && was.status !== "running"
          ? unless(thread.conversation, was, "running")
          : thread.conversation,
      messages: thread.messages?.filter((m) => m.id !== shown.id) ?? null,
    }));
    throw error;
  } finally {
    end();
  }
}

/** A new conversation's title: the first line of its first message. */
export const titleFrom = (message: string) => {
  const line = message.trim().split("\n")[0].trim();
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
};
