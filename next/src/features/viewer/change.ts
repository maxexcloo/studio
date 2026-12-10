import { toast } from "solid-sonner";
import { api } from "studio-web/client";
import type { StoreMedia } from "studio-web/types";

import { persisted } from "../../lib/persisted";
import { useChatModels } from "../../queries/chat";
import { askAssistant } from "../../queries/composer";
import { useWorkDefaults } from "../../queries/settings";
import { summarise } from "../composer/proposal";

export type Proposal = { before: string; summary: string };
/** Review Prompt: on, a change opens the assistant's proposal for review; off, an image change queues at once. */
export const [review, saveReview] = persisted("viewer-review", { first: true });
// Each item keeps its edit and proposal while the viewer steps away and back.
export const drafts = new Map<number, { text: string; proposal?: Proposal }>();

/** The model that writes changes: the work default, else the first chat model. */
export function useChangeWriter() {
  const work = useWorkDefaults(),
    models = useChatModels();
  return () => models.data?.find((x) => x.id === work.data?.textModel)?.id ?? models.data?.[0]?.id;
}

/**
 * Asks the assistant for a change to an item's prompt. Resolves to the proposal to review, or
 * undefined when a change on an image was queued at once (Review Prompt off) or couldn't be made.
 */
export async function requestChange(
  m: StoreMedia,
  change: string,
  writer: string,
  before = m.prompt,
) {
  if (!review.first && m.kind === "image") {
    await api
      .request("POST /api/plugins/chat/edit", {
        body: { change, id: m.id, mode: "recreate", model: writer },
      })
      .then(
        () => toast("Change queued"),
        () => {},
      );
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
