import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { libraryQueries } from "studio-web/library";

import { useAccess } from "../generation/composer/access";
import { useLoraCatalogue } from "../generation/composer/loraData";
import { modelName, object, useProfiles } from "../generation/composer/models";

const file = (value: string) => value.replace(/^custom:/, "").replace(/\.safetensors$/, "");

/**
 * Names a model or LoRA filter value by its Library record: a model by its Radiance ID or the
 * legacy profile it was imported from, a LoRA by its catalogue entry. Others are spelt out.
 */
export function useFacetNames(loras: boolean) {
  const access = useAccess();
  const { profiles } = useProfiles();
  const records = useQuery({ ...libraryQueries.models(), enabled: access.library }).data?.data;
  const catalogue = useLoraCatalogue(loras);
  const models = useMemo(() => {
    const names = new Map(profiles.map((profile) => [profile.id, profile.name]));
    for (const { preset } of records ?? []) {
      const legacy = object(preset?.data).legacyProfile;
      if (preset?.name && typeof legacy === "string") names.set(`custom:${legacy}`, preset.name);
    }
    return names;
  }, [profiles, records]);
  return useCallback(
    (facet: string, value: string) =>
      facet === "models"
        ? (models.get(value) ?? modelName(file(value)))
        : ((catalogue.get(value) ?? catalogue.get(file(value)))?.name ?? modelName(file(value))),
    [models, catalogue],
  );
}
