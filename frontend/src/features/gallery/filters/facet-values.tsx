import { keepPreviousData } from "@tanstack/solid-query";
import { ChevronDown } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { StoreFacetValue } from "../../../api/types.gen";
import { choices, choose, type Facet, type Scope } from "../../../app/gallery/gallery-state";
import { type MediaFilter, queries } from "../../../data/cache/queries";
import { createSearch } from "../../../lib/lists/search";
import { collate, sortedBy } from "../../../lib/lists/sort";
import { ready } from "../../../queries/client/client";
import { useObserved } from "../../../queries/client/observed";
import { useLibraryItems } from "../../../queries/library/library";
import { useCloudModels, useFamilyNameAmong, useModels } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { ToggleChip } from "../../../ui/buttons/chips";
import { SearchField } from "../../../ui/fields/text-field";
import { Empty } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { familyOrder, headingOf } from "../../../ui/menus/menu-items";
import { ShowMore } from "../../../ui/rows/group";
import { TITLES, useFacetName } from "./facets";
import { listFilter } from "./filters";
import { joined, type Joined } from "./joined";

// A facet with more values than this is long: searchable, most used first, its first screenful shown
// (the chosen, then the most used) until Show All or a search mounts the rest.
const LONG = 12;
const TOP = 8;

/** Toggle chips with counts, each choosing every value that reads as it does. */
function Values(props: {
  label: string;
  values: Joined[];
  /** One item can hold several of the values, so theirs don't add up to a count. */
  overlap?: boolean;
  selected: string[];
  name: (v: string) => string;
  onChange: (v: string[]) => void;
}) {
  const on = (v: Joined) => v.ids.some((id) => props.selected.includes(id));
  const toggle = (v: Joined) =>
    props.onChange(
      on(v)
        ? props.selected.filter((x) => props.name(x) !== props.name(v.value))
        : [...props.selected, ...v.ids],
    );
  return (
    <div role="group" aria-label={props.label} class="flex flex-wrap gap-2">
      <For each={props.values} keyed={(v) => v.value}>
        {(v) => (
          <ToggleChip
            pressed={on(v())}
            count={props.overlap && v().ids.length > 1 ? undefined : v().count}
            onChange={() => toggle(v())}
          >
            {props.name(v().value)}
          </ToggleChip>
        )}
      </For>
    </div>
  );
}

const az = (l: Map<string, string>, a: StoreFacetValue, b: StoreFacetValue) =>
  collate(l.get(a.value)!, l.get(b.value)!);

/**
 * A facet's values, A–Z (Size small to large), Models grouped by class and family and LoRAs by family. Long
 * ones have a search field and show the most used and the chosen until Show All. One with `more` values
 * than it was given searches them in Studio. Models Studio no longer offers fold under Earlier Models
 * at the end, open while one is chosen or a search finds one.
 */
export function FacetValues(props: {
  kind: Scope;
  facet: Facet;
  values: StoreFacetValue[];
  more?: boolean;
}) {
  const models = useModels(),
    cloud = useCloudModels(),
    facetName = useFacetName();
  const c = () => choices(props.kind);
  const [all, setAll] = createSignal(false);
  const [typed, settled, type] = createSearch();
  const q = () => (props.more ? settled() : typed().trim());
  const found = useTags(
    () => listFilter(props.kind),
    () => (props.more ? settled() : ""),
  );
  const name = (v: StoreFacetValue) => facetName(props.facet, v);
  const values = createMemo(() => joined(props.values, name));
  const labels = createMemo(() => new Map(values().map((v) => [v.value, name(v)])));
  const long = () => values().length > LONG;
  // Known once both lists have loaded; until then every model stays in the list.
  const offered = createMemo(() => {
    const local = ready(models),
      remote = ready(cloud);
    return props.facet === "model" && local && remote
      ? new Set([...local, ...remote].map((m) => m.id))
      : undefined;
  });
  const gone = (v: Joined) => !!offered() && !v.ids.some((id) => offered()!.has(id));
  const now = createMemo(() => values().filter((v) => !gone(v)));
  const [open, setOpen] = createSignal<boolean>();
  // A LoRA's family is its base model's.
  const loras = useLibraryItems(() => "loras");
  const loraFamily = (v: string) =>
    (ready(loras)?.find((e) => e.id === v)?.data as { family?: string } | undefined)?.family;
  const loraFamilies = createMemo(() =>
    props.facet === "lora"
      ? [...new Set(props.values.map((v) => loraFamily(v.value)))].filter((f): f is string => !!f)
      : [],
  );
  const familyName = useFamilyNameAmong(loraFamilies);
  const familyOf = (v: string) => {
    if (props.facet === "model") {
      if (ready(cloud)?.some((m) => m.id === v)) return "Cloud";
      const m = ready(models)?.find((m) => m.id === v);
      return m && headingOf({ family: m.familyName ?? "Other", caps: m.capabilities });
    }
    const family = loraFamily(v);
    return family && familyName(family);
  };
  /** Whether a search finds a value: by its name or, for a model, its heading. */
  const finds = (v: Joined, needle: string) =>
    [labels().get(v.value), props.facet === "model" && v.ids.map(familyOf).find(Boolean)].some(
      (text) => text && text.toLowerCase().includes(needle),
    );
  /** Values in the order they read; sizes already come small to large, families put Other and Cloud last. */
  const ordered = (values: Joined[]) => {
    if (props.facet === "size") return values;
    if (props.facet === "family") {
      const l = labels();
      return [...values].sort((a, b) =>
        familyOrder(l.get(a.value) ?? a.value, l.get(b.value) ?? b.value),
      );
    }
    return sortedBy(values, name);
  };
  const shown = createMemo(() => {
    const needle = q().toLowerCase(),
      l = labels();
    const used = (a: Joined, b: Joined) => b.count - a.count || az(l, a, b);
    if (needle && props.more) return ordered(joined(ready(found) ?? [], name));
    if (needle) return ordered(now().filter((v) => finds(v, needle)));
    if (all() || now().length <= TOP) return ordered(now());
    // The chosen, then the most used, picked in one pass rather than sorting every value.
    const chosen = c()[props.facet];
    const picked = (v: Joined) => v.ids.some((id) => chosen.includes(id));
    const top: Joined[] = [];
    for (const v of now()) {
      if (picked(v)) continue;
      if (top.length === TOP && used(v, top[TOP - 1]!) >= 0) continue;
      const at = top.findIndex((t) => used(v, t) < 0);
      top.splice(at < 0 ? top.length : at, 0, v);
      top.length = Math.min(top.length, TOP);
    }
    return ordered(now().filter((v) => picked(v) || top.includes(v)));
  });
  const earlier = createMemo(() => {
    const needle = q().toLowerCase();
    return ordered(values().filter((v) => gone(v) && finds(v, needle)));
  });
  const unfolded = () =>
    open() ?? earlier().some((v) => v.ids.some((id) => c()[props.facet].includes(id)));
  const groups = createMemo(() => {
    const values = long() ? shown() : ordered(now());
    if (props.facet !== "model" && props.facet !== "lora") return [{ family: "", values }];
    const by = new Map<string, Joined[]>();
    for (const v of values) {
      const family = v.ids.map(familyOf).find(Boolean) || "Other";
      by.set(family, [...(by.get(family) ?? []), v]);
    }
    return [...by]
      .sort(([a], [b]) => familyOrder(a, b))
      .map(([family, values]) => ({ family, values }));
  });
  const label = (v: string) =>
    name(props.values.find((x) => x.value === v) ?? { value: v, count: 0 });
  return (
    <div class="space-y-2">
      <Show when={long()}>
        <SearchField
          label={props.facet === "family" ? "Search Families" : `Search ${TITLES[props.facet]}s`}
          value={typed()}
          onChange={type}
        />
      </Show>
      <Show when={q() && !shown().length && !earlier().length && !(props.more && found.isPending)}>
        <Empty compact>No Matches</Empty>
      </Show>
      <For each={groups()} keyed={(g) => g.family}>
        {(g) => (
          <>
            <Show when={g().family && groups().length > 1}>
              <p class="text-xs text-muted">{g().family}</p>
            </Show>
            <Values
              label={TITLES[props.facet]}
              overlap={props.facet === "lora"}
              values={g().values}
              selected={c()[props.facet]}
              name={(v) => {
                // Under its family's heading a name needn't repeat it.
                const name = label(v),
                  suffix = ` (${g().family.replace(/ \((?:Images|Videos)\)$/, "")})`;
                return g().family && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
              }}
              onChange={(v) => choose(props.kind, { [props.facet]: v })}
            />
          </>
        )}
      </For>
      <Show when={long() && !all() && !q() && now().length > TOP}>
        <ShowMore
          expanded={false}
          onToggle={() => setAll(true)}
          all={!props.more}
          count={props.more ? undefined : now().length}
        />
      </Show>
      <Show when={earlier().length}>
        <Show when={!q()} fallback={<p class="text-xs text-muted">Earlier Models</p>}>
          <Button
            variant="ghost"
            size="sm"
            class="-ml-3"
            tone="muted"
            aria-expanded={unfolded() ? "true" : "false"}
            onClick={() => setOpen(!unfolded())}
          >
            <Icon
              of={ChevronDown}
              class={[
                "transition-transform duration-(--duration-fast) ease-(--ease-out)",
                !unfolded() && "-rotate-90",
              ]}
            />
            Earlier Models ({earlier().length})
          </Button>
        </Show>
        <Show when={q() || unfolded()}>
          <Values
            label="Earlier Models"
            values={earlier()}
            selected={c()[props.facet]}
            name={label}
            onChange={(v) => {
              // Letting go of the last one chosen leaves the fold as it is.
              setOpen(true);
              choose(props.kind, { [props.facet]: v });
            }}
          />
        </Show>
      </Show>
    </div>
  );
}

/**
 * A gallery's tags by name, for one with more than the filters list. Read as plain signals, so
 * clearing the search isn't held behind a read that never runs.
 */
const useTags = (filter: () => MediaFilter, search: () => string) =>
  useObserved(() => ({
    ...queries.tags(filter(), search()),
    enabled: !!search(),
    placeholderData: keepPreviousData,
  }));
