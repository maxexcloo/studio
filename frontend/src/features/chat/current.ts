import { createSignal } from "solid-js";

import type { ChatConversation, ChatMessage } from "../../api/types.gen";
import { persisted } from "../../lib/persisted";

/** The open conversation; "new" is a chat not yet started, unset opens the latest. */
export const [current, setCurrent] = createSignal<string>();
/** The chat the page shows while another page or the phone list covers it, which a swipe onto Chat opens. */
export const [shown, setShown] = createSignal<string>();
/** The last chat models picked, newest first, the image and video models chats generate on, and each conversation's unsent draft. */
export const [chatPrefs, saveChatPrefs] = persisted("chat", {
  model: "",
  recent: [] as string[],
  imageModel: "",
  videoModel: "",
  /** Chats that make no pictures or videos, "new" for the one not yet made. */
  plain: [] as string[],
  drafts: {} as Record<string, string>,
});
export const saveDraft = (id: string, text: string) =>
  saveChatPrefs({ drafts: { ...chatPrefs.drafts, [id]: text } });

/** Delete is asked once, by the dialogs Chat mounts, from the list, its selection and the thread. */
export const [deleting, setDeleting] = createSignal<ChatConversation[]>();
/** The message whose Delete is being confirmed in the open thread. */
export const [deletingMessage, setDeletingMessage] = createSignal<ChatMessage>();
/** The message a key asked to edit, which its bubble opens for editing. */
export const [editAsked, askEdit] = createSignal<number>();
/** The message a search result opens its chat at. */
export const [jump, setJump] = createSignal<{ chat: string; message: number }>();
