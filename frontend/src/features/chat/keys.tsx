import type { ChatMessage } from "../../api/types.gen";
import { chatKeys, type Thread } from "../../data/plugins/chat/queries";
import { copy } from "../../lib/clipboard";
import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";
import { queryClient } from "../../queries/client";
import { shown } from "./current";
import { focusChatSearch } from "./list";
import { useOpenChat } from "./rows";

/** A chat's messages as last read, for keys that act on the latest. */
export const messagesOf = (id: string): ChatMessage[] =>
  queryClient.getQueryData<Thread>(chatKeys.conversation(id))?.messages ?? [];

/** Chat's keys; the message box handles Stop and Edit itself. */
export function ChatKeys() {
  const openChat = useOpenChat();
  const k = SHORTCUTS.Chat;
  useShortcuts("Chat", [
    { ...k.search, inFields: true, run: focusChatSearch },
    { ...k.newChat, inFields: true, run: () => openChat("new") },
    {
      ...k.copy,
      inFields: true,
      run: () => {
        const id = shown();
        const reply = id && messagesOf(id).findLast((m) => m.role === "assistant" && m.content);
        if (reply) void copy(reply.content!);
      },
    },
    k.stop,
    k.edit,
  ]);
  return null;
}
