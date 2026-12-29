import { flush } from "solid-js";

import { api, StudioError } from "../../api/client";
import type { StorePreferences } from "../../api/types.gen";
import { chatPrefs, saveChatPrefs } from "../../app/chat-prefs";
import { keys } from "../../data/core";
import { patchCached } from "../../queries/settings";
import { chatKeys, type Thread } from "./cache";
import { sent } from "./sending";

// Each chat's unsent message, "new" being the chat not yet started, is kept in this browser and on
// the account. `chatPrefs.unsaved` marks the chats whose text the account has yet to take, which it
// prefers to the account's copy.

/** Keeps a chat's unsent message in this browser, marked until the account has it. */
export function keepUnsent(id: string, text: string) {
  // Reads what an earlier save this moment wrote.
  flush();
  saveChatPrefs({
    drafts: { ...chatPrefs.drafts, [id]: text },
    unsaved: { ...chatPrefs.unsaved, [id]: true },
  });
  flush();
  // The open chat's cached copy follows, since returning to the chat reads it again.
  if (id === "new")
    patchCached<StorePreferences>(keys.preferences, (p) => ({ ...p, chatDraft: text }));
  else
    patchCached<Thread>(chatKeys.conversation(id), (thread) => ({
      ...thread,
      conversation: { ...thread.conversation, unsent: text },
    }));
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
    flush();
    if (!chatPrefs.unsaved[id]) return;
    const text = chatPrefs.drafts[id] ?? "";
    try {
      await save(id, text);
    } catch (error) {
      // A deleted chat has nowhere to keep it.
      if (!(error instanceof StudioError && error.status === 404)) return;
    }
    flush();
    // More may have been typed since, whose own save comes next.
    if (chatPrefs.drafts[id] !== text) return;
    const { [id]: _, ...unsaved } = chatPrefs.unsaved;
    saveChatPrefs({ unsaved });
  });
  return saving;
}

/** Sends again what the account has yet to take, as on a load or once the connection returns. */
export const saveAllUnsent = () => {
  for (const id of Object.keys(chatPrefs.unsaved)) void saveUnsent(id);
};
