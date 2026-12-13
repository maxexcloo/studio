import type { JSX } from "@solidjs/web";
import { For, Loading, Show } from "solid-js";

import { hasPlugin, useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { Segmented } from "../../ui/segmented";
import { SwitchRow } from "../../ui/switch";
import { FacetEdit, TITLES, useShownFacets } from "./facets";
import {
  choices,
  choose,
  COMPARISONS,
  LENGTHS,
  RANGES,
  RATINGS,
  VIEWED,
  type Choices,
  type Kind,
} from "./state";

/** One single-choice filter: Any, then each option. */
function Single<K extends string>(props: {
  title: string;
  value: "" | K;
  options: Record<K, string>;
  onChange: (value: "" | K) => void;
}) {
  return (
    <Segmented
      label={props.title}
      class="w-full"
      value={props.value || "any"}
      onChange={(v) => props.onChange(v === "any" ? "" : (v as K))}
      options={[
        { value: "any", label: "Any" },
        ...(Object.entries(props.options) as [K, string][]).map(([value, label]) => ({
          value,
          label,
        })),
      ]}
    />
  );
}

/** A titled filter, its choices in view. */
function Section(props: { title: string; children: JSX.Element }) {
  return (
    <section class="space-y-2">
      <h3 class="text-xs text-muted">{props.title}</h3>
      {props.children}
    </section>
  );
}

/** Every filter with its choices in view at once, applied as picked; nothing to open first. */
export function FilterBody(props: { kind: Kind }) {
  const c = () => choices(props.kind);
  const me = useMe();
  const facets = useShownFacets(() => props.kind);
  const set = (patch: Partial<Choices>) => choose(props.kind, patch);
  return (
    <div class="space-y-4">
      <Show when={c().view !== "review"}>
        <Section title="Rating">
          <Single
            title="Rating"
            value={c().rating}
            options={RATINGS}
            onChange={(rating) => set({ rating })}
          />
        </Section>
      </Show>
      <Section title="Viewed">
        <Single
          title="Viewed"
          value={c().viewed}
          options={VIEWED}
          onChange={(viewed) => set({ viewed })}
        />
      </Section>
      <Section title="Date">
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
      </Section>
      <Show when={props.kind === "video"}>
        <Section title="Length">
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
        </Section>
      </Show>
      <Show when={hasPlugin(me, "compare")}>
        <Section title="Comparisons">
          <Single
            title="Comparisons"
            value={c().comparison}
            options={COMPARISONS}
            onChange={(comparison) => set({ comparison })}
          />
        </Section>
      </Show>
      <SwitchRow
        label="Originals Only"
        hint="Leave out edits, upscales and versions"
        checked={c().originals}
        onChange={(originals) => set({ originals })}
      />
      <For each={facets()}>
        {(f) => (
          <Section title={TITLES[f]}>
            <Loading fallback={<LoadingState label="Counting" />}>
              <FacetEdit kind={props.kind} facet={f} />
            </Loading>
          </Section>
        )}
      </For>
    </div>
  );
}
