import { useCallback, useMemo } from "react";

import { useLoraCatalogue } from "../generation/composer/loraData";
import { modelName, useProfiles } from "../generation/composer/models";

const file = (value: string) => value.replace(/^custom:/, "").replace(/\.safetensors$/, "");

/**
 * Names a model or LoRA filter value by its Library record: a model by its Radiance ID, a LoRA by
 * its catalogue entry. Others are spelt out.
 */
export function useFacetNames(loras: boolean) {
  const { profiles } = useProfiles();
  const catalogue = useLoraCatalogue(loras);
  const models = useMemo(
    () => new Map(profiles.map((profile) => [profile.id, profile.name])),
    [profiles],
  );
  return useCallback(
    (facet: string, value: string) =>
      facet === "models"
        ? (models.get(value) ?? modelName(file(value)))
        : ((catalogue.get(value) ?? catalogue.get(file(value)))?.name ?? modelName(file(value))),
    [models, catalogue],
  );
}
