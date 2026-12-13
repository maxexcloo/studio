import { createEffect, createSignal } from "solid-js";

import type { Thread } from "../../queries/chat";
import { page } from "../shell/pages";
import { chatPrefs, saveChatPrefs } from "./current";

/** A conversation changed since it was last viewed here; one never opened has nothing to compare. */
export const isUnread = (c: { id: string; updatedAt: number }) => {
  const read = chatPrefs.read[c.id];
  return !!read && c.updatedAt > read.at;
};

/**
 * Marks the open conversation read while Chat shows, after taking note of the replies that came
 * since it was last viewed: the first of them and how many there are, until `dismiss`.
 */
export function useUnread(id: () => string, thread: () => Thread | undefined) {
  const [unread, setUnread] = createSignal<{ first: number; count: number }>();
  let viewed = "";
  createEffect(
    () => {
      const t = thread();
      const viewing = page() === "chat" && id() !== "new" && t !== undefined;
      return [viewing ? id() : "", t?.conversation.updatedAt, t?.messages?.length] as const;
    },
    ([chat, at]) => {
      if (!chat) {
        viewed = "";
        return;
      }
      const t = thread()!;
      const messages = t.messages ?? [];
      if (viewed !== chat) {
        viewed = chat;
        const from = chatPrefs.read[chat]?.message;
        const fresh =
          from === undefined
            ? []
            : messages.filter((m) => m.role === "assistant" && m.content && m.id > from);
        setUnread(fresh.length ? { first: fresh[0].id, count: fresh.length } : undefined);
      }
      saveChatPrefs({
        read: { ...chatPrefs.read, [chat]: { at: at!, message: messages.at(-1)?.id ?? 0 } },
      });
    },
  );
  return [unread, () => setUnread(undefined)] as const;
}
