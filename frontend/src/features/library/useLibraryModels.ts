import { useQuery } from "@tanstack/react-query";
import { libraryQueries } from "studio-web/library";

import { object } from "../generation/composer/models";

/** Radiance's models with their Library records. */
export function useLibraryModels() {
  const models = useQuery(libraryQueries.models());
  const rows = (models.data?.data ?? []).flatMap(({ model, preset, presets }) => {
    const card = object(model);
    const id = typeof card.id === "string" ? card.id : "";
    return id && !card.parent ? [{ card, id, presets: presets ?? [], record: preset }] : [];
  });
  return { error: models.error, isPending: models.isPending, rows };
}
