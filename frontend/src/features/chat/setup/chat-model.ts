import type { ChatConversation } from "../../../api/types.gen";
import { ready } from "../../../queries/client/client";
import { useChatModels, useTextModel } from "../../../queries/models/assistant";
import { unanswered } from "../../../queries/models/models";

/** The model a chat answers on: its own, a new one's as picked for it alone, else the account's text model, else the first listed. Where that is a preset, `model` is its model and `preset` its ID, which a new chat starts as. It is empty until the models are read, and while Radiance isn't answering for a model only it lists: another never stands in then. */
export function useChatModel(
  conversation: () => ChatConversation | undefined,
  picked?: () => string | undefined,
) {
  const models = useChatModels();
  const text = useTextModel();
  const known = () => ready(models) ?? [];
  const listed = (id?: string) => (id ? known().find((m) => m.id === id) : undefined);
  const offeredPick = (id?: string) => {
    const found = listed(id);
    return found && !found.disabled && !found.unreviewed ? found : undefined;
  };
  const fallback = () =>
    !text.isSuccess || unanswered(models)
      ? listed(ready(text))
      : (listed(text.data) ??
        known().find((m) => !m.member && !m.preset && !m.disabled && !m.unreviewed));
  const chosen = () => {
    if (!text.isSuccess || unanswered(models))
      return listed(conversation()?.model) ?? offeredPick(picked?.()) ?? listed(ready(text));
    return listed(conversation()?.model) ?? offeredPick(picked?.()) ?? fallback();
  };
  const model = () => chosen()?.preset?.model ?? chosen()?.id ?? "";
  const preset = () => (chosen()?.preset ? chosen()?.id : undefined);
  const defaultId = () => fallback()?.id;
  const pickedActive = () => !!offeredPick(picked?.());
  const readsImages = () => !!chosen()?.images;
  const readsDocuments = () => !!chosen()?.documents;
  return { defaultId, known, model, pickedActive, preset, readsImages, readsDocuments };
}
