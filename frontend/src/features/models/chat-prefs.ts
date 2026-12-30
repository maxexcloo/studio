import { persisted } from "../../lib/saved/persisted";

/** The chat models picked lately, newest first, and each conversation's unsent draft (`unsent.ts`). */
export const [chatPrefs, saveChatPrefs, savedChatPrefs] = persisted("chat", {
  recent: [] as string[],
  drafts: {} as Record<string, string>,
  unsaved: {} as Record<string, true>,
});
