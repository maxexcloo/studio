import { useFacets } from "../../queries/media";
import { listFilter } from "./filters";
import { choices, viewIsOrigin, type Facet, type Kind } from "./state";

/** The facets' titles, in the filters' A–Z order. */
export const TITLES: Record<Facet, string> = {
  aspect: "Aspect Ratio",
  family: "Family",
  lora: "LoRA",
  model: "Model",
  origin: "Origin",
  size: "Size",
  tag: "Tag",
};
const KEYS: Record<
  Facet,
  "families" | "models" | "loras" | "aspects" | "sizes" | "origins" | "tags"
> = {
  family: "families",
  model: "models",
  lora: "loras",
  aspect: "aspects",
  size: "sizes",
  origin: "origins",
  tag: "tags",
};

/**
 * Each facet's values, and the facets that would narrow the list: more than one value, or one chosen.
 * A reader that isn't `wanted` takes what is cached and keeps the counts from being reread for it.
 */
export function useShownFacets(kind: () => Kind, wanted?: () => boolean) {
  const facets = useFacets(() => listFilter(kind()), wanted);
  // Only counts that have landed are read, so the filters that need none show without them.
  const data = () => (facets.isSuccess ? facets.data : undefined);
  const values = (f: Facet) => data()?.[KEYS[f]] ?? [];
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
