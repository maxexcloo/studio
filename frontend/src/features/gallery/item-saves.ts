import { aspectOf } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { usePeopleDescribe, useSaveItem } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { json, noop, type useItemJobs } from "./item-jobs";

/** Saves an item as a person or a preset in the Library. */
export function useItemSaves(base: ReturnType<typeof useItemJobs>["base"]) {
  const saveItem = useSaveItem();
  const models = useModels();
  const describe = usePeopleDescribe();
  const me = useMe();
  const ready = <T>(q: { isSuccess: boolean; data: T | undefined }) =>
    q.isSuccess ? q.data : undefined;
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  /** Saves the person, then lets the assistant, where it is on, write their visual description. */
  const savePerson = (m: StoreMedia, name: string) =>
    saveItem
      .mutate({
        kind: "people",
        id: slug(name),
        name,
        description: "",
        data: { referenceIds: [m.id] },
        uncensored: false,
        version: 0,
      })
      .then(async (saved) => {
        if (!hasPlugin(me, "chat") || !me.data?.access.features?.promptAssistant) return;
        const { description } = await describe.mutate(m.id);
        if (description.trim())
          await saveItem.mutate({ ...saved, description: description.trim() });
      })
      .catch(noop);
  const savePreset = (m: StoreMedia, name: string) =>
    saveItem
      .mutate({
        kind: "presets",
        id: slug(name),
        name,
        description: `${modelName(ready(models), m.model)} · ${aspectOf(m) ?? ""}`,
        data: json({ kind: m.kind, model: m.model, ...base(m), cover: m.id }),
        uncensored: false,
        version: 0,
      })
      .catch(noop);
  return { savePerson, savePreset };
}
