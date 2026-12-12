import type { LibraryEntry } from "../../api/types.gen";
import { draft, switchKind, updateDraft, type Kind } from "../composer/draft";
import { apply, type Data } from "../composer/preset-data";
import { dataOf } from "./parts";

/** Whether Use in Composer means something for the record. */
export const usable = (e: LibraryEntry) =>
  e.kind === "presets" || e.kind === "people" || (e.kind === "loras" && !!e.installed);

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
  if (e.kind === "people") {
    switchKind("image");
    const mention = `@${e.name}`;
    if (!draft().prompt.toLowerCase().includes(mention.toLowerCase()))
      updateDraft({ prompt: [draft().prompt.trimEnd(), mention].filter(Boolean).join(" ") });
    return;
  }
  apply(e.data as unknown as Data);
}

/** Use in Composer for a model: the composer for its output with it chosen. */
export function useModelInComposer(kind: Kind, id: string) {
  switchKind(kind);
  updateDraft({ model: id });
}
