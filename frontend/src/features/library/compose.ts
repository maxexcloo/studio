import { flush } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { canRun, firstReady, loraStrength } from "../../data/models";
import { offered, useMediaModels, useModels } from "../../queries/models";
import { useModelClasses, useWorkDefaults } from "../../queries/work";
import {
  chooseModel,
  composer,
  draft,
  type Kind,
  switchKind,
  updateDraft,
} from "../composer/draft";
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

/**
 * Use in Composer: a LoRA joins the stack of the draft its family makes, turned on, and the draft
 * moves to a model that takes it where its own doesn't.
 */
export function useLoraInComposer() {
  const kindOf = useLoraKind(),
    local = useModels(),
    models = useMediaModels(),
    work = useWorkDefaults(),
    classes = useModelClasses();
  return (e: LibraryEntry) => {
    const kind = kindOf(e);
    if (kind) {
      const { family } = dataOf(e);
      const usual = work.isSuccess ? work.data[`${kind}Model`] : undefined;
      const own = classes.resolve(kind, composer[kind].model) || usual;
      const takers = offered(models.loaded(kind), own).filter(
        (m) => m.caps.loras && local.data?.find((x) => x.id === m.id)?.family === family,
      );
      const ready = takers.filter(canRun);
      const to = ready.find((m) => m.id === usual) ?? firstReady(ready);
      switchKind(kind);
      flush();
      if (to && !takers.some((m) => m.id === own)) chooseModel(to);
    }
    const { loras } = draft();
    updateDraft({
      loras: loras.some((l) => l.name === e.id)
        ? loras.map((l) => (l.name === e.id ? { ...l, enabled: true } : l))
        : [...loras, { name: e.id, strength: loraStrength(dataOf(e)), enabled: true }],
    });
  };
}

/** Use in Composer for a model: the composer for its output with it chosen. */
export function useModelInComposer(kind: Kind, id: string) {
  switchKind(kind);
  updateDraft({ model: id });
}
