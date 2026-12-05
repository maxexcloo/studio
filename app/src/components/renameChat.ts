// Rename Chat: asks for the new title, then saves it; the list and thread follow the event.
import { useRenameConversation } from "@/data/chat";
import { prompt } from "@/ui/feedback";

export function useRenameChat() {
  const rename = useRenameConversation();
  return async (chat: { id: string; model: string; title: string }) => {
    const title = await prompt({ confirm: "Rename", title: "Rename Chat", value: chat.title });
    if (title && title !== chat.title) rename.mutate({ id: chat.id, model: chat.model, title });
  };
}
