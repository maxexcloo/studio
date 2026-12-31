// The chats and Iterate sessions of one list: the chats a page at a time as Studio sorts them, every session known.
import type { ChatConversation } from "../../../api/types.gen";
import { collate } from "../../../lib/lists/sort";
import type { Trail } from "../../iterate/steps";

/** One row of the list, by a chat's ID or a session's ref. */
export type Entry = { id: string; name: string; at: number; pinned: boolean } & (
  | { chat: ChatConversation; trail?: undefined }
  | { trail: Trail; chat?: undefined }
);

export const ofChat = (chat: ChatConversation): Entry => ({
  id: chat.id,
  name: chat.title,
  at: chat.updatedAt,
  pinned: !!chat.pinned,
  chat,
});
export const ofTrail = (trail: Trail): Entry => ({
  id: trail.ref,
  name: trail.name,
  at: trail.latest,
  pinned: trail.pinned,
  trail,
});

/** Whether the first comes before the second, in the sorts that chats and sessions share. */
const BEFORE: Record<string, (a: Entry, b: Entry) => boolean> = {
  "": (a, b) => a.at >= b.at,
  activeReverse: (a, b) => a.at <= b.at,
  name: (a, b) => collate(a.name, b.name) <= 0,
  nameReverse: (a, b) => collate(a.name, b.name) >= 0,
};

/** Two sorted lists as one. While `more` chats are to come, it stops where the next of them may go. */
function merge(chats: Entry[], trails: Entry[], sort: string, more: boolean) {
  const before = BEFORE[sort] ?? BEFORE[""]!;
  const out: Entry[] = [];
  let i = 0;
  for (const chat of chats) {
    while (trails[i] && !before(chat, trails[i]!)) out.push(trails[i++]!);
    out.push(chat);
  }
  return more ? out : [...out, ...trails.slice(i)];
}

/**
 * Chats and sessions together, each sorted already: the pinned, then the rest. While `more` chats are
 * to come, a session that may belong after one of them waits for it.
 */
export function together(chats: Entry[], trails: Entry[], sort: string, more: boolean) {
  const pinned = (e: Entry) => e.pinned,
    rest = (e: Entry) => !e.pinned;
  // Pinned chats come first, so one that isn't says they are all here.
  const others = chats.filter(rest);
  return [
    ...merge(chats.filter(pinned), trails.filter(pinned), sort, more && !others.length),
    ...merge(others, trails.filter(rest), sort, more),
  ];
}

/** What Select All ticks of a list: every entry in it. */
export const everyId = (entries: Entry[]) => new Set(entries.map((e) => e.id));
/** The chats and sessions ticked in a list, which are what Delete removes. */
export const ticked = (entries: Entry[], ids: ReadonlySet<string>) => {
  const on = entries.filter((e) => ids.has(e.id));
  return {
    chats: on.flatMap((e) => (e.chat ? [e.chat] : [])),
    trails: on.flatMap((e) => (e.trail ? [e.trail] : [])),
  };
};
