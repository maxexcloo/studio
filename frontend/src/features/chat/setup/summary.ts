import { type ChatConversation, MAX_CHAT_INSTRUCTIONS } from "../../../api/types.gen";
import { reportError } from "../../../queries/client/client";
import { askText } from "../../../ui/dialogs/dialogs";
import type { Thread } from "../conversation/cache";
import { updateChat } from "../conversation/queries";

/**
 * What the model is told of a chat's earlier messages, once they no longer fit it. Another version of
 * the chat, which left before the message the summary ends at, has none.
 */
export const summaryOf = (thread?: Thread) => {
  const { summary, summaryTo = 0 } = thread?.conversation ?? {};
  if (!summary) return undefined;
  const messages = thread?.messages ?? [];
  const earlier = !!thread?.nextBefore && summaryTo < (messages[0]?.id ?? 0);
  return earlier || messages.some((m) => m.id === summaryTo) ? summary : undefined;
};

/** Opens a chat's summary for the person to read and correct, which waits for a reply under way. */
export const correctSummary = (summary: string, chat: () => ChatConversation | undefined) => {
  const id = chat()?.id;
  if (!id) return;
  askText({
    title: "Summary of Earlier Messages",
    label: "Summary",
    action: "Save",
    initial: summary,
    maxLength: MAX_CHAT_INSTRUCTIONS,
    long: true,
    hint: "The model reads this in place of the messages that no longer fit.",
    refuse: () => (chat()?.status === "running" ? "Save it once the reply ends." : undefined),
    run: (text) => {
      if (text.trim() !== summary) updateChat(id, { summary: text }).catch(reportError);
    },
  });
};
