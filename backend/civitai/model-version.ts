import { type civitaiJson } from "./access.ts";
import { type CivitaiVersion, civitaiLink } from "./import.ts";

export type CivitaiModel = {
  description?: string;
  id?: number;
  mode?: string;
  modelVersions?: CivitaiVersion[];
  name?: string;
  nsfw?: boolean;
  nsfwLevel?: number;
  type?: string;
};
/** Read the chosen full version and the model metadata that governs its availability. */
export async function civitaiModelVersion(value: unknown, json: typeof civitaiJson) {
  const { id, versionId } = civitaiLink(value, "models");
  const model = (await json(`models/${id}`)) as CivitaiModel | null;
  if (!model || Number(model.id) !== id) throw new Error("That Civitai model is unavailable.");
  const versions = Array.isArray(model.modelVersions) ? model.modelVersions : [];
  const chosenId = versionId || versions[0]?.id;
  if (!chosenId) throw new Error("This model has no available versions.");
  const fetched = (await json(`model-versions/${chosenId}`)) as CivitaiVersion;
  if (Number(fetched?.modelId ?? id) !== id)
    throw new Error("That version belongs to another model. Check the link.");
  const version = {
    ...fetched,
    modelId: id,
    model: {
      ...fetched?.model,
      name: fetched?.model?.name || model.name,
      type: fetched?.model?.type || model.type,
      mode: model.mode ?? fetched?.model?.mode,
      nsfw: model.nsfw ?? fetched?.model?.nsfw,
    },
  };
  return { id, model, version, versions };
}
