import { useCallback } from "react";

import { useLoraCatalogue } from "../generation/composer/loraData";
import { modelName as idName, useModelName } from "../generation/composer/models";

const file = (value: string) => value.replace(/^custom:/, "").replace(/\.safetensors$/, "");

/**
 * Names a model or LoRA filter value by its Library record: a model by its Radiance ID, a LoRA by
 * its catalogue entry. Others are spelt out.
 */
export function useFacetNames(loras: boolean) {
  const modelName = useModelName();
  const catalogue = useLoraCatalogue(loras);
  return useCallback(
    (facet: string, value: string) =>
      facet === "models"
        ? modelName(file(value))
        : ((catalogue.get(value) ?? catalogue.get(file(value)))?.name ?? idName(file(value))),
    [modelName, catalogue],
  );
}
