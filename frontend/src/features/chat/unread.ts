import { createEffect, createSignal } from "solid-js";

import type { Thread } from "../../queries/chat";
import { usePreferences, useSavePreferences } from "../../queries/settings";
import { page } from "../shell/pages";

/**
 * Whether a conversation changed since it was last viewed on any of the account's devices; one never
 * viewed is unread only for what changed after unread tracking began.
 */
export function useIsUnread() {
  const prefs = usePreferences();
  return (c: { id: string; updatedAt: number }) => {
    const since = prefs.data?.chatRead?.[c.id]?.at ?? prefs.data?.chatReadFrom;
    return since !== undefined && c.updatedAt > since;
  };
}

/**
 * Marks the open conversation read while Chat shows, after taking note of the replies that came
 * since it was last viewed: the first of them and how many there are, until `dismiss`.
 */
export function useUnread(id: () => string, thread: () => Thread | undefined) {
  const prefs = usePreferences();
  const save = useSavePreferences();
  const [unread, setUnread] = createSignal<{ first: number; count: number }>();
  // Where the conversation was read to when it was opened; the thread may still be catching up then.
  let viewed = "";
  let from: number | undefined;
  let open = false;
  // Tracking starts the first time any device looks, so old chats do not all show as unread.
  createEffect(
    () => (prefs.isSuccess && prefs.data.chatReadFrom === undefined ? true : undefined),
    (start) => {
      if (start) void save.mutate({ chatReadFrom: Date.now() });
    },
  );
  createEffect(
    () => {
      const t = thread();
      const viewing = page() === "chat" && id() !== "new" && t !== undefined && prefs.isSuccess;
      return [viewing ? id() : "", t?.conversation.updatedAt, t?.messages?.length] as const;
    },
    ([chat, at]) => {
      if (!chat) {
        viewed = "";
        setUnread(undefined);
        return;
      }
      const messages = thread()!.messages ?? [];
      const last = messages.at(-1)?.id ?? 0;
      const read = prefs.data!.chatRead?.[chat];
      if (viewed !== chat) {
        viewed = chat;
        from = read?.message;
        open = true;
      }
      if (open && from !== undefined) {
        const fresh = messages.filter((m) => m.role === "assistant" && m.content && m.id > from!);
        setUnread(fresh.length ? { first: fresh[0].id, count: fresh.length } : undefined);
      }
      if (read?.at !== at || read?.message !== last)
        save.mutate({ chatRead: { [chat]: { at: at!, message: last } } });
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
