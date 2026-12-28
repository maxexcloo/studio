import type { LibraryEntry } from "../../api/types.gen";
import { loraStrength } from "../../data/models";
import { useModels } from "../../queries/models";
import { draft, switchKind, updateDraft, type Kind } from "../composer/draft";
import { dataOf } from "./parts";

/** Whether Use in Composer means something for the record. */
export const usable = (e: LibraryEntry) => e.kind === "loras" && !!e.installed;

/** What a LoRA's family makes, images before video, unknown while no model here is of its family. */
export function useLoraKind() {
  const models = useModels();
  return (e: LibraryEntry) => {
    const kinds = (models.data ?? [])
      .filter((m) => m.family && m.family === dataOf(e).family)
      .map((m) => m.capabilities?.kind);
    return (["image", "video"] as const).find((k) => kinds.includes(k));
  };
}

/** Use in Composer: a LoRA joins the stack of the draft its family makes. */
export function useInComposer(e: LibraryEntry, kind?: Kind) {
  if (kind) switchKind(kind);
  if (draft().loras.some((l) => l.name === e.id)) return;
  updateDraft({
    loras: [...draft().loras, { name: e.id, strength: loraStrength(dataOf(e)), enabled: true }],
  });
}

/** Use in Composer for a model: the composer for its output with it chosen. */
export function useModelInComposer(kind: Kind, id: string) {
  switchKind(kind);
  updateDraft({ model: id });
}
