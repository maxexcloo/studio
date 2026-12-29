import type { ChatConversation } from "../../api/types.gen";
import { useChatModels, useTextModel } from "../../queries/assistant";
import { usePreferences } from "../../queries/settings";
import { chatPrefs } from "./current";

/** The model a chat answers on: its own, else the account's last picked (this browser's until it loads), else Studio's text model, else the first listed. */
export function useChatModel(conversation: () => ChatConversation | undefined) {
  const models = useChatModels();
  const text = useTextModel();
  const prefs = usePreferences();
  const listed = (id?: string) => models.data.find((m) => m.id === id)?.id;
  const model = () =>
    listed(conversation()?.model) ??
    listed(prefs.data?.chatModel) ??
    listed(chatPrefs.model) ??
    listed(text.data) ??
    models.data.find((m) => !m.member)?.id ??
    "";
  const readsImages = () => !!models.data.find((m) => m.id === model())?.images;
  const readsDocuments = () => !!models.data.find((m) => m.id === model())?.documents;
  return { models, model, readsImages, readsDocuments };
}
