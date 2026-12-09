import type { LibraryEntry } from "studio-web/types";

import { draft, updateDraft } from "../composer/draft";
import { apply, type Data } from "../composer/preset-data";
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
  apply(e.data as unknown as Data);
}
