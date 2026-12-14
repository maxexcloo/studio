import { toast } from "solid-sonner";

import { api } from "../../api/client";
import type { StoreMedia } from "../../api/types.gen";
import { askAssistant } from "../../queries/composer";
import { usePreferences, useSavePreferences } from "../../queries/settings";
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

/** A change to ask the assistant for: the person's words or a change template. */
export type ChangeAsk = { change: string } | { template: string };

/**
 * Asks the assistant for a change to an item's prompt. Resolves to the proposal to review, or
 * undefined when a change on an image was queued at once (Review Prompt off) or couldn't be made.
 */
export async function requestChange(
  m: StoreMedia,
  ask: ChangeAsk,
  writer: string,
  reviewFirst: boolean,
  before = m.prompt,
  count?: number,
) {
  if (!reviewFirst && m.kind === "image") {
    await api
      .request("POST /api/plugins/chat/edit", {
        body: { ...ask, count, id: m.id, mode: "recreate", model: writer },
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
    ...("template" in ask ? { templateId: ask.template } : ask),
  });
  const next = out.patch?.prompt;
  if (typeof next !== "string" || !next.trim() || next.trim() === m.prompt.trim())
    return void toast.error(`That change doesn't alter what the ${m.kind} shows.`);
  return { text: next, proposal: { before, summary: summarise(m.prompt, next) } };
}
