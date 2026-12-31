import { StudioError } from "../../../api/client";
import { persisted } from "../../../lib/saved/persisted";
import { onEvent } from "../../../queries/account/events";
import { queryClient } from "../../../queries/client/client";
import { chatQueries } from "../conversation/cache";

/** How long words wait for an edit no one goes back to, as its message or chat may have gone meanwhile. */
const KEPT = 30 * 24 * 60 * 60_000;
// The words typed into the edit of a message already sent. They stay in this browser until Studio has
// taken them or the edit is cancelled, so a reload, or leaving the chat, brings the editor back with
// them. Read from the plain copy, as `unsent.ts` does.
const [, save, saved] = persisted("chat-edits", {
  words: {} as Record<string, { at: number; text: string }>,
});
const keyOf = (chat: string, message: number) => `${chat}/${message}`;

export const keptEdit = (chat: string, message: number): string | undefined =>
  saved().words[keyOf(chat, message)]?.text;

const forget = (gone: (key: string) => boolean) => {
  const all = Object.entries(saved().words);
  const words = all.filter(([key, { at }]) => !gone(key) && at > Date.now() - KEPT);
  if (words.length < all.length) save({ words: Object.fromEntries(words) });
};
export const keepEdit = (chat: string, message: number, text: string) => {
  save({ words: { ...saved().words, [keyOf(chat, message)]: { at: Date.now(), text } } });
  forget(() => false);
};
export const forgetEdit = (chat: string, message: number) =>
  forget((key) => key === keyOf(chat, message));
const forgetChat = (chat: string) => forget((key) => key.startsWith(`${chat}/`));
onEvent("chat.conversation.deleted", ({ id }) => forgetChat(id));
onEvent("chat.messages.deleted", ({ conversationId, ids }) => {
  for (const id of ids ?? []) forgetEdit(conversationId, id);
});
// As Chat loads: words past their time go, and so do those of chats deleted before it could hear.
forget(() => false);
for (const chat of new Set(Object.keys(saved().words).map((key) => key.split("/")[0]!)))
  queryClient.fetchQuery(chatQueries.conversation(chat)).catch((error: unknown) => {
    if (error instanceof StudioError && error.status === 404) forgetChat(chat);
  });
