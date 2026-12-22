import { Bookmark, LayoutGrid, X } from "lucide";
import { createSignal, For, Show, untrack } from "solid-js";

import { columnsOn, withColumns } from "../../lib/columns";
import { desktop } from "../../lib/viewport";
import { useMe } from "../../queries/settings";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { Chips, ToggleChip } from "../../ui/chips";
import { CountBadge } from "../../ui/count-badge";
import { FilterPopup, FilterSection } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import { SwitchRow } from "../../ui/switch";
import { SearchField, TextField } from "../../ui/text-field";
import { Zoom } from "../../ui/zoom";
import type { Mine } from "./civitai-mine";
import {
  clearFilters,
  isMedia,
  LAYOUTS,
  MEDIA_SORTS,
  MODEL_SORTS,
  period,
  PERIODS,
  RATINGS,
  scoped,
  setView,
  TYPES,
  view,
} from "./civitai-options";
import type { SaveSearch as Saving } from "./civitai-saved";
import { SortButton } from "./frame";

type Choices = {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  /** The usual value. */
  standard?: string;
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
const same = (list: string[]) => list.map((s) => ({ value: s, label: s }));
const entries = (map: Record<string, string>) =>
  Object.entries(map).map(([value, label]) => ({ value, label }));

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

/** Any number of named choices as toggles. */
const Several = (props: {
  label: string;
  options: Record<string, string>;
  value: string[];
  onChange: (v: string[]) => void;
}) => (
  <div role="group" aria-label={props.label} class="flex flex-wrap gap-2">
    <For each={Object.keys(props.options)}>
      {(key) => (
        <ToggleChip
          pressed={props.value.includes(key)}
          onChange={(on) =>
            props.onChange(
              Object.keys(props.options).filter((k) => (k === key ? on : props.value.includes(k))),
            )
          }
        >
          {props.options[key]}
        </ToggleChip>
      )}
    </For>
  </div>
);

/** The base models to narrow to: this Studio's own at one tap, then each by name, found by a search. */
function Bases(props: { mine: Mine }) {
  const [all, setAll] = createSignal(false);
  const [q, setQ] = createSignal("");
  const term = () => q().trim().toLowerCase();
  const own = () => props.mine.bases();
  const first = () => [...new Set([...own(), ...view.bases])];
  const rest = () => props.mine.all().filter((b) => !first().includes(b));
  const shown = () =>
    term()
      ? [...first(), ...rest()].filter((b) => b.toLowerCase().includes(term()))
      : all() || !first().length
        ? [...first(), ...rest()]
        : first();
  return (
    <div class="space-y-2">
      <Show when={own().length}>
        <SwitchRow
          label="My Models"
          hint="Only what your models can run"
          checked={view.mine && !view.bases.length}
          onChange={(mine) => setView({ mine, bases: [] })}
        />
      </Show>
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

/** Every filter in one panel: for models their type, tag and base; for media the prompt switch. */
export function Filters(props: { mine: Mine }) {
  const me = useMe();
  const ratings = () =>
    Object.fromEntries(
      Object.entries(RATINGS).slice(0, me.data?.access.features?.uncensoredModels ? undefined : 2),
    );
  const active = () =>
    +!!(view.bases.length || (view.mine && !scoped() && props.mine.bases().length)) +
    +!!view.ratings.length +
    +!!view.creator +
    (isMedia()
      ? +view.prompted + +!!(view.model || view.version) + +!!view.mediaTag
      : +!!view.types.length + +!!view.tag);
  return (
    <FilterPopup active={active()} onReset={clearFilters}>
      <Show when={!desktop()}>
        <ActiveChips mine={props.mine} />
      </Show>
      <Show when={isMedia()}>
        <SwitchRow
          label="Has Prompt"
          hint="Only those with generation details"
          checked={view.prompted}
          onChange={(prompted) => setView({ prompted })}
        />
      </Show>
      <Show when={!scoped()}>
        <FilterSection title="Base Model">
          <Bases mine={props.mine} />
        </FilterSection>
      </Show>
      <FilterSection title="Rating">
        <Several
          label="Rating"
          options={ratings()}
          value={view.ratings}
          onChange={(ratings) => setView({ ratings })}
        />
      </FilterSection>
      <Show when={!isMedia()}>
        <FilterSection title="Type">
          <Several
            label="Type"
            options={TYPES}
            value={view.types}
            onChange={(types) => setView({ types })}
          />
        </FilterSection>
      </Show>
      <Typed label="Creator" value={view.creator} onChange={(creator) => setView({ creator })} />
      <Show when={!isMedia()}>
        <Typed label="Tag" value={view.tag} onChange={(tag) => setView({ tag })} />
      </Show>
    </FilterPopup>
  );
}

/** How the listing shows, kept per account: its layout and, but for a feed, its zoom, then what each card shows. */
export function ViewOptions(props: { save?: Saving }) {
  const toggle = (label: string, description: string, key: "badges" | "facts" | "hideOwned") => ({
    label,
    description,
    checked: view[key],
    toggle: true,
    onSelect: () => setView({ [key]: !view[key] }),
  });
  return (
    <Menu
      label="View"
      header={
        view.display === "feed" ? undefined : (
          <Zoom
            columns={columnsOn(view.columns)}
            onChange={(n) => setView({ columns: withColumns(view.columns, n) })}
          />
        )
      }
      items={() => [
        ...LAYOUTS.map((l) => ({
          label: l.label,
          checked: view.display === l.value,
          onSelect: () => setView({ display: l.value }),
        })),
        ...group([
          toggle("Badges", "Type, prompt and what you have", "badges"),
          toggle("Details", "Base model, downloads and likes", "facts"),
          toggle("Hide What I Have", "Models in Library and imported media", "hideOwned"),
        ]),
        // Desktop's bar has room for it.
        ...(!desktop() && props.save
          ? group([
              {
                label: "Save Search",
                checked: props.save.saved(),
                toggle: true,
                onSelect: props.save.toggle,
              },
            ])
          : []),
      ]}
      trigger={(p) => (
        <Button
          {...p}
          variant={view.hideOwned ? "secondary" : "ghost"}
          label="View"
          class="relative"
        >
          <Icon of={LayoutGrid} />
          <Show when={view.hideOwned}>
            <CountBadge count={1} />
          </Show>
        </Button>
      )}
    />
  );
}

/** What the listing is sorted by and, unless it is one creator's or model's, how far back it goes. */
const sorting = (): Choices[] => [
  {
    label: "Sort",
    value: isMedia() ? view.mediaSort : view.modelSort,
    options: same(isMedia() ? MEDIA_SORTS : MODEL_SORTS),
    onChange: (sort) => setView(isMedia() ? { mediaSort: sort } : { modelSort: sort }),
    standard: isMedia() ? "Most Reactions" : "Highest Rated",
  },
  ...(scoped()
    ? []
    : [
        {
          label: "Period",
          value: period(),
          options: entries(PERIODS),
          onChange: (p: string) => setView(isMedia() ? { mediaPeriod: p } : { modelPeriod: p }),
          standard: isMedia() ? "Month" : "AllTime",
        },
      ]),
];

/** A listing's line beside its tabs: sort, period, quick filters and what else narrows it; phones show only whose it is. */
export function ListingStrip(props: { mine: Mine }) {
  return (
    <Show when={desktop()} fallback={<Scope />}>
      <For each={sorting()} keyed={(c) => c.label}>
        {(c) => <Choice {...c()} />}
      </For>
      <Show when={props.mine.bases().length && !scoped()}>
        <ToggleChip
          pressed={view.mine && !view.bases.length}
          onChange={(mine) => setView({ mine, bases: [] })}
        >
          My Models
        </ToggleChip>
      </Show>
      <Show
        when={isMedia()}
        fallback={
          <For each={["model", "lora"]}>
            {(t) => (
              <ToggleChip
                pressed={view.types.includes(t)}
                onChange={(on) =>
                  setView({ types: on ? [...view.types, t] : view.types.filter((x) => x !== t) })
                }
              >
                {TYPES[t]}
              </ToggleChip>
            )}
          </For>
        }
      >
        <ToggleChip pressed={view.prompted} onChange={(prompted) => setView({ prompted })}>
          Has Prompt
        </ToggleChip>
      </Show>
      <ActiveChips mine={props.mine} inline />
    </Show>
  );
}

/** A phone's listing sort; desktop's is in the strip. */
export const ListingSort = () => (
  <Show when={!desktop()}>
    <SortButton
      items={sorting().flatMap((c) => rows(c).map((r, i) => (i ? r : { ...r, section: c.label })))}
    />
  </Show>
);

/** Save Search, where desktop has room for it; a phone's is in View. */
export const SaveSearch = (props: { save: Saving }) => (
  <Show when={desktop()}>
    <Button
      variant="ghost"
      label="Save Search"
      aria-pressed={props.save.saved() ? "true" : "false"}
      onClick={() => props.save.toggle()}
    >
      <Icon of={Bookmark} class={{ "fill-current": props.save.saved() }} />
    </Button>
  </Show>
);

/** Whose or what a phone's listing is of, such as one creator's, and the way back to all of it. */
function Scope() {
  const of = () =>
    [
      view.creator && `By ${view.creator}`,
      ...(isMedia() ? [view.model?.name, view.version?.name, view.mediaTag?.name] : [view.tag]),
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
        onClick={() =>
          setView({
            creator: "",
            tag: "",
            mediaTag: undefined,
            model: undefined,
            version: undefined,
          })
        }
      >
        <span class="min-w-0 truncate">{of()}</span>
        <Icon of={X} class="shrink-0" />
      </Button>
    </Show>
  );
}

/** What narrows the listing, each removed at a tap; desktop's quick filters already show theirs. */
function ActiveChips(props: { mine: Mine; inline?: boolean }) {
  const quick = (type: string) => desktop() && (type === "model" || type === "lora");
  const chips = (): { label: string; off: () => void }[] => [
    ...(view.mine && !view.bases.length && !scoped() && !desktop() && props.mine.bases().length
      ? [{ label: "My Models", off: () => setView({ mine: false }) }]
      : []),
    ...(scoped() ? [] : view.bases).map((b) => ({
      label: b,
      off: () => setView({ bases: view.bases.filter((x) => x !== b) }),
    })),
    ...(isMedia()
      ? [
          ...(view.prompted && !desktop()
            ? [{ label: "Has Prompt", off: () => setView({ prompted: false }) }]
            : []),
          ...(view.version
            ? [{ label: view.version.name, off: () => setView({ version: undefined }) }]
            : []),
          ...(view.model
            ? [{ label: view.model.name, off: () => setView({ model: undefined }) }]
            : []),
          ...(view.mediaTag
            ? [{ label: view.mediaTag.name, off: () => setView({ mediaTag: undefined }) }]
            : []),
        ]
      : [
          ...view.types
            .filter((t) => !quick(t))
            .map((t) => ({
              label: TYPES[t] ?? t,
              off: () => setView({ types: view.types.filter((x) => x !== t) }),
            })),
          ...(view.tag ? [{ label: view.tag, off: () => setView({ tag: "" }) }] : []),
        ]),
    ...view.ratings.map((r) => ({
      label: RATINGS[r]!,
      off: () => setView({ ratings: view.ratings.filter((x) => x !== r) }),
    })),
    ...(view.creator ? [{ label: `By ${view.creator}`, off: () => setView({ creator: "" }) }] : []),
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
