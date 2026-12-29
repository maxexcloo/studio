import type { StoreChatRead } from "../../api/types.gen.ts";

/** How far a chat was read to by its last change and message, by its ID. */
export type Reads = Record<string, StoreChatRead>;

/**
 * Saves how far chats were read in one request, `wait` ms after the last change, so a reply arriving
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
    note: (chat: string, read: StoreChatRead, hold: boolean) => {
      waiting = { ...waiting, [chat]: read };
      clearTimeout(timer);
      if (!hold) timer = setTimeout(flush, wait);
    },
  };
}
