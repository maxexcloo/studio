import { Button, Divider, Stack } from "@mantine/core";
import { Fragment, type ReactNode, startTransition, useOptimistic } from "react";
import type { StoreFacetValue, StoreGalleryFacets } from "studio-web/types";

import { compareNames } from "../../ui/compareNames";
import { FilterChoices } from "../../ui/FilterChoices";
import { icons } from "../../ui/icons";
import { chipProps } from "../generation/chip";
import { type Profile, useProfiles } from "../generation/composer/models";
import { pickerGroups } from "../generation/composer/pickerGroups";
import { useFacetNames } from "./facetNames";
import type { FilterChip } from "./FilterChips";
import {
  type DateFilter,
  type Facet,
  type GalleryFilters,
  emptyFilters,
  facets,
} from "./galleryState";
import { originName } from "./origins";

type Option = { value: string; label: string; count?: number; group?: string };

const facetLabels: Record<Facet, string> = {
  aspects: "Aspect Ratio",
  loras: "LoRAs",
  models: "Models",
  origins: "Origin",
  sizes: "Size",
  tags: "Tags",
};
const valueLabels: Record<string, string> = {
  "1.5k-2k": "1.5K–2K",
  "1k-1.5k": "1K–1.5K",
  landscape: "Landscape",
  "over-2k": "Over 2K",
  portrait: "Portrait",
  square: "Square",
  "up-to-1k": "Up to 1K",
};
/** Sized choices run small to large; the rest sort by name. */
const sized = ["up-to-1k", "1k-1.5k", "1.5k-2k", "over-2k"];

export const dateChoices: { value: Exclude<DateFilter, "">; label: string; chip: string }[] = [
  { value: "day", label: "Today", chip: "Today" },
  { value: "week", label: "Week", chip: "Past Week" },
  { value: "month", label: "Month", chip: "Past Month" },
  { value: "year", label: "Year", chip: "Past Year" },
];
const ratingChoices = [
  { value: "neutral", label: "Unrated" },
  { value: "like", label: "Liked" },
  { value: "dislike", label: "Disliked" },
];
const viewedChoices = [
  { value: "unviewed", label: "Unviewed" },
  { value: "viewed", label: "Viewed" },
];
const comparisonChoices = [
  { value: "compared", label: "Comparisons" },
  { value: "standalone", label: "Standalone" },
];
const workChoices = [{ value: "finished", label: "Finished Only" }];
const marksChoices = [
  { value: "favourite", label: "Favourites" },
  { value: "originals", label: "Originals Only" },
];

type Namer = ReturnType<typeof useFacetNames>;

/** A facet value as people read it: a model's or LoRA's name, a band's or origin's label. */
const valueLabel = (names: Namer, facet: Facet, value: string) =>
  facet === "models" || facet === "loras"
    ? names(facet, value)
    : facet === "origins"
      ? originName(value)
      : (valueLabels[value] ?? value);

/** Model choices grouped as the model pickers group them; a gone model sits under Other. */
function byFamily(options: Option[], profiles: Profile[]) {
  const known = new Map(profiles.map((profile) => [profile.id, profile]));
  const models = options.map((option) => ({
    ...(known.get(option.value) ?? { build: true, cloud: false }),
    id: option.value,
    name: option.label,
  })) as Profile[];
  const byId = new Map(options.map((option) => [option.value, option]));
  return pickerGroups(models).flatMap(({ group, items }) =>
    items.map((model) => ({ ...byId.get(model.id)!, group })),
  );
}

function optionsOf(
  profiles: Profile[],
  names: Namer,
  facet: Facet,
  values: StoreFacetValue[] | null | undefined,
  chosen: string[],
) {
  const listed = values ?? [];
  const options: Option[] = [
    ...listed.map(({ count, value }) => ({ count, label: valueLabel(names, facet, value), value })),
    ...chosen
      .filter((value) => !listed.some((each) => each.value === value))
      .map((value) => ({ label: valueLabel(names, facet, value), value })),
  ];
  if (facet === "models") return byFamily(options, profiles);
  return facet === "sizes"
    ? options.sort((a, b) => sized.indexOf(a.value) - sized.indexOf(b.value))
    : options.sort((a, b) => compareNames(a.label, b.label));
}

/** The active filters as removable chips, one per value, then any `extra` (Similar, a set). */
export function useFilterChips(
  value: GalleryFilters,
  onChange: (value: GalleryFilters) => void,
  extra: FilterChip[] = [],
): FilterChip[] {
  const names = useFacetNames(value.loras.length > 0);
  const single = (
    key: "comparison" | "date" | "rating" | "viewed" | "work",
    choices: { value: string; label: string; chip?: string }[],
  ) => {
    const chosen = choices.find((choice) => choice.value === value[key]);
    return chosen
      ? [
          {
            key,
            label: chosen.chip ?? chosen.label,
            remove: () => onChange({ ...value, [key]: "" }),
          },
        ]
      : [];
  };
  const flag = (key: "favourite" | "originals", text: string) =>
    value[key] ? [{ key, label: text, remove: () => onChange({ ...value, [key]: false }) }] : [];
  return [
    ...single("date", dateChoices),
    ...single("rating", ratingChoices),
    ...single("viewed", viewedChoices),
    ...single("comparison", comparisonChoices),
    ...single("work", workChoices),
    ...flag("favourite", "Favourites"),
    ...flag("originals", "Originals Only"),
    ...extra,
    ...facets.flatMap((facet) =>
      value[facet].map((each) => ({
        key: `${facet}:${each}`,
        label: valueLabel(names, facet, each),
        remove: () =>
          onChange({ ...value, [facet]: value[facet].filter((other) => other !== each) }),
      })),
    ),
  ];
}

/** The gallery's Filter popup: each filter's choices as chips, sections A–Z. */
export function FilterPanel({
  value: applied,
  onChange: apply,
  facetCounts,
  compare,
  rating,
}: {
  value: GalleryFilters;
  onChange: (value: GalleryFilters) => void;
  facetCounts: {
    data?: StoreGalleryFacets;
    error: Error | null;
    isFetching: boolean;
    refetch: () => unknown;
  };
  /** Comparison Status needs the Compare plugin. */
  compare: boolean;
  /** Review offers no Rating. */
  rating: boolean;
}) {
  // A chip shows as chosen at once while the gallery behind it updates without blocking input.
  const [value, show] = useOptimistic(applied);
  const onChange = (next: GalleryFilters) =>
    startTransition(() => {
      show(next);
      apply(next);
    });
  const names = useFacetNames(Boolean(facetCounts.data?.loras?.length));
  const { profiles } = useProfiles();
  const single = (
    key: "comparison" | "date" | "rating" | "viewed" | "work",
    title: string,
    data: Option[],
  ) => (
    <FilterChoices
      label={title}
      data={data}
      value={value[key] || null}
      onChange={(choice) => onChange({ ...value, [key]: choice ?? emptyFilters[key] })}
    />
  );
  const sections: { key: string; node: ReactNode }[] = [
    { key: "Date", node: single("date", "Date", dateChoices) },
    ...(rating ? [{ key: "Rating", node: single("rating", "Rating", ratingChoices) }] : []),
    { key: "Viewed Status", node: single("viewed", "Viewed Status", viewedChoices) },
    {
      key: "Show",
      node: (
        <FilterChoices
          multiple
          label="Show"
          data={marksChoices}
          value={marksChoices.flatMap(({ value: key }) =>
            value[key as "favourite" | "originals"] ? [key] : [],
          )}
          onChange={(chosen) =>
            onChange({
              ...value,
              favourite: chosen.includes("favourite"),
              originals: chosen.includes("originals"),
            })
          }
        />
      ),
    },
    { key: "Work Status", node: single("work", "Work Status", workChoices) },
    ...(compare
      ? [
          {
            key: "Comparison Status",
            node: single("comparison", "Comparison Status", comparisonChoices),
          },
        ]
      : []),
  ];
  for (const facet of facets) {
    const options = optionsOf(profiles, names, facet, facetCounts.data?.[facet], value[facet]);
    // One origin alone wouldn't narrow the list, until it is chosen.
    const narrows = facet !== "origins" || options.length > 1 || value.origins.length > 0;
    if (!options.length || !narrows) continue;
    sections.push({
      key: facetLabels[facet],
      node: (
        <FilterChoices
          multiple
          searchable={
            facet === "models" || facet === "loras" || facet === "tags" ? undefined : false
          }
          label={facetLabels[facet]}
          data={options}
          value={value[facet]}
          onChange={(chosen) => onChange({ ...value, [facet]: chosen })}
        />
      ),
    });
  }
  sections.sort((a, b) => compareNames(a.key, b.key));
  return (
    <Stack gap="md">
      {facetCounts.error && (
        <Button
          {...chipProps}
          color="red"
          variant="light"
          leftSection={<icons.retry />}
          disabled={facetCounts.isFetching}
          onClick={() => void facetCounts.refetch()}
        >
          Couldn't Load Filters
        </Button>
      )}
      {sections.flatMap(({ key, node }, index) => [
        ...(index > 0 ? [<Divider key={`${key}-divider`} />] : []),
        <Fragment key={key}>{node}</Fragment>,
      ])}
    </Stack>
  );
}
