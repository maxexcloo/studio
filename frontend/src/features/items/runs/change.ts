import { api } from "../../../api/client";
import type { StoreMedia } from "../../../api/types.gen";
import { askAssistant } from "../../../queries/models/assistant";
import { toast } from "../../../ui/notices/toast";
import { askedFor, shortened } from "../../composer/draft/prompt-steps";
import type { Written } from "../dialogs/review-prompt";

/** A change to ask the assistant for: the person's words or a change template, with its name for the Prompt History. */
export type ChangeAsk = { change: string } | { template: string; name?: string };

/** The change as Studio takes it, its template by ID alone. */
export const asked = (ask: ChangeAsk) =>
  "template" in ask ? { template: ask.template } : { change: ask.change };

/** Has the assistant change an image and queue the result at once. */
export const queueChange = (
  m: StoreMedia,
  ask: ChangeAsk,
  writer: string,
  count?: number,
  context?: string,
  generationModel?: string,
) =>
  api
    .request("POST /api/assistant/edit", {
      body: {
        ...asked(ask),
        context,
        count,
        ...(generationModel && { generationModel }),
        id: m.id,
        mode: "recreate",
        model: writer,
      },
    })
    .then(
      (r) => void (r.summary && toast(r.summary)),
      (e: Error) => void toast.error(e.message),
    );

/**
 * The prompt (or distinct prompts when the user asks for several) the assistant proposes
 * for a change to an item, recreated on its own model or edited on `generationModel`.
 */
export async function proposeChange(
  m: StoreMedia,
  ask: ChangeAsk,
  writer: string,
  context?: string,
  edit?: {
    generationModel?: string;
    loras?: string[];
    mode?: "edit" | "recreate";
    variants?: number;
  },
): Promise<Written> {
  const mode = edit?.mode ?? (edit?.generationModel ? "edit" : "recreate");
  const out = await askAssistant({
    action: "ask-change",
    context,
    mediaId: m.id,
    model: writer,
    generationModel: edit?.generationModel ? edit.generationModel : m.model,
    mode,
    prompt: m.prompt,
    loras: edit?.loras,
    ...(edit?.variants && edit.variants > 1 ? { variants: edit.variants } : {}),
    ...("template" in ask ? { templateId: ask.template } : ask),
  });
  const variations = (out.variations ?? []).map((p) => p.trim()).filter(Boolean);
  const about = {
    from: askedFor(m.prompt, m.settings.negative),
    made: {
      step: "changed" as const,
      model: out.writer,
      detail: shortened("change" in ask ? ask.change : ask.name),
    },
    summary: out.summary,
    shape: out.size ? { size: out.size } : out.aspect ? { aspect: out.aspect } : undefined,
  };
  if (variations.length > 1) return { prompts: variations, ...about };
  const next = variations[0] ?? out.patch?.prompt;
  if (typeof next !== "string" || !next.trim() || next.trim() === m.prompt.trim())
    throw new Error("That change doesn't alter what the " + m.kind + " shows.");
  return { prompts: [next], ...about };
}
