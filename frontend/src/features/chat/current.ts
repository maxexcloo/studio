import { createSignal } from "solid-js";

import type { ChatConversation, ChatMessage } from "../../api/types.gen";
import { persisted } from "../../lib/persisted";

/** The open conversation; "new" is a chat not yet started, unset opens the latest. */
export const [current, setCurrent] = createSignal<string>();
/** The last model picked, each conversation's unsent draft, and what each was last seen at: its update time and last message. */
export const [chatPrefs, saveChatPrefs] = persisted("chat", {
  model: "",
  drafts: {} as Record<string, string>,
  read: {} as Record<string, { at: number; message: number }>,
});
export const saveDraft = (id: string, text: string) =>
  saveChatPrefs({ drafts: { ...chatPrefs.drafts, [id]: text } });

/** Rename and Delete are asked once, by the dialogs Chat mounts, from the list, its selection and the thread. */
export const [renaming, setRenaming] = createSignal<ChatConversation>();
export const [deleting, setDeleting] = createSignal<ChatConversation[]>();
/** The message whose Delete is being confirmed in the open thread. */
export const [deletingMessage, setDeletingMessage] = createSignal<ChatMessage>();
