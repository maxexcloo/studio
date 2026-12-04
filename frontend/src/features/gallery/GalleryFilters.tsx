import { Button, Divider, Group, Scroller, SegmentedControl, Stack } from "@mantine/core";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { ChevronDown, X } from "lucide-react";
import { Fragment, type ReactNode, useMemo, useState } from "react";

import {
  type GalleryDate,
  type GalleryFacet,
  type GalleryFilterValues,
  type GalleryReviewRating,
  galleryFacets,
} from "../../../../shared/gallery-filters";
import { galleryOrigins } from "../../../../shared/gallery-origin";
import type { MediaKind } from "../../../../shared/media";
import { type Profile, loraName, profileNameParts } from "../../../../shared/profiles";
import { api } from "../../api";
import { ChipPopup } from "../../ui/ChipPopup";
import { compareNames } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { FilterChoices } from "../../ui/SectionToolbar";
import { chipProps } from "../generation/chip";
import { useGenerationActions } from "../generation/GenerationProvider";
import { loraInfoQuery } from "../generation/LoraPicker";
import { profileName, shownProfileName } from "../generation/payload";

import classes from "./GalleryFilters.module.css";

interface GalleryFilterOption {
  value: string;
  label: string;
  description?: string;
  /** How many items carry it (caption tags). */
  count?: number;
  /** Every recorded value the option stands for, when one clean name covers several. */
  keys?: string[];
}
/** An active filter's chip; one with a `choice` opens it beside its remove button, to change in place. */
export interface FilterChip {
  key: string;
  label: string;
  remove: () => void;
  choice?: {
    label: string;
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
  };
}
const keysOf = (option: GalleryFilterOption) => option.keys || [option.value];

/** Every rating menu's choices. All is liked and unrated: disliked results stay hidden. */
export const ratingChoices: { value: GalleryReviewRating; label: string }[] = [
  { value: "all", label: "All" },
  { value: "unrated", label: "Unrated" },
  { value: "liked", label: "Liked" },
  { value: "disliked", label: "Disliked" },
];
const viewedChoices = [
  { value: "", label: "All" },
  { value: "unviewed", label: "Unviewed" },
  { value: "viewed", label: "Viewed" },
] as const;
const comparisonChoices = [
  { value: "compared", label: "Comparisons" },
  { value: "standalone", label: "Standalone" },
];

/** The date filter's choices, and Review's times; each reaches back from the start of today. */
export const galleryDates: {
  value: Exclude<GalleryDate, "">;
  label: string;
  chip: string;
}[] = [
  { value: "day", label: "Today", chip: "Today" },
  { value: "week", label: "Week", chip: "Past Week" },
  { value: "month", label: "Month", chip: "Past Month" },
  { value: "year", label: "Year", chip: "Past Year" },
];

export const emptyGalleryFilters: GalleryFilterValues = {
  model: [],
  lora: [],
  size: [],
  aspect: [],
  tag: [],
  origin: [],
  date: "",
  rating: "",
  viewed: "",
  comparison: "",
  uploads: false,
};

const galleryFacetsQuery = (kind?: MediaKind) =>
  queryOptions({
    queryKey: ["gallery-filters", kind || ""],
    staleTime: 60_000,
    queryFn: () =>
      api<{
        models: string[];
        loras: string[];
        sizes: GalleryFilterOption[];
        aspects: GalleryFilterOption[];
        /** Caption tags, with counts. */
        tags: GalleryFilterOption[];
      }>(`/api/gallery/filters?type=${kind || ""}`),
  });

function byName(
  keys: string[],
  currentName: (key: string) => string | undefined,
): GalleryFilterOption[] {
  const named = new Map<string, string[]>();
  const historical: string[] = [];
  for (const key of keys) {
    const label = currentName(key);
    if (label) named.set(label, [...(named.get(label) || []), key]);
    else historical.push(key);
  }
  return [
    ...[...named]
      .sort(([a], [b]) => compareNames(a, b))
      .map(([label, keys]) => ({ value: keys[0], label, keys })),
    ...historical.sort(compareNames).map((key) => ({ value: key, label: key })),
  ];
}

/** Facet options include selected values even when they are absent from the listing. */
function useFacetOptions(kind: MediaKind | undefined, value: GalleryFilterValues, opened: boolean) {
  const { profiles } = useGenerationActions();
  const facets = useQuery({ ...galleryFacetsQuery(kind), enabled: opened });
  const loraInfo = useQuery({ ...loraInfoQuery, enabled: opened || value.lora.length > 0 });
  const facetData = facets.data;
  const loras = loraInfo.data?.loras;
  const { model: chosenModels, lora: chosenLoras } = value;
  const options = useMemo(() => {
    // A file takes the name its profiles share ("Flux Dev" from "Flux Dev · Fast" and "Flux Dev ·
    // Quality"), else their shared model label.
    const loaders = new Map<string, Profile[]>();
    for (const profile of profiles) {
      const files = new Set([profile.model, profile.baseModel, ...(profile.modelAliases || [])]);
      for (const { profile: backend } of profile.backendOptions || []) {
        files.add(backend?.model);
        files.add(backend?.baseModel);
        for (const alias of backend?.modelAliases || []) files.add(alias);
      }
      for (const file of files)
        if (file) loaders.set(file, [...(loaders.get(file) || []), profile]);
    }
    const sharedName = (using: Profile[]) => {
      const [first, ...rest] = using.map((profile) =>
        profileNameParts(profile.displayName || profile.label),
      );
      let length = 0;
      while (length < first.length && rest.every((parts) => parts[length] === first[length]))
        length++;
      return first.slice(0, length).join(" · ");
    };
    const modelNames = new Map(
      [...loaders].map(([file, using]) => {
        const labels = new Set(using.map((profile) => profile.recipe?.modelLabel));
        const label = labels.size === 1 ? [...labels][0] : undefined;
        return [
          file,
          sharedName(using) || (label && shownProfileName(label)) || profileName(using[0]),
        ];
      }),
    );
    for (const profile of profiles) modelNames.set(profile.id, profileName(profile));
    const keys = (key: "model" | "lora") => [
      ...new Set([
        ...(key === "model" ? facetData?.models || [] : facetData?.loras || []),
        ...(key === "model" ? chosenModels : chosenLoras),
      ]),
    ];
    return {
      model: byName(keys("model"), (key) => modelNames.get(key)),
      lora: byName(keys("lora"), (key) => {
        return loras && Object.hasOwn(loras, key) ? loraName(key, loras[key]) : undefined;
      }),
      size: facetData?.sizes || [],
      aspect: facetData?.aspects || [],
      tag: facetData?.tags || [],
      origin: galleryOrigins as GalleryFilterOption[],
    } satisfies Record<GalleryFacet, GalleryFilterOption[]>;
  }, [profiles, facetData, loras, chosenModels, chosenLoras]);
  return { facets, options };
}

interface FilterProps {
  kind?: MediaKind;
  value: GalleryFilterValues;
  onChange: (value: GalleryFilterValues) => void;
}

/**
 * The active filters as removable chips, one per value, plus any `extra` view choices. Uploads has
 * none: its own view shows it.
 */
export function useActiveFilters(
  { kind, value, onChange }: FilterProps,
  extra: FilterChip[] = [],
): FilterChip[] {
  const { options } = useFacetOptions(kind, value, false);
  const date = galleryDates.find((option) => option.value === value.date)?.chip;
  const comparison = comparisonChoices.find((choice) => choice.value === value.comparison);
  return [
    ...(date ? [{ key: "date", label: date, remove: () => onChange({ ...value, date: "" }) }] : []),
    ...(value.rating
      ? [
          {
            key: value.rating,
            label: ratingChoices.find((choice) => choice.value === value.rating)!.label,
            remove: () => onChange({ ...value, rating: "" }),
          },
        ]
      : []),
    ...(value.viewed
      ? [
          {
            key: "viewed",
            label: viewedChoices.find((choice) => choice.value === value.viewed)!.label,
            remove: () => onChange({ ...value, viewed: "" }),
          },
        ]
      : []),
    ...(comparison
      ? [
          {
            key: "comparison",
            label: comparison.label,
            remove: () => onChange({ ...value, comparison: "" }),
          },
        ]
      : []),
    ...extra,
    ...galleryFacets.flatMap((facet) => {
      const chosen = options[facet].filter((option) =>
        keysOf(option).some((key) => value[facet].includes(key)),
      );
      const named = new Set(chosen.flatMap(keysOf));
      return [
        ...chosen,
        ...value[facet].filter((key) => !named.has(key)).map((key) => ({ value: key, label: key })),
      ].map((option) => ({
        key: `${facet}:${option.value}`,
        label: option.label,
        remove: () =>
          onChange({
            ...value,
            [facet]: value[facet].filter((key) => !keysOf(option).includes(key)),
          }),
      }));
    }),
  ];
}

/**
 * Every image list's toolbar shares these parts: the active filters as removable chips with
 * Clear All, and the control that opens Gallery Filters.
 */
export function FilterChips({
  chips,
  onClear,
  children,
  wrap = false,
}: {
  chips: FilterChip[];
  onClear?: () => void;
  children?: ReactNode;
  wrap?: boolean;
}) {
  const contents = (
    <Group
      gap={6}
      wrap={wrap ? "wrap" : "nowrap"}
      py={4}
      role="group"
      aria-label="Active Filters"
      className={wrap ? classes.wrappedChips : undefined}
    >
      {chips.map((chip) =>
        chip.choice ? (
          <ChoiceChip key={chip.key} chip={chip} choice={chip.choice} />
        ) : (
          <Button
            key={chip.key}
            {...chipProps}
            variant="light"
            aria-label={`Remove ${chip.label} Filter`}
            rightSection={<X size={14} />}
            onClick={chip.remove}
          >
            {chip.label}
          </Button>
        ),
      )}
      {children}
      {onClear && chips.length > 1 && (
        <Button {...chipProps} variant="subtle" color="gray" onClick={onClear}>
          Clear Filters
        </Button>
      )}
    </Group>
  );
  return wrap ? (
    contents
  ) : (
    <Scroller className={classes.chips} edgeGradientColor="transparent" controlSize={28}>
      {contents}
    </Scroller>
  );
}

/** A chip whose popup changes its choice in place; Clear removes it, as its own ✕ does. */
function ChoiceChip({
  chip,
  choice,
}: {
  chip: FilterChip;
  choice: NonNullable<FilterChip["choice"]>;
}) {
  const [opened, setOpened] = useState(false);
  return (
    <Button.Group>
      <ChipPopup
        title={choice.label}
        floating
        position="bottom-start"
        opened={opened}
        onOpenedChange={setOpened}
        onClear={chip.remove}
        target={
          <Button
            {...chipProps}
            variant="light"
            aria-expanded={opened}
            rightSection={<ChevronDown size={14} />}
            onClick={() => setOpened(!opened)}
          >
            {chip.label}
          </Button>
        }
      >
        <SegmentedControl
          aria-label={choice.label}
          size="xs"
          value={choice.value}
          onChange={choice.onChange}
          data={choice.options}
        />
      </ChipPopup>
      <Button
        {...chipProps}
        variant="light"
        aria-label={`Remove ${chip.label} Filter`}
        onClick={chip.remove}
      >
        <X size={14} />
      </Button>
    </Button.Group>
  );
}

/**
 * The Origin filter the gallery and reference picker share, with the picker's choice of Originals
 * Only.
 */
export function ShowToggles({
  value,
  onChange,
  label = "Origin",
  originalsOnly = false,
  onOriginalsOnly,
}: Omit<FilterProps, "kind"> & {
  label?: string;
  originalsOnly?: boolean;
  onOriginalsOnly?: (on: boolean) => void;
}) {
  return (
    <Stack gap="md">
      <FilterChoices
        multiple
        label={label}
        data={galleryOrigins}
        value={value.origin}
        onChange={(origin) => onChange({ ...value, origin })}
      />
      {onOriginalsOnly && (
        <FilterChoices
          label="Versions"
          data={[{ value: "originals", label: "Originals Only" }]}
          value={originalsOnly ? "originals" : null}
          onChange={(choice) => onOriginalsOnly(Boolean(choice))}
        />
      )}
    </Stack>
  );
}

function withSelected(options: GalleryFilterOption[], selected: string[]) {
  return [
    ...options,
    ...selected
      .filter((value) => !options.some((option) => option.value === value))
      .map((value) => ({ value, label: value })),
  ];
}

/**
 * The gallery's Filter popup and the reference picker share the Show toggles, date and facets,
 * sorted by name; the picker adds a rating, which turns Uploads off.
 */
export function GalleryFilterPanel({
  kind,
  value,
  onChange,
  toggles,
  datePicker,
  mediaFacets = true,
  rating = false,
  viewed = false,
  comparison = false,
}: FilterProps & {
  toggles?: ReactNode;
  datePicker?: ReactNode;
  mediaFacets?: boolean;
  /** Offers the rating choices. */
  rating?: boolean;
  viewed?: boolean;
  comparison?: boolean;
}) {
  const { facets, options } = useFacetOptions(kind, value, mediaFacets);
  const lists = {
    ...options,
    aspect: withSelected(options.aspect, value.aspect),
    size: withSelected(options.size, value.size),
    tag: withSelected(options.tag, value.tag).sort((a, b) => compareNames(a.label, b.label)),
  };
  // A clean name stands for all its recorded values; searching any part of it finds it.
  const many = (key: GalleryFacet, label: string, searchable = false) => (
    <FilterChoices
      multiple
      searchable={searchable}
      label={label}
      data={lists[key]}
      value={lists[key]
        .filter((option) => keysOf(option).some((item) => value[key].includes(item)))
        .map((option) => option.value)}
      onChange={(next) =>
        onChange({
          ...value,
          [key]: next.flatMap((picked) =>
            keysOf(lists[key].find((option) => option.value === picked)!),
          ),
        })
      }
    />
  );
  const sections: { key: string; node: ReactNode }[] = [];
  if (mediaFacets && lists.aspect.length > 0)
    sections.push({ key: "Aspect Ratio", node: many("aspect", "Aspect Ratio") });
  if (comparison)
    sections.push({
      key: "Comparison Status",
      node: (
        <FilterChoices
          label="Comparison Status"
          data={comparisonChoices}
          value={value.comparison || null}
          onChange={(choice) =>
            onChange({ ...value, comparison: (choice ?? "") as GalleryFilterValues["comparison"] })
          }
        />
      ),
    });
  sections.push({
    key: "Date",
    node: datePicker ?? (
      <FilterChoices
        label="Date"
        data={galleryDates}
        value={value.date || null}
        onChange={(date) => onChange({ ...value, date: (date ?? "") as GalleryDate })}
      />
    ),
  });
  if (mediaFacets && lists.lora.length > 0)
    sections.push({ key: "LoRAs", node: many("lora", "LoRAs", true) });
  if (mediaFacets && lists.model.length > 0)
    sections.push({ key: "Models", node: many("model", "Models", true) });
  if (rating)
    sections.push({
      key: "Rating",
      node: (
        <FilterChoices
          label="Rating"
          data={ratingChoices.filter((choice) => choice.value !== "all")}
          value={value.rating || null}
          onChange={(choice) =>
            onChange({
              ...value,
              rating: (choice ?? "") as GalleryFilterValues["rating"],
            })
          }
        />
      ),
    });
  if (toggles) sections.push({ key: "Origin", node: toggles });
  if (mediaFacets && lists.size.length > 0)
    sections.push({ key: "Size", node: many("size", "Size") });
  if (mediaFacets && lists.tag.length > 0)
    sections.push({ key: "Tags", node: many("tag", "Tags", true) });
  if (viewed)
    sections.push({
      key: "Viewed Status",
      node: (
        <FilterChoices
          label="Viewed Status"
          data={viewedChoices.filter((choice) => choice.value)}
          value={value.viewed || null}
          onChange={(choice) =>
            onChange({ ...value, viewed: (choice ?? "") as GalleryFilterValues["viewed"] })
          }
        />
      ),
    });
  sections.sort((a, b) => compareNames(a.key, b.key));
  return (
    <Stack gap="md">
      {facets.error && (
        <Button
          {...chipProps}
          color="red"
          variant="light"
          leftSection={<icons.retry size={15} />}
          disabled={facets.isFetching}
          onClick={() => void facets.refetch()}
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
