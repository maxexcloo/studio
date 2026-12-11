import { createSignal, Match, Show, Switch } from "solid-js";
import { Loading } from "solid-js";

import { hasPlugin, useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { Segmented } from "../../ui/segmented";
import { SwitchRow } from "../../ui/switch";
import { SideTabs } from "../../ui/tabs";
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
  type Facet,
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

/** Every filter category beside its options, so all are in view at once. */
export function FilterBody(props: { kind: Kind }) {
  const c = () => choices(props.kind);
  const me = useMe();
  const facets = useShownFacets(() => props.kind);
  const set = (patch: Partial<Choices>) => choose(props.kind, patch);
  const [tab, setTab] = createSignal("originals");
  const categories = () => [
    { value: "originals", label: "Originals", count: +c().originals },
    ...(c().view !== "review" ? [{ value: "rating", label: "Rating", count: +!!c().rating }] : []),
    { value: "viewed", label: "Viewed", count: +!!c().viewed },
    { value: "generating", label: "Generating", count: +c().generating },
    ...(hasPlugin(me, "compare")
      ? [
          {
            value: "comparison",
            label: "Comparisons",
            count: +!!c().comparison,
          },
        ]
      : []),
    { value: "date", label: "Date", count: +!!c().date },
    ...(props.kind === "video"
      ? [{ value: "length", label: "Length", count: +(c().length !== "any") }]
      : []),
    ...facets().map((f) => ({
      value: f,
      label: f === "tag" ? "Tags" : TITLES[f],
      count: c()[f].length,
    })),
  ];
  // A category that disappears (a facet narrowed away, a view change) falls back to the first.
  const shown = () => (categories().some((o) => o.value === tab()) ? tab() : "originals");
  return (
    <SideTabs
      label="Filter Categories"
      class="h-60"
      value={shown()}
      onChange={setTab}
      options={categories()}
    >
      {(v) => (
        <Switch>
          <Match when={v === "originals"}>
            <SwitchRow
              label="Originals Only"
              hint="Leave out edits, upscales and versions"
              checked={c().originals}
              onChange={(originals) => set({ originals })}
            />
          </Match>
          <Match when={v === "rating"}>
            <Single
              title="Rating"
              value={c().rating}
              options={RATINGS}
              onChange={(rating) => set({ rating })}
            />
          </Match>
          <Match when={v === "viewed"}>
            <Single
              title="Viewed"
              value={c().viewed}
              options={VIEWED}
              onChange={(viewed) => set({ viewed })}
            />
          </Match>
          <Match when={v === "generating"}>
            <SwitchRow
              label="Show Generating"
              hint="Queued and running work as tiles; progress stays in the queue"
              checked={c().generating}
              onChange={(generating) => set({ generating })}
            />
          </Match>
          <Match when={v === "comparison"}>
            <Single
              title="Comparisons"
              value={c().comparison}
              options={COMPARISONS}
              onChange={(comparison) => set({ comparison })}
            />
          </Match>
          <Match when={v === "date"}>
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
          </Match>
          <Match when={v === "length"}>
            <Show when={props.kind === "video"}>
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
            </Show>
          </Match>
          <Match when>
            <Loading fallback={<LoadingState label="Counting" />}>
              <FacetEdit kind={props.kind} facet={v as Facet} />
            </Loading>
          </Match>
        </Switch>
      )}
    </SideTabs>
  );
}
