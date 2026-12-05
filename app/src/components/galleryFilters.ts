// Gallery's Filter, Sort and Date menus, and the Filters page's rows: every facet Studio counts
// (model, LoRA, tag, size, aspect, origin) plus rating, favourites, unviewed, originals and
// comparisons.
import { router } from "expo-router";
import type { StoreFacetValue, StoreGalleryFacets } from "studio-web/types";

import type { Month } from "@/data/gallery";
import {
  changeGallery,
  type FacetKey,
  filterCount,
  type GalleryState,
  initialGallery,
  type RatingFilter,
  type Sort,
  type Strictness,
} from "@/state/gallery";
import type { Action, Field, FormSection, MenuProps } from "@/ui/types";

const RATINGS: [RatingFilter, string][] = [
  ["all", "Any Rating"],
  ["like", "Liked"],
  ["dislike", "Disliked"],
];

const SORTS: [Sort, string][] = [
  ["newest", "Newest First"],
  ["oldest", "Oldest First"],
  ["liked", "Liked First"],
  ["disliked", "Disliked First"],
  ["random", "Random"],
  ["variety", "Variety"],
];
export const sortLabel = (sort: Sort) => SORTS.find(([value]) => value === sort)![1];

const STRICTNESS: [Strictness, string][] = [
  ["close", "Close"],
  ["similar", "Similar"],
  ["loose", "Loose"],
];

/** Every filter off, keeping the view, search and order. */
export const clearFilters = (state: GalleryState): Partial<GalleryState> => ({
  ...initialGallery,
  collection: state.collection,
  query: state.query,
  set: state.set,
  similar: state.similar,
  sort: state.sort,
  view: state.view,
});

const toggle = (title: string, key: "favourite" | "originals" | "unviewed", on: boolean) => ({
  key,
  onPress: () => changeGallery({ [key]: !on }),
  selected: on,
  title,
});

/** The Filter pill: quick choices, then the Filters page and Clear Filters. */
export function filterMenu(state: GalleryState): MenuProps {
  const count = filterCount(state);
  return {
    actions: [
      ...RATINGS.map(([value, title]) => ({
        key: value,
        onPress: () => changeGallery({ rating: value }),
        selected: state.rating === value,
        title,
      })),
      toggle("Favourites", "favourite", state.favourite),
      toggle("Unviewed", "unviewed", state.unviewed),
      {
        icon: "filter",
        key: "more",
        onPress: () => router.push("/filters"),
        title: "All Filters…",
      },
      ...(count
        ? [
            {
              key: "clear",
              onPress: () => changeGallery(clearFilters(state)),
              title: "Clear Filters",
            },
          ]
        : []),
    ],
    icon: "filter",
    label: count ? `Filter · ${count}` : "Filter",
  };
}

export const sortMenu = (state: GalleryState): MenuProps => ({
  actions: SORTS.map(([value, title]) => ({
    key: value,
    onPress: () => changeGallery({ sort: value, until: undefined }),
    selected: state.sort === value,
    title,
  })),
  icon: "sort",
  label: "Sort",
  picker: true,
});

/**
 * The date scrubber: jump to a month, newest first from there, with each month's count. Months
 * sit in a submenu per year, so years of work stay one short menu.
 */
export function dateMenu(state: GalleryState, months: Month[]): MenuProps {
  const chosen = months.find((month) => month.until === state.until);
  const years = [...new Set(months.map((month) => month.year))];
  return {
    actions: [
      {
        key: "any",
        onPress: () => changeGallery({ until: undefined }),
        selected: !state.until,
        title: "Any Date",
      },
      ...years.map((year) => {
        const inYear = months.filter((month) => month.year === year);
        return {
          detail: String(inYear.reduce((total, month) => total + month.count, 0)),
          key: year,
          menu: inYear.map((month) => ({
            detail: String(month.count),
            key: String(month.until),
            onPress: () => changeGallery({ sort: "newest", until: month.until }),
            selected: month.until === state.until,
            title: month.label,
          })),
          onPress: () => undefined,
          selected: chosen?.year === year,
          title: year,
        };
      }),
    ],
    icon: "history",
    label: chosen?.label ?? "Date",
  };
}

export const strictnessMenu = (similar: NonNullable<GalleryState["similar"]>): MenuProps => ({
  actions: STRICTNESS.map(([value, title]) => ({
    key: value,
    onPress: () => changeGallery({ similar: { ...similar, strictness: value } }),
    selected: similar.strictness === value,
    title,
  })),
  icon: "compare",
  label: "Strictness",
  picker: true,
});

/** Find Similar on a tile: the gallery shows items that look like it. */
export const similarAction = (id: number): Action => ({
  icon: "vary",
  key: "similar",
  onPress: () => changeGallery({ similar: { id, strictness: "similar" } }),
  title: "Find Similar",
});

const SIZE_LABELS: Record<string, string> = {
  "1.5k-2k": "1.5K–2K",
  "1k-1.5k": "1K–1.5K",
  "over-2k": "Over 2K",
  "up-to-1k": "Up to 1K",
};
const ORIGIN_LABELS: Record<string, string> = { chat: "Chat", dream: "Dream", other: "Studio" };
const titled = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const FACETS: [FacetKey, keyof StoreGalleryFacets, string, (value: string) => string][] = [
  ["models", "models", "Model", (value) => value],
  ["loras", "loras", "LoRA", (value) => value],
  ["tags", "tags", "Tag", (value) => value],
  ["sizes", "sizes", "Size", (value) => SIZE_LABELS[value] ?? value],
  ["aspects", "aspects", "Aspect", titled],
  ["origins", "origins", "Origin", (value) => ORIGIN_LABELS[value] ?? value],
];

/** A facet's values by count, keeping chosen ones the view no longer counts. */
function facetFields(
  state: GalleryState,
  key: FacetKey,
  values: StoreFacetValue[],
  label: (value: string) => string,
): Field[] {
  const counted = [...values].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  const extra = state[key].filter((value) => !counted.some((each) => each.value === value));
  return [...counted, ...extra.map((value) => ({ count: 0, value }))].map(({ count, value }) => ({
    description: count === 1 ? "1 Item" : `${count} Items`,
    id: `${key}-${value}`,
    kind: "check",
    label: label(value),
    onChange: (on: boolean) =>
      changeGallery({
        [key]: on ? [...state[key], value] : state[key].filter((each) => each !== value),
      }),
    value: state[key].includes(value),
  }));
}

/** The Filters page: quick choices, each facet with its counts, then Clear Filters. */
export function filterSections(
  state: GalleryState,
  facets: StoreGalleryFacets | undefined,
  compare: boolean,
): FormSection[] {
  const show: Field[] = [
    {
      id: "rating",
      kind: "choice",
      label: "Rating",
      onChange: (value) => changeGallery({ rating: value as RatingFilter }),
      options: RATINGS.map(([value, label]) => ({ label, value })),
      style: "segmented",
      value: state.rating,
    },
    ...(compare && state.view !== "comparisons"
      ? [
          {
            id: "comparison",
            kind: "choice" as const,
            label: "Comparisons",
            onChange: (value: string) =>
              changeGallery({
                comparison: value === "any" ? undefined : (value as "compared" | "standalone"),
              }),
            options: [
              { label: "Any", value: "any" },
              { label: "In a Comparison", value: "compared" },
              { label: "Not Compared", value: "standalone" },
            ],
            style: "menu" as const,
            value: state.comparison ?? "any",
          },
        ]
      : []),
    ...[
      toggle("Favourites", "favourite", state.favourite),
      toggle("Unviewed", "unviewed", state.unviewed),
      toggle("Originals Only", "originals", state.originals),
    ].map(({ key, selected, title }) => ({
      id: key,
      kind: "toggle" as const,
      label: title,
      onChange: (on: boolean) => changeGallery({ [key]: on }),
      value: selected,
    })),
  ];
  const sections: FormSection[] = [{ fields: show, id: "show", title: "Show" }];
  for (const [key, facet, title, label] of FACETS) {
    const fields = facetFields(state, key, facets?.[facet] ?? [], label);
    if (fields.length)
      sections.push({
        collapsed: fields.length > 8,
        fields,
        id: key,
        title: `${title} (${fields.length})`,
      });
  }
  sections.push({
    fields: [
      {
        action: {
          disabled: filterCount(state) === 0,
          key: "clear",
          onPress: () => changeGallery(clearFilters(state)),
          title: "Clear Filters",
        },
        id: "clear",
        kind: "button",
      },
    ],
    id: "clear",
  });
  return sections;
}
