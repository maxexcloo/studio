import { ArrowDownUp, SlidersHorizontal } from "lucide";
import { For, Show } from "solid-js";

import { modelState } from "../../data/models";
import { Button } from "../../ui/button";
import { Chips } from "../../ui/chips";
import { CountBadge } from "../../ui/count-badge";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Popup } from "../../ui/popup";

export type Card = {
  id: string;
  state?: string;
  capabilities?: Record<string, unknown>;
  pinned?: boolean;
};
const KINDS: Record<string, string> = {
  chat: "Text",
  embedding: "Embedding",
  video: "Video",
  image: "Image",
};
/** The composer output a model makes, if it makes one. */
export const output = (m: Card) =>
  (["image", "video"] as const).find((k) => m.capabilities?.[`${k}_generation`]);
export const kindOf = (m: Card) =>
  KINDS[
    Object.keys(KINDS).find((k) => m.capabilities?.[k] || m.capabilities?.[`${k}_generation`]) ?? ""
  ];
export const statusOf = (m: Card) => modelState(m.state ?? "")[0];

export const FACETS = ["Family", "Guide", "Status", "Type"] as const;
export type Facet = (typeof FACETS)[number];
export type Facets = Record<Facet, string>;
export type Filters = Partial<Facets>;
export const SORTS = ["Family", "Guide", "Most Runs", "Status", "Type", "Name A–Z", "Name Z–A"];

/** Sorts and filters Library › Models: a Sort menu, then Filters with every facet's choices inline as chips. */
export function ModelControls(props: {
  filters: Filters;
  onFilter: (facet: Facet, value: string | undefined) => void;
  onSort: (sort: string) => void;
  options: Record<Facet, string[]>;
  sort: string;
}) {
  const active = () => FACETS.filter((f) => props.filters[f]).length;
  // Chips toggle; choosing the picked one again, or All, clears the facet.
  const pick = (f: Facet, v: string[]) => {
    const next = v.find((x) => x !== (props.filters[f] ?? "All"));
    props.onFilter(f, next === "All" ? undefined : next);
  };
  return (
    <>
      <Menu
        label="Sort"
        items={SORTS.map((s) => ({
          label: s,
          checked: props.sort === s,
          onSelect: () => props.onSort(s),
        }))}
        trigger={(p) => (
          <Button {...p} variant="ghost" label="Sort">
            <Icon of={ArrowDownUp} />
          </Button>
        )}
      />
      <Popup
        title="Filters"
        class="w-96"
        trigger={(p) => (
          <Button
            {...p}
            variant={active() ? "secondary" : "ghost"}
            label="Filters"
            class="relative"
          >
            <Icon of={SlidersHorizontal} />
            <Show when={active()}>
              <CountBadge count={active()} />
            </Show>
          </Button>
        )}
        footer={(close) => (
          <div class="flex w-full justify-between gap-2">
            <Button
              variant="ghost"
              onClick={() => FACETS.forEach((f) => props.onFilter(f, undefined))}
            >
              Reset
            </Button>
            <Button onClick={close}>Done</Button>
          </div>
        )}
      >
        {() => (
          <div class="space-y-4">
            <For each={FACETS.filter((f) => props.options[f].length > 1 || props.filters[f])}>
              {(f) => (
                <section class="space-y-2">
                  <h3 class="text-xs text-muted">{f}</h3>
                  <Chips
                    label={f}
                    options={["All", ...props.options[f]]}
                    value={[props.filters[f] ?? "All"]}
                    onChange={(v) => pick(f, v)}
                  />
                </section>
              )}
            </For>
          </div>
        )}
      </Popup>
    </>
  );
}
