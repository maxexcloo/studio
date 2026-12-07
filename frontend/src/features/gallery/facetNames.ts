import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { libraryQueries } from "studio-web/library";

import { useAccess } from "../generation/composer/access";
import { useLoraCatalogue } from "../generation/composer/loraData";
import { modelName as idName, object, useModelName } from "../generation/composer/models";

const file = (value: string) => value.replace(/^custom:/, "").replace(/\.safetensors$/, "");

/**
 * Names a model or LoRA filter value by its Library record: a model by its Radiance ID or the
 * legacy profile it was imported from, a LoRA by its catalogue entry. Others are spelt out.
 */
export function useFacetNames(loras: boolean) {
  const access = useAccess();
  const modelName = useModelName();
  const records = useQuery({ ...libraryQueries.models(), enabled: access.library }).data?.data;
  const catalogue = useLoraCatalogue(loras);
  const legacy = useMemo(
    () =>
      new Map<string, string>(
        (records ?? []).flatMap(({ preset }) => {
          const profile = object(preset?.data).legacyProfile;
          return preset?.name && typeof profile === "string"
            ? [[`custom:${profile}`, preset.name] as const]
            : [];
        }),
      ),
    [records],
  );
  return useCallback(
    (facet: string, value: string) =>
      facet === "models"
        ? (legacy.get(value) ?? modelName(file(value)))
        : ((catalogue.get(value) ?? catalogue.get(file(value)))?.name ?? idName(file(value))),
    [legacy, modelName, catalogue],
  );
}
