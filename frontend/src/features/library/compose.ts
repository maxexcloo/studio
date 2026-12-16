import type { LibraryEntry } from "../../api/types.gen";
import { draft, switchKind, updateDraft, type Kind } from "../composer/draft";
import { dataOf } from "./parts";

/** Whether Use in Composer means something for the record. */
export const usable = (e: LibraryEntry) => e.kind === "loras" && !!e.installed;

/** Use in Composer: a LoRA joins the draft's stack. */
export function useInComposer(e: LibraryEntry) {
  if (draft().loras.some((l) => l.name === e.id)) return;
  updateDraft({
    loras: [...draft().loras, { name: e.id, strength: dataOf(e).strength ?? 0.8, enabled: true }],
  });
}

/** Use in Composer for a model: the composer for its output with it chosen. */
export function useModelInComposer(kind: Kind, id: string) {
  switchKind(kind);
  updateDraft({ model: id });
}
