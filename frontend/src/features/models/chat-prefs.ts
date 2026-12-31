import { accountKey } from "../../lib/saved/account";
import { parse, persisted } from "../../lib/saved/persisted";

/** The chat models picked lately, newest first, which were first kept with Chat's unsent text. */
export const [chatPrefs, saveChatPrefs] = persisted("chat-models", {
  recent: (parse(localStorage.getItem(accountKey("chat"))).recent ?? []) as string[],
});
