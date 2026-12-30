import type { StoreFacetValue } from "../../../api/types.gen";
import { choices, type Facet, type Scope } from "../../../app/gallery/gallery-state";
import { ready } from "../../../queries/client/client";
import { useCharacters } from "../../../queries/media/characters";
import { useFacets } from "../../../queries/media/media";
import { useFamilyName, useModelNameOrId } from "../../../queries/models/models";
import { originName } from "../../items/facts/origins";
import { viewIsOrigin } from "./defaults";
import { listFilter, STORED } from "./filters";

/** The facets' titles, in the filters' A–Z order. */
export const TITLES: Record<Facet, string> = {
  aspect: "Aspect Ratio",
  character: "Character",
  family: "Family",
  lora: "LoRA",
  model: "Model",
  origin: "Origin",
  size: "Size",
  tag: "Tag",
};

/**
 * What a facet's value reads as: Studio's label, which names a Library record however its items
 * spell it, a model nothing names as words, and a size or aspect in Title Case; else its list's name.
 */
export function useFacetName() {
  const modelName = useModelNameOrId(),
    familyName = useFamilyName(),
    characters = useCharacters();
  const own: Partial<Record<Facet, (id: string) => string>> = {
    // One filtered by when it was deleted keeps its place until the filter is taken off.
    character: (id) =>
      ready(characters)?.find((c) => String(c.id) === id)?.name ?? "Deleted Character",
    family: familyName,
    model: modelName,
    origin: originName,
  };
  return (f: Facet, v: Pick<StoreFacetValue, "label" | "value">) =>
    (v.label !== v.value && v.label) || (own[f]?.(v.value) ?? v.value);
}

/**
 * Each facet's values, and the facets that would narrow the list: more than one value, or one chosen.
 * A reader that isn't `wanted` takes what is cached and keeps the counts from being reread for it.
 */
export function useShownFacets(kind: () => Scope, wanted?: () => boolean) {
  const facets = useFacets(() => listFilter(kind()), wanted);
  // Only counts that have landed are read, so the filters that need none show without them.
  const data = () => (facets.isSuccess ? facets.data : undefined);
  const values = (f: Facet) => data()?.[STORED[f]] ?? [];
  return {
    raw: data,
    pending: () => facets.isPending,
    shown: () =>
      (Object.keys(TITLES) as Facet[]).filter(
        (f) =>
          !(f === "origin" && viewIsOrigin(choices(kind()))) &&
          (values(f).length > 1 || choices(kind())[f].length),
      ),
    /** Throws counts that failed to load, for a Guard to show. */
    Failure: () => {
      if (facets.isError) throw facets.error;
      return null;
    },
    values,
    /** Whether the gallery holds more tags than the counts list. */
    moreTags: () => !!data()?.moreTags,
  };
}

/** Items brought in from outside Studio: Imported, Uploads, then external sources. */
export const IMPORTED_VIEWS = ["imported", "uploads", "civitai", "reddit"] as const;

export const isImportedView = (view: string) =>
  (IMPORTED_VIEWS as readonly string[]).includes(view);
