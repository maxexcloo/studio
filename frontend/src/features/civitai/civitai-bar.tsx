import { createEffect, createSignal, For, Show, untrack } from "solid-js";

import { collate } from "../../lib/sort";
import { useMe } from "../../queries/settings";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Chips } from "../../ui/chips";
import { FilterFacets } from "../../ui/filter-facets";
import { FilterPopup } from "../../ui/filter-popup";
import { Section, ShowMore } from "../../ui/group";
import type { MenuItem } from "../../ui/menu";
import { SearchField, TextField } from "../../ui/text-field";
import { layoutRows, showRows } from "../../ui/tile-view";
import { BrowseSort } from "../browse/sort";
import type { Mine } from "./civitai-mine";
import {
  clearFilters,
  installedOnly,
  isMedia,
  LENGTHS,
  kind,
  period,
  PERIODS,
  ranked,
  RATINGS,
  spans,
  timed,
  scoped,
  setSort,
  setView,
  shown,
  sort,
  SORTS,
  TYPES,
  view,
} from "./civitai-options";

/** A typed filter, applied on Enter or when it loses focus. */
function Typed(props: { label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = createSignal(untrack(() => props.value));
  const apply = () => text().trim() !== props.value && props.onChange(text().trim());
  // A chip removing it, or Use Default, empties the field too, so leaving it never puts the filter back.
  createEffect(
    () => props.value,
    (value) => {
      if (untrack(text).trim() !== value) setText(value);
    },
  );
  return (
    <Section title={props.label}>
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
    </Section>
  );
}

/** Any number of named choices as toggles. */
const Several = (props: {
  label: string;
  options: Record<string, string>;
  value: string[];
  onChange: (v: string[]) => void;
}) => (
  <Chips
    label={props.label}
    options={Object.values(props.options)}
    value={props.value.map((v) => props.options[v] ?? v)}
    onChange={(names) =>
      props.onChange(Object.keys(props.options).filter((k) => names.includes(props.options[k]!)))
    }
  />
);

/** The base models to narrow to: this Studio's own first, then each by name, found by a search. */
function Bases(props: { mine: Mine }) {
  const [all, setAll] = createSignal(false);
  const [q, setQ] = createSignal("");
  const term = () => q().trim().toLowerCase();
  const own = () => props.mine.bases();
  // This Studio's own and those chosen first, each group A–Z.
  const first = () => [...new Set([...own(), ...view.bases])].sort(collate);
  const rest = () =>
    props.mine
      .all()
      .filter((b) => !first().includes(b))
      .sort(collate);
  const shown = () =>
    term()
      ? [...first(), ...rest()].filter((b) => b.toLowerCase().includes(term()))
      : all() || !first().length
        ? [...first(), ...rest()]
        : first();
  return (
    <div class="space-y-2">
      <SearchField label="Search Base Models" value={q()} onChange={setQ} />
      <Chips
        label="Base Model"
        options={shown()}
        value={view.bases}
        onChange={(bases) => setView({ bases: [...bases] })}
      />
      <Show when={own().length && rest().length && !term()}>
        <ShowMore expanded={all()} onToggle={() => setAll(!all())} count={rest().length} />
      </Show>
    </div>
  );
}

/** A filter with one choice beside Any. */
const Only = (props: {
  title: string;
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) => (
  <FilterFacets
    facets={[
      {
        title: props.title,
        value: props.on ? "on" : "",
        options: [{ value: "on", label: props.label }],
        onChange: (v) => props.onChange(!!v),
      },
    ]}
  />
);

/** Every filter in one panel, A–Z: for models their status, tag and type too; for media whether it has a prompt. */
export function Filters(props: { mine: Mine }) {
  const me = useMe();
  const ratings = () =>
    Object.fromEntries(
      Object.entries(RATINGS).slice(0, me.data?.access.features?.uncensoredModels ? undefined : 2),
    );
  const active = () =>
    +!!view.bases.length +
    +!!view.ratings.length +
    +!!view.creator +
    +view.hideOwned +
    +timed() +
    +installedOnly() +
    (isMedia() ? +view.prompted + +!!view.mediaTag : +!!view.types.length + +!!view.tag);
  return (
    <FilterPopup active={active()} onReset={clearFilters}>
      <Show when={!scoped()}>
        <Section title="Base Model">
          <Bases mine={props.mine} />
        </Section>
      </Show>
      <Typed label="Creator" value={view.creator} onChange={(creator) => setView({ creator })} />
      <Only
        title="Imported"
        label="Hide Imported"
        on={view.hideOwned}
        onChange={(hideOwned) => setView({ hideOwned })}
      />
      <Show when={view.tab === "videos"}>
        <Section title="Length">
          <Several
            label="Length"
            options={LENGTHS}
            value={view.lengths}
            onChange={(lengths) => setView({ lengths })}
          />
        </Section>
      </Show>
      <Show when={isMedia()}>
        <Only
          title="Prompt"
          label="Has Prompt"
          on={view.prompted}
          onChange={(prompted) => setView({ prompted })}
        />
      </Show>
      <Section title="Rating">
        <Several
          label="Rating"
          options={ratings()}
          value={view.ratings}
          onChange={(ratings) => setView({ ratings })}
        />
      </Section>
      <Show when={!isMedia()}>
        <Only
          title="Status"
          label="Installed"
          on={view.installed}
          onChange={(installed) => setView({ installed })}
        />
        <Typed label="Tag" value={view.tag} onChange={(tag) => setView({ tag })} />
        <Section title="Type">
          <Several
            label="Type"
            options={TYPES}
            value={view.types}
            onChange={(types) => setView({ types })}
          />
        </Section>
      </Show>
    </FilterPopup>
  );
}

/** How the listing shows, kept per account, as View's rows: its layout, then what each card shows. */
export const viewItems = (): MenuItem[] => [
  ...layoutRows(view.display, (display) => setView({ display })),
  // A feed's cards hold their actions, badges and captions themselves.
  ...(view.display === "feed"
    ? []
    : showRows(shown(), (patch) => setView({ show: { ...view.show, ...patch } }))),
];

/**
 * Sort, named on its button: each ranked sort once for each time (`Most Reactions – This Week`), then
 * Newest and Oldest, as Reddit's. A post's sorts, and those followed, cover all of it, so they keep
 * their pairs, with no times.
 */
export function ListingSort() {
  const groups = () => {
    const pairs = SORTS[kind()];
    const all = pairs.flat();
    return (
      spans() ? [...all.filter(ranked).map((s) => [s]), all.filter((s) => !ranked(s))] : pairs
    ).map((group) => group.map((s) => ({ value: s, label: s })));
  };
  return (
    <BrowseSort
      groups={groups()}
      value={sort()}
      onChange={(s) => setSort(s)}
      time={
        spans()
          ? {
              options: Object.entries(PERIODS).map(([value, label]) => ({ value, label })),
              value: period(),
              ranks: ranked,
              onChange: setSort,
            }
          : undefined
      }
    />
  );
}

/** What is chosen in Search and Filters, in order, each removed at a tap; nothing when nothing is. */
export function ActiveChips(props: { inline?: boolean }) {
  const chips = (): { label: string; off: () => void }[] => [
    ...(view.q ? [{ label: `Search: ${view.q}`, off: () => setView({ q: "" }) }] : []),
    ...(view.saved
      ? []
      : [
          ...(isMedia() && view.prompted
            ? [{ label: "Has Prompt", off: () => setView({ prompted: false }) }]
            : []),
          ...(view.hideOwned
            ? [{ label: "Hide Imported", off: () => setView({ hideOwned: false }) }]
            : []),
          ...(installedOnly()
            ? [{ label: "Installed", off: () => setView({ installed: false }) }]
            : []),
          ...(scoped() ? [] : view.bases).map((b) => ({
            label: b,
            off: () => setView({ bases: view.bases.filter((x) => x !== b) }),
          })),
          ...(view.creator
            ? [{ label: `By ${view.creator}`, off: () => setView({ creator: "" }) }]
            : []),
          ...view.ratings.map((r) => ({
            label: RATINGS[r]!,
            off: () => setView({ ratings: view.ratings.filter((x) => x !== r) }),
          })),
          ...(timed() ? view.lengths : []).map((l) => ({
            label: LENGTHS[l]!,
            off: () => setView({ lengths: view.lengths.filter((x) => x !== l) }),
          })),
          ...(isMedia()
            ? view.mediaTag
              ? [{ label: view.mediaTag.name, off: () => setView({ mediaTag: undefined }) }]
              : []
            : [
                ...(view.tag ? [{ label: view.tag, off: () => setView({ tag: "" }) }] : []),
                ...view.types.map((t) => ({
                  label: TYPES[t] ?? t,
                  off: () => setView({ types: view.types.filter((x) => x !== t) }),
                })),
              ]),
        ]),
  ];
  return (
    <div class={props.inline ? "min-w-0 empty:hidden" : "empty:hidden"}>
      <ActiveFilters active={chips().length} inline={props.inline}>
        <For each={chips()} keyed={(c) => c.label}>
          {(c) => <FilterChip label={c().label} onRemove={() => c().off()} />}
        </For>
      </ActiveFilters>
    </div>
  );
}
