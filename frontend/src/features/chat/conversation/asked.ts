// What one part of Chat asks another to do: open a dialog, edit a message, go to one, take some words.
import { createSignal } from "solid-js";

import type { ChatConversation, ChatMessage } from "../../../api/types.gen";
import { onAccountReset } from "../../../lib/saved/account-reset";

/** Delete is asked once, by the dialogs Chat mounts, from the list, its selection and the thread. */
export const [deleting, setDeleting] = createSignal<ChatConversation[]>();
/** The message whose Delete is being confirmed in the open thread. */
export const [deletingMessage, setDeletingMessage] = createSignal<ChatMessage>();
/** The message whose Regenerate With picker is open in the thread. */
export const [regeneratingMessage, setRegeneratingMessage] = createSignal<ChatMessage>();
/** The message a key asked to edit, which its bubble opens for editing. */
export const [editAsked, askEdit] = createSignal<number>();
/** The message a search result opens its chat at. */
export const [jump, setJump] = createSignal<{ chat: string; message: number }>();
/** Text picked from an assistant question pill, until that chat's input box takes it, without sending. */
export const [draftPicked, pickDraft] = createSignal<{ chat: string; text: string }>();

onAccountReset(() => {
  askEdit(undefined);
  pickDraft(undefined);
  setDeleting(undefined);
  setDeletingMessage(undefined);
  setJump(undefined);
  setRegeneratingMessage(undefined);
});
