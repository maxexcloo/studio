import { createSignal, Show, untrack } from "solid-js";

import { useLibraryItems } from "../../queries/library";
import { useMe } from "../../queries/settings";
import { FilterFacets, FilterPopup, FilterSection, type FilterFacet } from "../../ui/filter-popup";
import { TextField } from "../../ui/text-field";
import { ALL, KINDS, PERIODS, type Filters } from "./civitai-options";

/** Civitai's rating levels; accounts without uncensored models see PG and PG-13 only. */
const RATINGS = [
  ["PG", "1"],
  ["PG-13", "2"],
  ["R", "4"],
  ["X", "8"],
  ["XXX", "16"],
] as const;

/** A typed filter, applied on Enter or when it loses focus. */
function Typed(props: { label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = createSignal(untrack(() => props.value));
  const apply = () => text().trim() !== props.value && props.onChange(text().trim());
  return (
    <FilterSection title={props.label}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <TextField
          label={props.label}
          hideLabel
          placeholder="Any"
          value={text()}
          onChange={setText}
          onBlur={apply}
        />
      </form>
    </FilterSection>
  );
}

/** Civitai's lesser filters behind one Filters button: period, type, base model, rating, creator and, for models, tag; Any is each one's default. */
export function CivitaiFilters(props: {
  models: boolean;
  bases: string[];
  value: Filters;
  onChange: (patch: Partial<Filters>) => void;
}) {
  const me = useMe();
  const facet = (
    title: string,
    key: "period" | "type" | "base",
    any: string,
    options: string[],
  ): FilterFacet => ({
    title,
    value: props.value[key] === any ? "" : props.value[key],
    options: options.filter((o) => o !== any).map((o) => ({ value: o, label: o })),
    onChange: (v) => props.onChange({ [key]: v || any }),
  });
  const library = useLibraryItems(() => "models");
  // Bases Library already has models for come first, then the rest, each A–Z.
  const bases = () => {
    const have = new Set((library.isSuccess ? library.data : []).map((m) => m.source?.baseModel));
    return props.bases.toSorted(
      (a, b) => Number(have.has(b)) - Number(have.has(a)) || a.localeCompare(b),
    );
  };
  const ratings = () =>
    RATINGS.slice(0, me.data?.access.features?.uncensoredModels ? undefined : 2).map(
      ([label, value]) => ({ value, label }),
    );
  const facets = (): FilterFacet[] => [
    facet("Period", "period", "All Time", Object.keys(PERIODS)),
    ...(props.models ? [facet("Type", "type", "All Types", Object.keys(KINDS))] : []),
    facet("Base Model", "base", ALL, bases()),
    ...(!props.models && props.value.version
      ? [
          {
            title: "Version",
            value: String(props.value.version.id),
            options: [{ value: String(props.value.version.id), label: props.value.version.name }],
            onChange: (v: string) => !v && props.onChange({ version: undefined }),
          },
        ]
      : []),
    {
      title: "Rating",
      value: props.value.rating,
      options: ratings(),
      onChange: (rating) => props.onChange({ rating }),
    },
  ];
  const active = () =>
    facets().filter((f) => f.value).length +
    +!!props.value.creator +
    +!!(props.models && props.value.tag);
  return (
    <FilterPopup active={active()}>
      <FilterFacets facets={facets()} />
      <Typed
        label="Creator"
        value={props.value.creator}
        onChange={(creator) => props.onChange({ creator })}
      />
      <Show when={props.models}>
        <Typed label="Tag" value={props.value.tag} onChange={(tag) => props.onChange({ tag })} />
      </Show>
    </FilterPopup>
  );
}
