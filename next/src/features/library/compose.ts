import type { LibraryEntry } from "studio-web/types";

import { addReference, composer, draft, switchKind, updateDraft } from "../composer/draft";
import { dataOf } from "./parts";

/** Use in Composer: what each record kind puts into the draft. */
export function useInComposer(e: LibraryEntry) {
  const d = dataOf(e);
  switch (e.kind) {
    case "prompt":
      return updateDraft({ prompt: d.text ?? "" });
    case "template":
      if (d.type === "animate" && composer.kind !== "video") switchKind("video");
      return updateDraft({ prompt: d.instruction ?? "" });
    case "preset": {
      if (d.output && d.output !== composer.kind) switchKind(d.output);
      const p = new Set(d.parts);
      return updateDraft({
        ...(p.has("model") && d.model && { model: d.model }),
        ...(p.has("aspect") && d.aspectRatio && { aspect: d.aspectRatio }),
        ...(p.has("settings") && {
          steps: d.steps,
          guidance: d.guidance,
          ...(d.count && { count: d.count }),
        }),
        ...(p.has("length") && d.seconds && { seconds: d.seconds }),
        ...(p.has("loras") && { loras: (d.loras ?? []).map((l) => ({ ...l, enabled: true })) }),
      });
    }
    case "lora":
      if (!draft().loras.some((l) => l.name === e.name))
        updateDraft({
          loras: [...draft().loras, { name: e.name, strength: d.strength ?? 0.8, enabled: true }],
        });
      return;
    case "person":
      return (d.images ?? []).forEach(addReference);
  }
}
