import { createSignal } from "solid-js";

import { api, StudioError } from "../../../api/client";
import type { StorePreferences } from "../../../api/types.gen";
import { keys } from "../../../data/cache/queries";
import { accountKey } from "../../../lib/saved/account";
import { onAccountReset } from "../../../lib/saved/account-reset";
import { persisted } from "../../../lib/saved/persisted";
import { patchCached } from "../../../queries/account/settings";
import { queryClient } from "../../../queries/client/client";
import { chatKeys, type Thread } from "../conversation/cache";
import { sent } from "../conversation/sending";

// Each chat's unsent message, "new" being the chat not yet started, is kept in this browser and on
// the account. Text typed in this browser stays until it is sent or the account has it:
// `unsaved` marks the chats whose text the account has yet to take, which it prefers to
// the account's copy. All of it is read from plain copies, never the store: a mutation under way
// can hold the store's writes, and text read from it then was the older text, saved over the newer.

// Before the listener for other tabs below, which reads what this one's has just taken in.
const [, keep, kept] = persisted("chat", {
  drafts: {} as Record<string, string>,
  unsaved: {} as Record<string, true>,
});

/**
 * What was typed in this tab and the account has yet to take, from the first key on, so a message
 * box made anew shows it and another tab's save doesn't replace it. `stored` once typing rested and
 * this browser's storage took it, for its other tabs to show, send or clear.
 */
const typed = new Map<string, { text: string; stored: boolean }>();
/**
 * What the account last had of each chat's text, as far as this tab knows. Only that is cleared, as
 * another device may have saved more since.
 */
const accountHad = new Map<string, string>();
/** Text put back in a chat after a failed send, until its message box shows it as this person's own. */
const returned = new Map<string, string>();
/** Notes text put back in a chat, which then stays in its open message box as if typed there. */
export const noteReturned = (id: string, text: string) => void returned.set(id, text);
/** Whether `text`, as a chat's message box now shows it, was put back there; told once. */
export function takeReturned(id: string, text: string) {
  const own = returned.get(id) === text;
  returned.delete(id);
  return own;
}
/** A chat whose text was put back after a failed send, for the message box now open on it to show. */
export const [putBack, setPutBack] = createSignal<{ chat: string }>();
onAccountReset(() => {
  typed.clear();
  accountHad.clear();
  returned.clear();
  setPutBack(undefined);
});

// Another tab that empties a chat's text has sent or cleared it, and one that takes its mark off has
// saved it, so the text stored here is no longer unsent. Keys not yet stored are newer than either.
window.addEventListener("storage", (e) => {
  if (e.key !== accountKey("chat")) return;
  const { drafts, unsaved } = kept();
  for (const [id, { stored }] of typed)
    if (stored && (!unsaved[id] || !drafts[id])) typed.delete(id);
});

/** A chat's unsent message as this browser has it. */
export const unsentText = (id: string) => typed.get(id)?.text ?? kept().drafts[id] ?? "";
/** Whether this browser has text of a chat's that the account has yet to take. */
export const isUnsaved = (id: string) => typed.has(id) || !!kept().unsaved[id];
/**
 * What a chat's message box shows now the account's copy is `text`: that, unless this browser has
 * text it has yet to take. This browser's own copy follows, as one sent from another device would
 * otherwise show again.
 */
export function fromAccount(id: string, text: string) {
  accountHad.set(id, text);
  if (isUnsaved(id)) return unsentText(id);
  const { drafts } = kept();
  if ((drafts[id] ?? "") !== text) keep({ drafts: { ...drafts, [id]: text } });
  return text;
}
/** Notes a chat's text at each key; `keepUnsent` stores it once typing rests. */
export const noteUnsent = (id: string, text: string) => void typed.set(id, { text, stored: false });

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
  typed.set(id, { text, stored: true });
  const { drafts, unsaved } = kept();
  keep({ drafts: { ...drafts, [id]: text }, unsaved: { ...unsaved, [id]: true } });
  patchUnsent(id, text);
}

/** Takes the mark off text the account now has, unless more was typed since, whose own save comes next. */
function markSaved(id: string, text: string) {
  if (unsentText(id) !== text || typed.get(id)?.stored === false) return;
  // A read under way may have left Studio before the save, and brings the text it replaced; one it
  // is given up for is waited on in turn.
  const query = queryClient.getQueryCache().find({ queryKey: cacheKey(id), exact: true });
  if (query?.state.fetchStatus === "fetching") {
    const again = () => markSaved(id, text);
    return void query.fetch().then(again, again);
  }
  typed.delete(id);
  const { drafts, unsaved } = kept();
  // Another tab's text, stored since and yet to be saved, keeps its place and its mark.
  if (unsaved[id] && drafts[id] !== text) return;
  const { [id]: _, ...rest } = unsaved;
  keep({ drafts: { ...drafts, [id]: text }, unsaved: rest });
  // A chat's text is told of only as it is cleared; the account's events keep New Chat's, another
  // device's newer one too.
  if (id !== "new") patchUnsent(id, text);
}

/** Forgets a chat's unsent message, as of one Studio refused to make. */
export function forgetUnsent(id: string) {
  typed.delete(id);
  const { [id]: _, ...drafts } = kept().drafts;
  const { [id]: __, ...unsaved } = kept().unsaved;
  keep({ drafts, unsaved });
}

const save = async (id: string, text: string): Promise<unknown> => {
  if (id === "new") return api.request("PATCH /api/preferences", { body: { chatDraft: text } });
  // A chat just started has somewhere to keep it once Studio has made it.
  await sent(id);
  return api.request("PUT /api/plugins/chat/conversations/{id}/draft", {
    params: { id },
    body: { unsent: text, was: text ? undefined : accountHad.get(id) },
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
      accountHad.set(id, text);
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
  for (const id of new Set([...typed.keys(), ...Object.keys(kept().unsaved)])) void saveUnsent(id);
};
