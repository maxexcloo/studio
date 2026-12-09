import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { createMemo, For, Loading, Show } from "solid-js";
import type { StoreFacetValue } from "studio-web/types";

import { useFacets } from "../../queries/media";
import { CLOUD_NAMES, modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Loading as Busy } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Popup } from "../../ui/popup";
import { Segmented } from "../../ui/segmented";
import { Sheet } from "../../ui/sheet";
import { dataTrue } from "../../ui/state";
import { SwitchRow } from "../../ui/switch";
import {
  choices,
  choose,
  clearFilters,
  filterOf,
  LENGTHS,
  RANGES,
  setTransient,
  transient,
  type Choices,
  type Facet,
  type Kind,
} from "./state";

const TITLES: Record<Facet, string> = {
  model: "Model",
  lora: "LoRA",
  aspect: "Aspect Ratio",
  size: "Size",
  origin: "Origin",
  tag: "Tag",
};
const ORIGINS: Record<string, string> = {
  composer: "Composer",
  dream: "Dream",
  chat: "Chat",
  mcp: "MCP",
  upload: "Uploads",
};
const KEYS: Record<Facet, "models" | "loras" | "aspects" | "sizes" | "origins" | "tags"> = {
  model: "models",
  lora: "loras",
  aspect: "aspects",
  size: "sizes",
  origin: "origins",
  tag: "tags",
};
const ready = <T,>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;

/** Toggle chips with counts. */
function Values(props: {
  label: string;
  values: StoreFacetValue[];
  selected: string[];
  name: (v: string) => string;
  onChange: (v: string[]) => void;
}) {
  const toggle = (v: string) =>
    props.onChange(
      props.selected.includes(v) ? props.selected.filter((x) => x !== v) : [...props.selected, v],
    );
  return (
    <div role="group" aria-label={props.label} class="flex flex-wrap gap-2">
      <For each={props.values}>
        {(v) => (
          <button
            type="button"
            aria-pressed={props.selected.includes(v.value) ? "true" : "false"}
            data-selected={dataTrue(props.selected.includes(v.value))}
            onClick={() => toggle(v.value)}
            class="toggle-button toggle-button--default gap-1.5 rounded-full!"
          >
            {props.name(v.value)}
            <span class="text-xs text-muted tabular-nums">{v.count}</span>
          </button>
        )}
      </For>
    </div>
  );
}

/** A facet's values, grouped by model family for Models. */
function FacetValues(props: { kind: Kind; facet: Facet; values: StoreFacetValue[] }) {
  const models = useModels();
  const c = () => choices(props.kind);
  const name = (v: string) =>
    props.facet === "model"
      ? modelName(ready(models), v)
      : props.facet === "origin"
        ? (ORIGINS[v] ?? v)
        : v;
  const groups = createMemo(() => {
    if (props.facet !== "model") return [{ family: "", values: props.values }];
    const by = new Map<string, StoreFacetValue[]>();
    for (const v of props.values) {
      const family = CLOUD_NAMES[v.value]
        ? "Cloud"
        : (ready(models)?.find((m) => m.id === v.value)?.familyName ?? "Other");
      by.set(family, [...(by.get(family) ?? []), v]);
    }
    return [...by].map(([family, values]) => ({ family, values }));
  });
  return (
    <div class="space-y-2">
      <For each={groups()}>
        {(g) => (
          <>
            <Show when={g.family && groups().length > 1}>
              <p class="text-xs text-muted">{g.family}</p>
            </Show>
            <Values
              label={TITLES[props.facet]}
              values={g.values}
              selected={c()[props.facet]}
              name={name}
              onChange={(v) => choose(props.kind, { [props.facet]: v })}
            />
          </>
        )}
      </For>
    </div>
  );
}

/** The facets that would narrow the list: more than one value, or one already chosen. */
function Facets(props: { kind: Kind }) {
  const facets = useFacets(() => filterOf(props.kind, choices(props.kind), transient(props.kind)));
  const c = () => choices(props.kind);
  const shown = () =>
    (Object.keys(TITLES) as Facet[]).filter(
      (f) => (facets.data?.[KEYS[f]]?.length ?? 0) > 1 || c()[f].length,
    );
  return (
    <For each={shown()}>
      {(f) => (
        <section class="space-y-2">
          <h3 class="text-sm font-medium">
            {TITLES[f]}
            {f === "tag" ? "s" : ""}
          </h3>
          <FacetValues kind={props.kind} facet={f} values={facets.data?.[KEYS[f]] ?? []} />
        </section>
      )}
    </For>
  );
}

export function FilterSheet(props: {
  kind: Kind;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  count?: number;
}) {
  const c = () => choices(props.kind);
  const set = (patch: Partial<Choices>) => choose(props.kind, patch);
  return (
    <Sheet
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Filters"
      placement="right"
      footer={
        <div class="flex w-full justify-between gap-2">
          <Button variant="ghost" onClick={() => clearFilters(props.kind)}>
            Reset
          </Button>
          <Button onClick={() => props.onOpenChange(false)}>
            {props.count === undefined ? "Done" : `Show ${props.count}`}
          </Button>
        </div>
      }
    >
      <div class="space-y-6 pt-1 pb-2">
        <section>
          <SwitchRow
            label="Starred Only"
            checked={c().starred}
            onChange={(starred) => set({ starred })}
          />
          <SwitchRow
            label="Show Hidden"
            hint="Hidden items show dimmed"
            checked={c().hidden}
            onChange={(hidden) => set({ hidden })}
          />
          <SwitchRow
            label="Originals Only"
            hint="Leave out edits, upscales and versions"
            checked={c().originals}
            onChange={(originals) => set({ originals })}
          />
        </section>
        <section class="space-y-2">
          <h3 class="text-sm font-medium">Date</h3>
          <Segmented
            label="Date"
            class="w-full"
            value={c().date || "any"}
            onChange={(d) => set({ date: d === "any" ? "" : d })}
            options={[
              { value: "any", label: "Any" },
              ...Object.entries(RANGES).map(([value, r]) => ({
                value: value as keyof typeof RANGES,
                label: r.label.replace("Past ", ""),
              })),
            ]}
          />
        </section>
        <Show when={props.kind === "video"}>
          <section class="space-y-2">
            <h3 class="text-sm font-medium">Length</h3>
            <Segmented
              label="Length"
              class="w-full"
              value={c().length}
              onChange={(length) => set({ length })}
              options={[
                { value: "any", label: "Any" },
                ...Object.entries(LENGTHS).map(([value, l]) => ({
                  value: value as keyof typeof LENGTHS,
                  label: l.label,
                })),
              ]}
            />
          </section>
        </Show>
        <Loading fallback={<Busy label="Counting" />}>
          <Facets kind={props.kind} />
        </Loading>
      </div>
    </Sheet>
  );
}

/** One active filter, editable in place: its label opens just that choice; ✕ removes it. */
function Chip(props: {
  label: string;
  onRemove: () => void;
  edit?: (close: () => void) => JSX.Element;
  title?: string;
}) {
  const chip = "flex h-9 items-center rounded-full bg-default text-sm md:h-8";
  const remove = (
    <button
      type="button"
      aria-label={`Remove ${props.label}`}
      onClick={() => props.onRemove()}
      class="grid h-full w-9 place-items-center rounded-full text-muted hover:text-foreground md:w-8"
    >
      <Icon of={X} class="size-3.5" />
    </button>
  );
  return (
    <span class={chip}>
      <Show when={props.edit} fallback={<span class="pl-3">{props.label}</span>}>
        {(edit) => (
          <Popup
            title={props.title ?? props.label}
            floating
            placement="bottom-start"
            trigger={(p) => (
              <button type="button" {...p} class="h-full rounded-full pl-3 hover:underline">
                {props.label}
              </button>
            )}
          >
            {(close) => edit()(close)}
          </Popup>
        )}
      </Show>
      {remove}
    </span>
  );
}

/** Active filters as chips under the toolbar, with Clear All. */
export function FilterChips(props: { kind: Kind }) {
  const models = useModels();
  const c = () => choices(props.kind);
  const t = () => transient(props.kind);
  const name = (f: Facet, v: string) =>
    f === "model" ? modelName(ready(models), v) : f === "origin" ? (ORIGINS[v] ?? v) : v;
  const facetChips = () =>
    (Object.keys(TITLES) as Facet[]).flatMap((f) => c()[f].map((v) => ({ f, v })));
  const any = () =>
    facetChips().length ||
    c().date ||
    c().starred ||
    c().hidden ||
    c().originals ||
    c().length !== "any" ||
    t().similar ||
    t().set;
  return (
    <Show when={any()}>
      <div class="flex gap-2 overflow-x-auto px-2 pb-3 [scrollbar-width:none] md:flex-wrap md:px-0">
        <Show when={t().similar}>
          {(s) => (
            <Chip
              label={`Similar to ${s().title}`}
              onRemove={() => setTransient(props.kind, { ...t(), similar: undefined })}
            />
          )}
        </Show>
        <Show when={t().set}>
          {(s) => (
            <Chip
              label={`Run: ${s().title}`}
              onRemove={() => setTransient(props.kind, { ...t(), set: undefined })}
            />
          )}
        </Show>
        <For each={facetChips()}>
          {(x) => (
            <Chip
              label={name(x.f, x.v)}
              title={TITLES[x.f]}
              onRemove={() => choose(props.kind, { [x.f]: c()[x.f].filter((v) => v !== x.v) })}
              edit={() => (
                <Loading fallback={<Busy label="Counting" />}>
                  <FacetEdit kind={props.kind} facet={x.f} />
                </Loading>
              )}
            />
          )}
        </For>
        <Show when={c().date}>
          <Chip
            label={RANGES[c().date as keyof typeof RANGES].label}
            title="Date"
            onRemove={() => choose(props.kind, { date: "" })}
            edit={(close) => (
              <Segmented
                label="Date"
                value={c().date as keyof typeof RANGES}
                onChange={(date) => {
                  choose(props.kind, { date });
                  close();
                }}
                options={Object.entries(RANGES).map(([value, r]) => ({
                  value: value as keyof typeof RANGES,
                  label: r.label.replace("Past ", ""),
                }))}
              />
            )}
          />
        </Show>
        <Show when={c().length !== "any"}>
          <Chip
            label={LENGTHS[c().length as keyof typeof LENGTHS].label}
            title="Length"
            onRemove={() => choose(props.kind, { length: "any" })}
            edit={(close) => (
              <Segmented
                label="Length"
                value={c().length as keyof typeof LENGTHS}
                onChange={(length) => {
                  choose(props.kind, { length });
                  close();
                }}
                options={Object.entries(LENGTHS).map(([value, l]) => ({
                  value: value as keyof typeof LENGTHS,
                  label: l.label,
                }))}
              />
            )}
          />
        </Show>
        <Show when={c().starred}>
          <Chip label="Starred" onRemove={() => choose(props.kind, { starred: false })} />
        </Show>
        <Show when={c().hidden}>
          <Chip label="Showing Hidden" onRemove={() => choose(props.kind, { hidden: false })} />
        </Show>
        <Show when={c().originals}>
          <Chip label="Originals Only" onRemove={() => choose(props.kind, { originals: false })} />
        </Show>
        <Button
          size="sm"
          variant="ghost"
          class="shrink-0"
          onClick={() => {
            clearFilters(props.kind);
            setTransient(props.kind, {});
          }}
        >
          Clear All
        </Button>
      </div>
    </Show>
  );
}

function FacetEdit(props: { kind: Kind; facet: Facet }) {
  const facets = useFacets(() => filterOf(props.kind, choices(props.kind), transient(props.kind)));
  return (
    <FacetValues
      kind={props.kind}
      facet={props.facet}
      values={facets.data?.[KEYS[props.facet]] ?? []}
    />
  );
}
