import { api, StudioError } from "../../api/client";
import type { StorePreferences } from "../../api/types.gen";
import { savedChatPrefs, saveChatPrefs } from "../../app/chat-prefs";
import { keys } from "../../data/core";
import { onAccountReset } from "../../lib/account-reset";
import { queryClient } from "../../queries/client";
import { patchCached } from "../../queries/settings";
import { chatKeys, type Thread } from "./cache";
import { sent } from "./sending";

// Each chat's unsent message, "new" being the chat not yet started, is kept in this browser and on
// the account. Text typed in this browser stays until it is sent or the account has it:
// `chatPrefs.unsaved` marks the chats whose text the account has yet to take, which it prefers to
// the account's copy. All of it is read from plain copies, never the store: a mutation under way
// can hold the store's writes, and text read from it then was the older text, saved over the newer.

/**
 * What was typed in this tab and the account has yet to take, from the first key on, so a message
 * box made anew shows it and another tab's save doesn't replace it.
 */
const typed = new Map<string, string>();
onAccountReset(() => typed.clear());

/** A chat's unsent message as this browser has it. */
export const unsentText = (id: string) => typed.get(id) ?? savedChatPrefs().drafts[id] ?? "";
/** Whether this browser has text of a chat's that the account has yet to take. */
export const isUnsaved = (id: string) => typed.has(id) || !!savedChatPrefs().unsaved[id];
/** Notes a chat's text at each key; `keepUnsent` stores it once typing rests. */
export const noteUnsent = (id: string, text: string) => void typed.set(id, text);

const cacheKey = (id: string) => (id === "new" ? keys.preferences : chatKeys.conversation(id));
/** Has the cached copy follow, since returning to the chat reads it again. */
function patchUnsent(id: string, text: string) {
  if (id === "new")
    patchCached<StorePreferences>(keys.preferences, (p) => ({ ...p, chatDraft: text }));
  else
    patchCached<Thread>(chatKeys.conversation(id), (thread) => ({
      ...thread,
      conversation: { ...thread.conversation, unsent: text },
    }));
}

/** Keeps a chat's unsent message in this browser, marked until the account has it. */
export function keepUnsent(id: string, text: string) {
  noteUnsent(id, text);
  const { drafts, unsaved } = savedChatPrefs();
  saveChatPrefs({ drafts: { ...drafts, [id]: text }, unsaved: { ...unsaved, [id]: true } });
  patchUnsent(id, text);
}

/** Takes the mark off text the account now has, unless more was typed since, whose own save comes next. */
function markSaved(id: string, text: string) {
  if (unsentText(id) !== text) return;
  // A read under way may have left Studio before the save, and brings the text it replaced; one it
  // is given up for is waited on in turn.
  const query = queryClient.getQueryCache().find({ queryKey: cacheKey(id), exact: true });
  if (query?.state.fetchStatus === "fetching") {
    const again = () => markSaved(id, text);
    return void query.fetch().then(again, again);
  }
  typed.delete(id);
  const { drafts, unsaved } = savedChatPrefs();
  const { [id]: _, ...rest } = unsaved;
  saveChatPrefs({ drafts: { ...drafts, [id]: text }, unsaved: rest });
  // Nothing tells of a chat's text; the account's events keep New Chat's, another device's newer one too.
  if (id !== "new") patchUnsent(id, text);
}

/** Forgets a chat's unsent message, as of one Studio refused to make. */
export function forgetUnsent(id: string) {
  typed.delete(id);
  const { [id]: _, ...drafts } = savedChatPrefs().drafts;
  const { [id]: __, ...unsaved } = savedChatPrefs().unsaved;
  saveChatPrefs({ drafts, unsaved });
}

const save = async (id: string, text: string): Promise<unknown> => {
  if (id === "new") return api.request("PATCH /api/preferences", { body: { chatDraft: text } });
  // A chat just started has somewhere to keep it once Studio has made it.
  await sent(id);
  return api.request("PUT /api/plugins/chat/conversations/{id}/draft", {
    params: { id },
    body: { unsent: text },
  });
};

let saving: Promise<void> = Promise.resolve();
/**
 * Saves a chat's unsent message to the account, so it shows on every device. Saves go one at a time,
 * each with the newest text, so an older one never lands last. A failed one stays marked.
 */
export function saveUnsent(id: string) {
  saving = saving.then(async () => {
    if (!isUnsaved(id)) return;
    const text = unsentText(id);
    try {
      await save(id, text);
    } catch (error) {
      // A deleted chat has nowhere to keep it.
      if (!(error instanceof StudioError && error.status === 404)) return;
    }
    markSaved(id, text);
  });
  return saving;
}

/** Sends again what the account has yet to take, as on a load or once the connection returns. */
export const saveAllUnsent = () => {
  for (const id of new Set([...typed.keys(), ...Object.keys(savedChatPrefs().unsaved)]))
    void saveUnsent(id);
};
