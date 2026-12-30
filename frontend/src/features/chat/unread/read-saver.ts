import type { ChatRead } from "../../../api/types.gen.ts";
import type { Reads } from "../conversation/cache.ts";

/**
 * Whether a chat changed since it was read; one never read is unread only for what changed after
 * unread tracking began.
 */
export const isUnread = (updatedAt: number, read?: ChatRead, from?: number) => {
  const since = read?.at ?? from;
  return since !== undefined && updatedAt > since;
};

/**
 * Saves how far chats were read together, `wait` ms after the last change, so a reply arriving
 * message by message doesn't send one for each; `hold` keeps a chat's until its reply ends. `flush`
 * saves at once, as when the reader leaves.
 */
export function readSaver(save: (reads: Reads) => void, wait = 1000) {
  let waiting: Reads = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    const reads = waiting;
    waiting = {};
    if (Object.keys(reads).length) save(reads);
  };
  return {
    flush,
    note: (chat: string, read: ChatRead, hold: boolean) => {
      waiting = { ...waiting, [chat]: read };
      clearTimeout(timer);
      if (!hold) timer = setTimeout(flush, wait);
    },
  };
}
