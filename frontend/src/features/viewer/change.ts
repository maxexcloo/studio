import { toast } from "solid-sonner";

import { api } from "../../api/client";
import type { StoreMedia } from "../../api/types.gen";
import { useChatModels } from "../../queries/chat";
import { askAssistant } from "../../queries/composer";
import { usePreferences, useSavePreferences, useWorkDefaults } from "../../queries/settings";
import { summarise } from "../composer/proposal";

export type Proposal = { before: string; summary: string };
/** Review Prompt: on, a change opens the assistant's proposal for review; off, an image change queues at once. */
export function useReviewFirst() {
  const preferences = usePreferences(),
    save = useSavePreferences();
  const first = () => preferences.data?.reviewFirst ?? true;
  return { first, toggle: () => save.mutate({ reviewFirst: !first() }) };
}
// Each item keeps its edit and proposal while the viewer steps away and back.
export const drafts = new Map<number, { text: string; proposal?: Proposal }>();

/** The model that writes changes: the work default, else the first chat model that loads. */
export function useChangeWriter() {
  const work = useWorkDefaults(),
    models = useChatModels();
  return () =>
    models.data?.find((x) => x.id === work.data?.textModel)?.id ??
    models.data?.find((x) => x.state !== "failed")?.id;
}

/**
 * Asks the assistant for a change to an item's prompt. Resolves to the proposal to review, or
 * undefined when a change on an image was queued at once (Review Prompt off) or couldn't be made.
 */
export async function requestChange(
  m: StoreMedia,
  change: string,
  writer: string,
  reviewFirst: boolean,
  before = m.prompt,
) {
  if (!reviewFirst && m.kind === "image") {
    await api
      .request("POST /api/plugins/chat/edit", {
        body: { change, id: m.id, mode: "recreate", model: writer },
      })
      .catch((e: Error) => void toast.error(e.message));
    return;
  }
  const out = await askAssistant({
    action: "ask-change",
    model: writer,
    generationModel: m.model,
    mode: "recreate",
    prompt: m.prompt,
    change,
  });
  const next = out.patch?.prompt;
  if (typeof next !== "string" || !next.trim() || next.trim() === m.prompt.trim())
    return void toast.error(`That change doesn't alter what the ${m.kind} shows.`);
  return { text: next, proposal: { before, summary: summarise(m.prompt, next) } };
}
