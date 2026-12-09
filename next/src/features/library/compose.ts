import type { LibraryEntry } from "studio-web/types";

import { composer, draft, switchKind, updateDraft, type Kind } from "../composer/draft";
import { dataOf } from "./parts";

/** Whether Use in Composer means something for the record. */
export const usable = (e: LibraryEntry) =>
  e.kind === "presets" || (e.kind === "loras" && !!e.installed);

/** Use in Composer: a preset sets the parts it holds; a LoRA joins the draft's stack. */
export function useInComposer(e: LibraryEntry) {
  const d = dataOf(e);
  if (e.kind === "loras") {
    if (!draft().loras.some((l) => l.name === e.id))
      updateDraft({
        loras: [...draft().loras, { name: e.id, strength: d.strength ?? 0.8, enabled: true }],
      });
    return;
  }
  const output: Kind = d.kind === "video" ? "video" : "image";
  if (output !== composer.kind) switchKind(output);
  const has = (part: string) => !d.parts || d.parts.includes(part);
  const data = d as Record<string, unknown>;
  updateDraft({
    ...(has("prompt") && { prompt: String(data.prompt ?? "") }),
    ...(has("negative") && { negative: String(data.negative_prompt ?? "") }),
    ...(has("settings") && d.model && { model: d.model }),
    ...(has("size") && data.size ? { size: String(data.size) } : {}),
    ...(has("loras") && { loras: (d.loras ?? []).map((l) => ({ ...l, enabled: true })) }),
    ...(has("references") && { references: (data.references ?? []) as number[] }),
  });
}
