import { api } from "../../api/client";
import type { StoreMedia } from "../../api/types.gen";
import { askAssistant } from "../../queries/composer";
import { usePreferences, useSavePreferences } from "../../queries/settings";
import { toast } from "../../ui/toast";

/** Review Prompt: on, a change opens the assistant's proposal for review; off, an image change queues at once. */
export function useReviewFirst() {
  const preferences = usePreferences(),
    save = useSavePreferences();
  const first = () => preferences.data?.reviewFirst ?? true;
  return { first, toggle: () => save.mutate({ reviewFirst: !first() }) };
}

/** A change to ask the assistant for: the person's words or a change template. */
export type ChangeAsk = { change: string } | { template: string };

/** Has the assistant change an image and queue the result at once. */
export const queueChange = (
  m: StoreMedia,
  ask: ChangeAsk,
  writer: string,
  count?: number,
  context?: string,
) =>
  api
    .request("POST /api/plugins/chat/edit", {
      body: { ...ask, context, count, id: m.id, mode: "recreate", model: writer },
    })
    .catch((e: Error) => void toast.error(e.message));

/**
 * The prompt the assistant proposes for a change to an item, recreated on its own model or edited
 * on `generationModel`; the caller shows a failure.
 */
export async function proposeChange(
  m: StoreMedia,
  ask: ChangeAsk,
  writer: string,
  context?: string,
  edit?: { generationModel?: string },
) {
  const out = await askAssistant({
    action: "ask-change",
    context,
    mediaId: m.id,
    model: writer,
    generationModel: edit ? edit.generationModel : m.model,
    mode: edit ? "edit" : "recreate",
    prompt: m.prompt,
    ...("template" in ask ? { templateId: ask.template } : ask),
  });
  const next = out.patch?.prompt;
  if (typeof next !== "string" || !next.trim() || next.trim() === m.prompt.trim())
    throw new Error("That change doesn't alter what the " + m.kind + " shows.");
  return next;
}
