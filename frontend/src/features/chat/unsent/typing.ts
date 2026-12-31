import { createEffect, createSignal, onCleanup, untrack } from "solid-js";

import { connection } from "../../../queries/account/events";
import {
  fromAccount,
  isUnsaved,
  keepUnsent,
  noteUnsent,
  putBack,
  saveAllUnsent,
  saveUnsent,
  takeReturned,
  unsentText,
} from "./unsent";

/** Keeps a chat's unsent message in this browser, then on the account. */
export const saveUnsentNow = (id: string, v: string) => {
  keepUnsent(id, v);
  void saveUnsent(id);
};

/**
 * A chat's unsent text as its message box holds it, saved as typing rests and before the box goes.
 * `account` is the account's copy, and `handed` text given to a new chat from elsewhere.
 */
export function useTyping(
  chat: () => string,
  account: () => string | undefined,
  handed: () => string | false | undefined,
) {
  // Text stays local so typing never re-renders the thread. Each chat's unsent message is saved to
  // the account; this browser's copy paints it at once and the account's replaces it until typing
  // starts, unless this browser has text the account has yet to take.
  const [text, setText] = createSignal(() => handed() || untrack(() => unsentText(chat())));
  let typedIn = "",
    last = "";
  createEffect(
    () => ({ id: chat(), unsent: account() }),
    ({ id, unsent }) => {
      // Another chat is open, where nothing is typed yet.
      if (id !== last) typedIn = "";
      last = id;
      if (unsent === undefined || handed()) return;
      // Words typed here since stay, unless they were saved, then sent or cleared elsewhere. New
      // Chat's always stay: each device can be writing its own, and clearing one says nothing of them.
      if (typedIn === id && (id === "new" || unsent || isUnsaved(id))) return;
      // Text yet to be saved may be another tab's, which shows here too.
      const shown = fromAccount(id, unsent);
      typedIn = takeReturned(id, shown) ? id : "";
      setText(shown);
    },
  );
  createEffect(connection, (now) => {
    if (now === "live") saveAllUnsent();
  });
  let timer = 0;
  let pending: { id: string; text: string } | undefined;
  /** Saves now what waits for typing to rest. */
  const flush = () => {
    if (!pending) return;
    clearTimeout(timer);
    const saved = pending;
    pending = undefined;
    saveUnsentNow(saved.id, saved.text);
  };
  onCleanup(flush);
  createEffect(putBack, (back) => {
    if (back?.chat !== chat() || handed()) return;
    // What was typed since is part of it.
    clearTimeout(timer);
    pending = undefined;
    const shown = unsentText(back.chat);
    if (takeReturned(back.chat, shown)) typedIn = back.chat;
    setText(shown);
  });
  window.addEventListener("pagehide", flush);
  onCleanup(() => window.removeEventListener("pagehide", flush));
  return {
    text,
    flush,
    /** Shows text already kept as the chat's. */
    show: (v: string) => void setText(v),
    /** Whether the open chat's text was typed here since it was opened. */
    typedHere: () => typedIn === chat(),
    type: (v: string) => {
      setText(v);
      const id = chat();
      typedIn = id;
      // At once, so a message box made anew, as after an Iterate session, has every key.
      noteUnsent(id, v);
      clearTimeout(timer);
      pending = { id, text: v };
      timer = window.setTimeout(() => {
        pending = undefined;
        saveUnsentNow(id, v);
      }, 500);
    },
    /** Empties the box as its text is sent. */
    clear: () => {
      clearTimeout(timer);
      pending = undefined;
      setText("");
      keepUnsent(chat(), "");
    },
  };
}
