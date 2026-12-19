import type { JSX } from "@solidjs/web";
import { BookmarkPlus, LayoutGrid, RefreshCw } from "lucide";
import { createSignal, For, Show, untrack } from "solid-js";

import { desktop } from "../../lib/viewport";
import { useMe } from "../../queries/settings";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { Chips, ToggleChip } from "../../ui/chips";
import { FacetChoices, FilterPopup, FilterSection } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Popup } from "../../ui/popup";
import { Segmented } from "../../ui/segmented";
import { SwitchRow } from "../../ui/switch";
import { TextField } from "../../ui/text-field";
import type { Mine } from "./civitai-mine";
import {
  clearFilters,
  isMedia,
  MEDIA_SORTS,
  MODEL_SORTS,
  period,
  PERIODS,
  RATINGS,
  scoped,
  setView,
  SIZES,
  TYPES,
  view,
} from "./civitai-options";

/** A choice named by what it is set to, opening its options. */
export function Choice(props: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <Menu
      label={props.label}
      placement="bottom-start"
      items={props.options.map((o) => ({
        label: o.label,
        checked: o.value === props.value,
        onSelect: () => props.onChange(o.value),
      }))}
      trigger={(p) => (
        <Button
          {...p}
          variant="ghost"
          menu
          aria-label={props.label}
          class="min-w-0 shrink px-2! text-sm font-medium"
        >
          <span class="truncate">{props.options.find((o) => o.value === props.value)?.label}</span>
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
  const shown = () => {
    const first = [...new Set([...own(), ...view.bases])];
    return all() || !first.length
      ? [...first, ...props.mine.all().filter((b) => !first.includes(b))]
      : first;
  };
  return (
    <div class="space-y-2">
      <Show when={own().length}>
        <SwitchRow
          label="My Models"
          hint="Only what the models here can run"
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
      <Show when={own().length}>
        <Button variant="ghost" size="sm" onClick={() => setAll(!all())}>
          {all() ? "Show Less" : `Show More (${props.mine.all().length - own().length})`}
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
    <FilterPopup active={active()}>
      <Show when={isMedia()}>
        <SwitchRow
          label="Has Prompt"
          hint="Only those that say how they were made"
          checked={view.prompted}
          onChange={(prompted) => setView({ prompted })}
        />
      </Show>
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
      <Typed label="Creator" value={view.creator} onChange={(creator) => setView({ creator })} />
      <Show when={!isMedia()}>
        <Typed label="Tag" value={view.tag} onChange={(tag) => setView({ tag })} />
      </Show>
    </FilterPopup>
  );
}

/** How tiles show, kept per account, and Refresh. */
export function ViewOptions(props: { onRefresh: () => void; onSave?: () => void }) {
  return (
    <Popup
      title="View"
      class="w-80"
      placement="bottom-end"
      trigger={(p) => (
        <Button {...p} variant="ghost" label="View">
          <Icon of={LayoutGrid} />
        </Button>
      )}
    >
      {(close) => (
        <div class="space-y-2">
          <Segmented
            label="Tile Size"
            class="w-full"
            value={view.size}
            onChange={(size) => setView({ size })}
            options={[...SIZES]}
          />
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
          <Button
            variant="secondary"
            class="w-full"
            onClick={() => {
              close();
              props.onRefresh();
            }}
          >
            <Icon of={RefreshCw} />
            Refresh
          </Button>
        </div>
      )}
    </Popup>
  );
}

/** A listing's bar, in reach at any scroll: its sort and period, quick filters, then Filters and View. */
export function ListingBar(props: { mine: Mine; onRefresh: () => void; onSave: () => void }) {
  return (
    <>
      <Sticky>
        <Choice
          label="Sort"
          value={isMedia() ? view.mediaSort : view.modelSort}
          options={same(isMedia() ? MEDIA_SORTS : MODEL_SORTS)}
          onChange={(sort) => setView(isMedia() ? { mediaSort: sort } : { modelSort: sort })}
        />
        <Show when={!scoped()}>
          <Choice
            label="Period"
            value={period()}
            options={entries(PERIODS)}
            onChange={(p) => setView(isMedia() ? { mediaPeriod: p } : { modelPeriod: p })}
          />
        </Show>
        <Show when={desktop()}>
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
                      setView({
                        types: on ? [...view.types, t] : view.types.filter((x) => x !== t),
                      })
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
        </Show>
        <div class="ml-auto flex shrink-0 items-center">
          <Show when={desktop()}>
            <Button variant="ghost" label="Save Search" onClick={() => props.onSave()}>
              <Icon of={BookmarkPlus} />
            </Button>
          </Show>
          <Filters mine={props.mine} />
          <ViewOptions onRefresh={props.onRefresh} onSave={props.onSave} />
        </div>
      </Sticky>
      <ActiveChips mine={props.mine} />
    </>
  );
}

/** A row that stays at the top of the content as it scrolls. */
export const Sticky = (props: { children: JSX.Element }) => (
  <div class="sticky top-0 z-(--layer-raised) -mx-(--media-inset) flex min-h-12 shrink-0 items-center gap-1 bg-background px-[calc(var(--media-inset)+var(--media-text-inset))] py-1 md:gap-2">
    {props.children}
  </div>
);

/** What narrows the listing, each removed at a tap; desktop's quick filters already show theirs. */
function ActiveChips(props: { mine: Mine }) {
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
    <div class="px-(--media-text-inset) empty:hidden">
      <ActiveFilters active={chips().length} onClear={clearFilters}>
        <For each={chips()} keyed={(c) => c.label}>
          {(c) => <FilterChip label={c().label} onRemove={() => c().off()} />}
        </For>
      </ActiveFilters>
    </div>
  );
}
