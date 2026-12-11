import type { ChatConversation } from "../../api/types.gen";
import { useChatModels } from "../../queries/chat";
import { useWorkDefaults } from "../../queries/settings";
import { chatPrefs } from "./current";

/** The model a chat answers on: its own, else a new chat's last used, else Studio's text model, else the first listed. */
export function useChatModel(conversation: () => ChatConversation | undefined) {
  const models = useChatModels();
  const work = useWorkDefaults();
  const listed = (id?: string) => models.data.find((m) => m.id === id)?.id;
  const model = () =>
    listed(conversation()?.model) ??
    listed(chatPrefs.model) ??
    listed(work.data.textModel) ??
    models.data[0]?.id ??
    "";
  return { models, model };
}
