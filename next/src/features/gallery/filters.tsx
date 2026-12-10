import { Loading, Show } from "solid-js";

import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Segmented } from "../../ui/segmented";
import { Sheet } from "../../ui/sheet";
import { SwitchRow } from "../../ui/switch";
import { Facets } from "./facets";
import {
  choices,
  choose,
  clearFilters,
  COMPARISONS,
  LENGTHS,
  RANGES,
  RATINGS,
  VIEWED,
  WORK,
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
    <section class="space-y-2">
      <h3 class="text-sm font-medium">{props.title}</h3>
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
    </section>
  );
}

export function FilterSheet(props: {
  kind: Kind;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  count?: number;
}) {
  const c = () => choices(props.kind);
  const me = useMe();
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
        <Show when={c().view !== "review"}>
          <Single
            title="Rating"
            value={c().rating}
            options={RATINGS}
            onChange={(rating) => set({ rating })}
          />
        </Show>
        <Single
          title="Viewed Status"
          value={c().viewed}
          options={VIEWED}
          onChange={(viewed) => set({ viewed })}
        />
        <Single
          title="Work Status"
          value={c().work}
          options={WORK}
          onChange={(work) => set({ work })}
        />
        <Show when={hasPlugin(me, "compare")}>
          <Single
            title="Comparison Status"
            value={c().comparison}
            options={COMPARISONS}
            onChange={(comparison) => set({ comparison })}
          />
        </Show>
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
        <Loading fallback={<LoadingState label="Counting" />}>
          <Facets kind={props.kind} />
        </Loading>
      </div>
    </Sheet>
  );
}
