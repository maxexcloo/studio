import { Button, Divider, Stack } from "@mantine/core";
import { Fragment, type ReactNode } from "react";
import type { StoreFacetValue, StoreGalleryFacets } from "studio-web/types";

import { compareNames } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { FilterChoices } from "../../ui/SectionToolbar";
import { chipProps } from "../generation/chip";
import { modelName } from "../generation/composer/models";
import type { FilterChip } from "./GalleryFilters";
import {
  type DateFilter,
  type Facet,
  type GalleryFilters,
  emptyFilters,
  facets,
} from "./galleryState";

type Option = { value: string; label: string; count?: number };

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
  chat: "Chat",
  dream: "Dream",
  landscape: "Landscape",
  other: "Neither",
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
const marksChoices = [
  { value: "favourite", label: "Favourites" },
  { value: "originals", label: "Originals Only" },
];

/** A facet value as people read it: a model's name, a band's or origin's label. */
const valueLabel = (facet: Facet, value: string) =>
  facet === "models" ? modelName(value) : (valueLabels[value] ?? value);

function optionsOf(facet: Facet, values: StoreFacetValue[] | null | undefined, chosen: string[]) {
  const listed = values ?? [];
  const options: Option[] = [
    ...listed.map(({ count, value }) => ({ count, label: valueLabel(facet, value), value })),
    ...chosen
      .filter((value) => !listed.some((each) => each.value === value))
      .map((value) => ({ label: valueLabel(facet, value), value })),
  ];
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
  const single = (
    key: "comparison" | "date" | "rating" | "viewed",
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
    ...flag("favourite", "Favourites"),
    ...flag("originals", "Originals Only"),
    ...extra,
    ...facets.flatMap((facet) =>
      value[facet].map((each) => ({
        key: `${facet}:${each}`,
        label: valueLabel(facet, each),
        remove: () =>
          onChange({ ...value, [facet]: value[facet].filter((other) => other !== each) }),
      })),
    ),
  ];
}

/** The gallery's Filter popup: each filter's choices as chips, sections A–Z. */
export function FilterPanel({
  value,
  onChange,
  facetCounts,
  compare,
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
}) {
  const single = (
    key: "comparison" | "date" | "rating" | "viewed",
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
    { key: "Rating", node: single("rating", "Rating", ratingChoices) },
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
    const options = optionsOf(facet, facetCounts.data?.[facet], value[facet]);
    if (!options.length) continue;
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
          leftSection={<icons.retry size={15} />}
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
