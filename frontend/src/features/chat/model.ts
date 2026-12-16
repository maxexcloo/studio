import type { ChatConversation } from "../../api/types.gen";
import { useChatModels, useTextModel } from "../../queries/chat";
import { chatPrefs } from "./current";

/** The model a chat answers on: its own, else a new chat's last used, else Studio's text model, else the first listed. */
export function useChatModel(conversation: () => ChatConversation | undefined) {
  const models = useChatModels();
  const text = useTextModel();
  const listed = (id?: string) => models.data.find((m) => m.id === id)?.id;
  const model = () =>
    listed(conversation()?.model) ??
    listed(chatPrefs.model) ??
    listed(text.data) ??
    models.data[0]?.id ??
    "";
  const readsImages = () => !!models.data.find((m) => m.id === model())?.images;
  return { models, model, readsImages };
}
