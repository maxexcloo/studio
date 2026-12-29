import type { ChatConversation } from "../../api/types.gen";
import { useChatModels, useTextModel } from "../../queries/assistant";
import { usePreferences } from "../../queries/settings";
import { chatPrefs } from "./current";

/** The model a chat answers on: its own, else the account's last picked (this browser's until it loads), else Studio's text model, else the first listed. Where that is a preset, `model` is its model and `preset` its ID, which a new chat starts as. */
export function useChatModel(conversation: () => ChatConversation | undefined) {
  const models = useChatModels();
  const text = useTextModel();
  const prefs = usePreferences();
  const listed = (id?: string) => (id ? models.data.find((m) => m.id === id) : undefined);
  const chosen = () =>
    listed(conversation()?.model) ??
    listed(prefs.data?.chatModel) ??
    listed(chatPrefs.model) ??
    listed(text.data) ??
    models.data.find((m) => !m.member && !m.preset);
  const model = () => chosen()?.preset?.model ?? chosen()?.id ?? "";
  const preset = () => (chosen()?.preset ? chosen()?.id : undefined);
  const readsImages = () => !!chosen()?.images;
  const readsDocuments = () => !!chosen()?.documents;
  return { models, model, preset, readsImages, readsDocuments };
}
