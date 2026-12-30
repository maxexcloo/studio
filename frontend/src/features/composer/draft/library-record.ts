import { flush } from "solid-js";

import type { LibraryEntry } from "../../../api/types.gen";
import { dataOf } from "../../../app/library/library-data";
import { canRun, firstReady, loraStrength } from "../../../data/models/models";
import { offered, useMediaModels, useModels } from "../../../queries/models/models";
import { useModelClasses, useWorkDefaults } from "../../../queries/models/work";
import { loraKind, runsLora } from "../../models/lora-base";
import { chooseModel, composer, draft, type Kind, switchKind, updateDraft } from "./draft";

/** Whether Use in Composer means something for the record. */
export const usable = (e: LibraryEntry) => e.kind === "loras" && !!e.installed;

/** What the models that run a LoRA make (`loraKind`), unknown while none here does. */
export function useLoraKind() {
  const models = useModels();
  return (e: LibraryEntry) => loraKind(models.data ?? [], e);
}

/**
 * Use in Composer: a LoRA joins the stack of the draft for what its models make, turned on, and the
 * draft moves to a model that runs it where its own doesn't.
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
      const usual = work.isSuccess ? work.data[`${kind}Model`] : undefined;
      const own = classes.resolve(kind, composer[kind].model) || usual;
      const running = new Set((local.data ?? []).filter((m) => runsLora(m, e)).map((m) => m.id));
      const takers = offered(models.loaded(kind), own).filter(
        (m) => m.caps.loras && running.has(m.id),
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
