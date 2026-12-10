import { toast } from "solid-sonner";
import type { StoreMedia } from "studio-web/types";

import { paramsOf } from "../../api/media";
import { useSaveItem } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { json, noop, type useItemJobs } from "./item-jobs";

/** Saves an item as a person or a preset in the Library. */
export function useItemSaves(base: ReturnType<typeof useItemJobs>["base"]) {
  const saveItem = useSaveItem();
  const models = useModels();
  const ready = <T>(q: { isSuccess: boolean; data: T | undefined }) =>
    q.isSuccess ? q.data : undefined;
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  const savePerson = (m: StoreMedia, name: string) =>
    saveItem
      .mutate({
        kind: "people",
        id: slug(name),
        name,
        description: "",
        data: { images: [m.id] },
        uncensored: false,
        version: 1,
      })
      .then(() => toast(`Saved ${name}`), noop);
  const savePreset = (m: StoreMedia, name: string) =>
    saveItem
      .mutate({
        kind: "presets",
        id: slug(name),
        name,
        description: `${modelName(ready(models), m.model)} · ${paramsOf(m).aspectRatio ?? ""}`,
        data: json({ output: m.kind, model: m.model, ...base(m), cover: m.id }),
        uncensored: false,
        version: 1,
      })
      .then(() => toast(`Saved ${name}`), noop);
  return { savePerson, savePreset };
}
