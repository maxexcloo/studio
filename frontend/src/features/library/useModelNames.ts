import { useQuery } from "@tanstack/react-query";
import { libraryQueries } from "studio-web/library";

import { modelName, object } from "../generation/composer/models";

/** Radiance's models with their Library records, and each model's name as people read it. */
export function useLibraryModels() {
  const models = useQuery(libraryQueries.models());
  const rows = (models.data?.data ?? []).flatMap(({ model, preset, presets }) => {
    const card = object(model);
    const id = typeof card.id === "string" ? card.id : "";
    return id && !card.parent ? [{ card, id, presets: presets ?? [], record: preset }] : [];
  });
  return { error: models.error, isPending: models.isPending, rows };
}

/** A model ID's Library name, else one read from the ID. */
export function useModelNames() {
  const { rows } = useLibraryModels();
  const names = new Map(rows.map(({ id, record }) => [id, record?.name || modelName(id)]));
  return (id: string) => names.get(id) ?? modelName(id);
}
