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
  // Where the conversation was read to when it was opened; the thread may still be catching up then.
  let viewed = "";
  let from: number | undefined;
  let open = false;
  createEffect(
    () => {
      const t = thread();
      const viewing = page() === "chat" && id() !== "new" && t !== undefined;
      return [viewing ? id() : "", t?.conversation.updatedAt, t?.messages?.length] as const;
    },
    ([chat, at]) => {
      if (!chat) {
        viewed = "";
        setUnread(undefined);
        return;
      }
      const messages = thread()!.messages ?? [];
      if (viewed !== chat) {
        viewed = chat;
        from = chatPrefs.read[chat]?.message;
        open = true;
      }
      if (open && from !== undefined) {
        const fresh = messages.filter((m) => m.role === "assistant" && m.content && m.id > from!);
        setUnread(fresh.length ? { first: fresh[0].id, count: fresh.length } : undefined);
      }
      saveChatPrefs({
        read: { ...chatPrefs.read, [chat]: { at: at!, message: messages.at(-1)?.id ?? 0 } },
      });
    },
  );
  return [
    unread,
    () => {
      open = false;
      setUnread(undefined);
    },
  ] as const;
}
