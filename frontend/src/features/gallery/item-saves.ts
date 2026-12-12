import type { StoreMedia } from "../../api/types.gen";

import { aspectOf } from "../../api/media";
import { useSaveItem } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { json, noop, type useItemJobs } from "./item-jobs";

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Saves images as a person in the Library, the first as their cover. */
export function useSavePerson() {
  const saveItem = useSaveItem();
  return (ids: number[], name: string, description: string) =>
    saveItem
      .mutate({
        kind: "people",
        id: slug(name),
        name,
        description,
        data: { referenceIds: ids },
        uncensored: false,
        version: 0,
      })
      .catch(noop);
}

/** Saves an item as a preset in the Library. */
export function useSavePreset(base: ReturnType<typeof useItemJobs>["base"]) {
  const saveItem = useSaveItem();
  const models = useModels();
  return (m: StoreMedia, name: string) =>
    saveItem
      .mutate({
        kind: "presets",
        id: slug(name),
        name,
        description: `${modelName(models.isSuccess ? models.data : undefined, m.model)} · ${aspectOf(m) ?? ""}`,
        data: json({ kind: m.kind, model: m.model, ...base(m), cover: m.id }),
        uncensored: false,
        version: 0,
      })
      .catch(noop);
}
