import { SlidersHorizontal } from "lucide";
import { For, Show } from "solid-js";

import { modelState } from "../../data/models";
import { Button } from "../../ui/button";
import { Chips } from "../../ui/chips";
import { CountBadge } from "../../ui/count-badge";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { Popup } from "../../ui/popup";
import type { SortChoice } from "../../ui/sort-menu";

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
export type ModelSort = Facet | "Name" | "Runs";
export const SORTS: SortChoice<ModelSort>[][] = [
  [
    { value: "Family", label: "Family" },
    { value: "Guide", label: "Guide" },
    { value: "Name", label: "Name", order: ["A–Z", "Z–A"] },
    { value: "Runs", label: "Runs", order: ["Fewest First", "Most First"] },
    { value: "Status", label: "Status" },
    { value: "Type", label: "Type" },
  ],
];

/** Filters Library › Models, with every facet's choices inline as chips. */
export function ModelFilters(props: {
  filters: Filters;
  onFilter: (facet: Facet, value: string | undefined) => void;
  options: Record<Facet, string[]>;
}) {
  const active = () => FACETS.filter((f) => props.filters[f]).length;
  // Chips toggle; choosing the picked one again, or All, clears the facet.
  const pick = (f: Facet, v: string[]) => {
    const next = v.find((x) => x !== (props.filters[f] ?? "All"));
    props.onFilter(f, next === "All" ? undefined : next);
  };
  return (
    <Popup
      title="Filters"
      class="w-96"
      trigger={(p) => (
        <Button {...p} variant={active() ? "secondary" : "ghost"} label="Filters" class="relative">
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
  );
}

/** A model's card as Radiance serves it. */
export const RadianceCard = (props: { card: Card; title: string; onClose: () => void }) => (
  <Modal open onOpenChange={() => props.onClose()} title={props.title} size="lg">
    <div class="space-y-3 px-6 pb-5 text-sm">
      <p class="text-muted">Radiance owns this card; Studio shows it as it is.</p>
      <pre class="max-h-72 overflow-auto rounded-md bg-default p-3 text-xs">
        {JSON.stringify(props.card, null, 2)}
      </pre>
      <DialogFooter>
        <Button onClick={() => props.onClose()}>Done</Button>
      </DialogFooter>
    </div>
  </Modal>
);
