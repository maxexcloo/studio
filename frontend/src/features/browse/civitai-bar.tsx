import { BookmarkPlus, LayoutGrid, X } from "lucide";
import { createSignal, For, Show, untrack } from "solid-js";

import { columnsOn, withColumns } from "../../lib/columns";
import { desktop } from "../../lib/viewport";
import { useMe } from "../../queries/settings";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { Chips, ToggleChip } from "../../ui/chips";
import { CountBadge } from "../../ui/count-badge";
import { FacetChoices, FilterPopup, FilterSection } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { defaultRow, group } from "../../ui/menu-items";
import { Popup } from "../../ui/popup";
import { Segmented } from "../../ui/segmented";
import { SwitchRow } from "../../ui/switch";
import { TextField } from "../../ui/text-field";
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
import { SortButton } from "./frame";

type Choices = {
  label: string;
  value: string;
  /** `divider` starts a group, as in a sort menu. */
  options: { value: string; label: string; divider?: boolean }[];
  onChange: (value: string) => void;
  /** The value Use Default, heading the rows, puts back. */
  standard?: string;
};
/** A choice's options as a menu's rows, under Use Default given a `standard`. */
export const rows = (of: Choices, standard = of.standard): MenuItem[] => {
  const options = of.options.map((o) => ({
    label: o.label,
    divider: o.divider,
    checked: o.value === of.value,
    onSelect: () => of.onChange(o.value),
  }));
  return standard === undefined
    ? options
    : [defaultRow(of.value !== standard, () => of.onChange(standard)), ...group(options)];
};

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
const same = (groups: string[][]) =>
  groups.flatMap((g, gi) => g.map((s, i) => ({ value: s, label: s, divider: gi > 0 && i === 0 })));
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
  <Chips
    label={props.label}
    options={Object.values(props.options)}
    value={props.value.map((v) => props.options[v] ?? v)}
    onChange={(names) =>
      props.onChange(Object.keys(props.options).filter((k) => names.includes(props.options[k]!)))
    }
  />
);

/** The base models to narrow to: this Studio's own at one tap, then each by name. */
function Bases(props: { mine: Mine }) {
  const [all, setAll] = createSignal(false);
  const own = () => props.mine.bases();
  const first = () => [...new Set([...own(), ...view.bases])];
  const rest = () => props.mine.all().filter((b) => !first().includes(b));
  const shown = () => (all() || !first().length ? [...first(), ...rest()] : first());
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
      <Chips
        label="Base Model"
        options={shown()}
        value={view.bases}
        onChange={(bases) => setView({ bases: [...bases] })}
      />
      <Show when={own().length && rest().length}>
        <Button variant="ghost" size="sm" onClick={() => setAll(!all())}>
          {all() ? "Show Less" : `Show More (${rest().length})`}
        </Button>
      </Show>
    </div>
  );
}

/** Every filter in one panel: for models their type, tag and base; for media the prompt switch. */
function Filters(props: { mine: Mine }) {
  const me = useMe();
  const ratings = () =>
    entries(RATINGS).slice(0, me.data?.access.features?.uncensoredModels ? undefined : 2);
  const active = () =>
    +!!(view.bases.length || (view.mine && !scoped() && props.mine.bases().length)) +
    +!!view.rating +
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
        <FacetChoices
          title="Rating"
          value={view.rating}
          options={ratings()}
          onChange={(rating) => setView({ rating })}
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

/** How the listing shows, kept per account. */
export function ViewOptions(props: { onSave?: () => void }) {
  return (
    <Popup
      title="View"
      class="w-80"
      placement="bottom-end"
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
    >
      {(close) => (
        <div class="space-y-2">
          <Segmented
            label="Layout"
            class="w-full"
            value={view.display}
            onChange={(display) => setView({ display })}
            options={[...LAYOUTS]}
          />
          <Show when={view.display !== "feed"}>
            <Zoom
              columns={columnsOn(view.columns)}
              onChange={(n) => setView({ columns: withColumns(view.columns, n) })}
            />
          </Show>
          <SwitchRow
            label="Badges"
            hint="Type, prompt and what you have"
            checked={view.badges}
            onChange={(badges) => setView({ badges })}
          />
          <SwitchRow
            label="Details"
            hint="Base model, downloads and likes"
            checked={view.facts}
            onChange={(facts) => setView({ facts })}
          />
          <SwitchRow
            label="Hide What I Have"
            hint="Models in Library and imported media"
            checked={view.hideOwned}
            onChange={(hideOwned) => setView({ hideOwned })}
          />
          {/* Desktop's bar has room for it. */}
          <Show when={!desktop() && props.onSave}>
            <Button
              variant="secondary"
              class="w-full"
              onClick={() => {
                close();
                props.onSave!();
              }}
            >
              <Icon of={BookmarkPlus} />
              Save Search
            </Button>
          </Show>
        </div>
      )}
    </Popup>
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

/** A listing's controls: Save Search on desktop, a phone's Sort, Filters and View. */
export function ListingTools(props: { mine: Mine; onSave: () => void }) {
  return (
    <>
      <Show when={desktop()}>
        <Button variant="ghost" label="Save Search" onClick={() => props.onSave()}>
          <Icon of={BookmarkPlus} />
        </Button>
      </Show>
      <Show when={!desktop()}>
        <SortButton
          items={[
            defaultRow(
              sorting().some((c) => c.value !== c.standard),
              () => sorting().forEach((c) => c.onChange(c.standard!)),
            ),
            ...group(
              sorting().flatMap((c) =>
                rows(c, undefined).map((r, i) => (i ? r : { ...r, section: c.label })),
              ),
            ),
          ]}
        />
      </Show>
      <Filters mine={props.mine} />
      <ViewOptions onSave={props.onSave} />
    </>
  );
}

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
    ...(view.rating ? [{ label: RATINGS[view.rating]!, off: () => setView({ rating: "" }) }] : []),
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
