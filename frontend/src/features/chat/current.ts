import { createSignal } from "solid-js";

import type { ChatConversation, ChatMessage } from "../../api/types.gen";
import { persisted } from "../../lib/persisted";

/** The open conversation; "new" is a chat not yet started, unset opens the latest. */
export const [current, setCurrent] = createSignal<string>();
/** The chat the page shows while another page or the phone list covers it, which a swipe onto Chat opens. */
export const [shown, setShown] = createSignal<string>();
/** The last chat model picked, the image and video models chats generate on, and each conversation's unsent draft. */
export const [chatPrefs, saveChatPrefs] = persisted("chat", {
  model: "",
  imageModel: "",
  videoModel: "",
  drafts: {} as Record<string, string>,
});
export const saveDraft = (id: string, text: string) =>
  saveChatPrefs({ drafts: { ...chatPrefs.drafts, [id]: text } });

/** Rename and Delete are asked once, by the dialogs Chat mounts, from the list, its selection and the thread. */
export const [renaming, setRenaming] = createSignal<ChatConversation>();
export const [deleting, setDeleting] = createSignal<ChatConversation[]>();
/** The message whose Delete is being confirmed in the open thread. */
export const [deletingMessage, setDeletingMessage] = createSignal<ChatMessage>();
