import { LayoutGrid, X } from "lucide";
import { createEffect, createSignal, For, Show, untrack } from "solid-js";

import { collate } from "../../lib/sort";
import { desktop } from "../../lib/viewport";
import { useMe } from "../../queries/settings";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { Chips } from "../../ui/chips";
import { FilterPopup, FilterSection } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { captions } from "../../ui/menu-items";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { SwitchRow } from "../../ui/switch";
import { SearchField, TextField } from "../../ui/text-field";
import type { Mine } from "./civitai-mine";
import {
  clearFilters,
  installedOnly,
  isMedia,
  LENGTHS,
  kind,
  LAYOUTS,
  period,
  PERIODS,
  ranked,
  RATINGS,
  timed,
  scoped,
  setSort,
  setView,
  sort,
  SORTS,
  TYPES,
  view,
} from "./civitai-options";

type Choices = {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
};
/** A choice's options as a menu's rows. */
export const rows = (of: Choices): MenuItem[] =>
  of.options.map((o) => ({
    label: o.label,
    checked: o.value === of.value,
    onSelect: () => of.onChange(o.value),
  }));

/** A choice named by what it is set to, opening its options. */
export function Choice(props: Choices) {
  return (
    <Menu
      label={props.label}
      placement="bottom-start"
      items={rows(props)}
      trigger={(p) => (
        <Button
          {...p}
          variant="ghost"
          menu
          aria-label={props.label}
          class="shrink-0 px-2! text-sm font-medium"
        >
          {props.options.find((o) => o.value === props.value)?.label}
        </Button>
      )}
    />
  );
}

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
        <Button variant="ghost" size="sm" onClick={() => setAll(!all())}>
          {all() ? "Show Less" : `Show More (${rest().length})`}
        </Button>
      </Show>
    </div>
  );
}

/** Every filter in one panel, A–Z: for models their tag and type too; for media the prompt switch. */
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
      <Show when={!desktop()}>
        <ActiveChips />
      </Show>
      <Show when={isMedia()}>
        <SwitchRow
          label="Has Prompt"
          hint="Only those with generation details."
          checked={view.prompted}
          onChange={(prompted) => setView({ prompted })}
        />
      </Show>
      <SwitchRow
        label="Hide Imported"
        hint="Skips models and media you have."
        checked={view.hideOwned}
        onChange={(hideOwned) => setView({ hideOwned })}
      />
      <Show when={!isMedia()}>
        <SwitchRow
          label="Installed"
          hint="Only models this Studio has."
          checked={view.installed}
          onChange={(installed) => setView({ installed })}
        />
      </Show>
      <Show when={!scoped()}>
        <FilterSection title="Base Model">
          <Bases mine={props.mine} />
        </FilterSection>
      </Show>
      <Typed label="Creator" value={view.creator} onChange={(creator) => setView({ creator })} />
      <FilterSection title="Rating">
        <Several
          label="Rating"
          options={ratings()}
          value={view.ratings}
          onChange={(ratings) => setView({ ratings })}
        />
      </FilterSection>
      <Show when={view.tab === "videos"}>
        <FilterSection title="Length">
          <Several
            label="Length"
            options={LENGTHS}
            value={view.lengths}
            onChange={(lengths) => setView({ lengths })}
          />
        </FilterSection>
      </Show>
      <Show when={!isMedia()}>
        <Typed label="Tag" value={view.tag} onChange={(tag) => setView({ tag })} />
        <FilterSection title="Type">
          <Several
            label="Type"
            options={TYPES}
            value={view.types}
            onChange={(types) => setView({ types })}
          />
        </FilterSection>
      </Show>
    </FilterPopup>
  );
}

/** How the listing shows, kept per account: its layout, then what each card shows. */
export function ViewOptions() {
  return (
    <Menu
      label="View"
      items={() => [
        ...LAYOUTS.map((l, i) => ({
          section: i ? undefined : "Layout",
          label: l.label,
          checked: view.display === l.value,
          onSelect: () => setView({ display: l.value }),
        })),
        {
          section: "Show",
          label: "Badges",
          description: "Type, prompt and what you have.",
          checked: view.badges,
          toggle: true,
          onSelect: () => setView({ badges: !view.badges }),
        },
        ...(view.display === "feed"
          ? []
          : [captions(view.captions, (on) => setView({ captions: on }))]),
      ]}
      trigger={(p) => (
        <Button {...p} variant="ghost" label="View">
          <Icon of={LayoutGrid} />
        </Button>
      )}
    />
  );
}

/** A listing's line beside its tabs: what narrows it, as the gallery's chips; phones show only whose it is. */
export function ListingStrip() {
  return (
    <Show when={desktop()} fallback={<Scope />}>
      <ActiveChips inline />
    </Show>
  );
}

/**
 * Sort, short: pairs of the most alike, a ranked sort's time ranges opening beside it, then Newest
 * and Oldest, which rank none. The button names the whole choice (`Most Reactions · Week`). One
 * creator's or model's listing shows from all time, so its sorts have no ranges.
 */
export function ListingSort() {
  const ranged = (s: string) => ranked(s) && !scoped();
  const named = (s: { sort: string; period: string }) =>
    ranged(s.sort) ? `${s.sort}:${s.period}` : s.sort;
  const groups = (): SortChoice<string>[][] =>
    SORTS[kind()].map((pair) =>
      pair.map((s) => ({
        value: s,
        label: s,
        ...(ranged(s) && {
          ranges: Object.entries(PERIODS).map(([p, name]) => ({
            value: `${s}:${p}`,
            label: name,
            // Week, Month, All: the period's own name.
            short: p.replace("Time", ""),
          })),
        }),
      })),
    );
  return (
    <SortMenu
      groups={groups()}
      value={named({ sort: sort(), period: period() })}
      onChange={(chosen) => setSort(...(chosen.split(":") as [string, string?]))}
      named
    />
  );
}

/** Whose or what a phone's listing is of, such as one creator's, and the way back to all of it. */
function Scope() {
  const of = () =>
    [
      view.creator && `By ${view.creator}`,
      view.following && "Following",
      isMedia() ? view.mediaTag?.name : view.tag,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <Show when={of()}>
      <Button
        variant="secondary"
        size="sm"
        class="min-w-11 shrink px-2"
        aria-label={`Remove ${of()}`}
        onClick={() => setView({ creator: "", following: false, tag: "", mediaTag: undefined })}
      >
        <span class="min-w-0 truncate">{of()}</span>
        <Icon of={X} class="shrink-0" />
      </Button>
    </Show>
  );
}

/** What is chosen in Filters, in its order, each removed at a tap; nothing when nothing is. */
function ActiveChips(props: { inline?: boolean }) {
  const chips = (): { label: string; off: () => void }[] => [
    ...(isMedia() && view.prompted
      ? [{ label: "Has Prompt", off: () => setView({ prompted: false }) }]
      : []),
    ...(view.hideOwned
      ? [{ label: "Hide Imported", off: () => setView({ hideOwned: false }) }]
      : []),
    ...(installedOnly() ? [{ label: "Installed", off: () => setView({ installed: false }) }] : []),
    ...(scoped() ? [] : view.bases).map((b) => ({
      label: b,
      off: () => setView({ bases: view.bases.filter((x) => x !== b) }),
    })),
    ...(view.creator ? [{ label: `By ${view.creator}`, off: () => setView({ creator: "" }) }] : []),
    ...(view.following ? [{ label: "Following", off: () => setView({ following: false }) }] : []),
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
  ];
  return (
    <div class="shrink-0 empty:hidden">
      <ActiveFilters active={chips().length} inline={props.inline}>
        <For each={chips()} keyed={(c) => c.label}>
          {(c) => <FilterChip label={c().label} onRemove={() => c().off()} />}
        </For>
      </ActiveFilters>
    </div>
  );
}
