import { createEffect, createSignal, onCleanup } from "solid-js";

import { page } from "../../app/pages";
import { onAccountReset } from "../../lib/account-reset";
import { noop, queryClient } from "../../queries/client";
import { usePreferences, useSavePreferences } from "../../queries/settings";
import { loadBackTo, type Reads } from "./cache";
import { type Thread, useReads, useSaveRead } from "./queries";
import { isUnread, readSaver } from "./read-saver";
import { isSending } from "./sending";

/** What has been read and is yet to be saved, which every list shows as read meanwhile. */
const [unsaved, setUnsaved] = createSignal<Reads>({}, { ownedWrite: true });
onAccountReset(() => setUnsaved({}));

/**
 * Whether a conversation changed since it was last viewed on any of the account's devices; one never
 * viewed is unread only for what changed after unread tracking began.
 */
export function useIsUnread() {
  const prefs = usePreferences();
  const reads = useReads();
  // Until the reads are in, every chat read since tracking began would show as unread.
  return (c: { id: string; updatedAt: number }) =>
    reads.isSuccess &&
    isUnread(c.updatedAt, unsaved()[c.id] ?? reads.data[c.id], prefs.data?.chatReadFrom);
}

/**
 * Marks the open conversation read while Chat shows, after taking note of the replies that came
 * since it was last viewed: the first of them and how many there are, until `dismiss`.
 */
export function useUnread(id: () => string, thread: () => Thread | undefined) {
  const prefs = usePreferences();
  const save = useSavePreferences();
  const saved = useReads();
  const saveRead = useSaveRead();
  const saver = readSaver((reads) => {
    for (const [id, read] of Object.entries(reads)) void saveRead.mutate({ id, read }).catch(noop);
    // The saved reads say so from here on, or as before if the save fails.
    setUnsaved((all) =>
      Object.fromEntries(Object.entries(all).filter(([chat, read]) => reads[chat] !== read)),
    );
  });
  const hide = () => document.hidden && saver.flush();
  addEventListener("pagehide", saver.flush);
  document.addEventListener("visibilitychange", hide);
  onCleanup(() => {
    removeEventListener("pagehide", saver.flush);
    document.removeEventListener("visibilitychange", hide);
    saver.flush();
  });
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
      const viewing = page() === "chat" && id() !== "new" && t !== undefined && saved.isSuccess;
      return [
        viewing ? id() : "",
        t?.conversation.updatedAt,
        t?.messages?.length,
        t?.conversation.status,
      ] as const;
    },
    ([chat, at, , status]) => {
      if (viewed && viewed !== chat) saver.flush();
      if (!chat) {
        viewed = "";
        setUnread(undefined);
        return;
      }
      const messages = thread()!.messages ?? [];
      const last = messages.findLast((m) => !isSending(m))?.id ?? 0;
      const read = unsaved()[chat] ?? saved.data![chat];
      if (viewed !== chat) {
        viewed = chat;
        from = read?.message;
        open = true;
        // What came since may start before the page the chat opened with.
        if (from !== undefined && (thread()!.nextBefore ?? 0) > from + 1)
          void loadBackTo(queryClient, chat, from + 1).catch(() => {});
      }
      if (open && from !== undefined) {
        const fresh = messages.filter((m) => m.role === "assistant" && m.content && m.id > from!);
        setUnread(fresh.length ? { first: fresh[0].id, count: fresh.length } : undefined);
      }
      if (read?.at !== at || read?.message !== last) {
        const now = { at: at!, message: last };
        setUnsaved((all) => ({ ...all, [chat]: now }));
        saver.note(chat, now, status === "running");
      } else if (unsaved()[chat]) saver.note(chat, read, status === "running");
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
