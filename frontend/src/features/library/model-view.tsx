import { For } from "solid-js";

import { modelState } from "../../data/models";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { FilterFacets, FilterPopup } from "../../ui/filter-popup";
import { DialogFooter, Modal } from "../../ui/modal";
import type { SortChoice } from "../../ui/sort-menu";

export type Card = {
  id: string;
  state?: string;
  capabilities?: Record<string, unknown>;
  pinned?: boolean;
};
export const KINDS: Record<string, string> = {
  chat: "Text",
  embedding: "Embedding",
  video: "Video",
  audio: "Audio",
  image: "Image",
  image_mask: "Mask",
};
/** The composer output a model makes, if it makes one. */
export const output = (m: Card) =>
  (["image", "video", "audio"] as const).find((k) => m.capabilities?.[`${k}_generation`]);
/** Whether a model makes something a person asks for: text, images, video or sound; a card that lists nothing yet counts until its first load says. */
export const generates = (m: Card) =>
  !Object.keys(m.capabilities ?? {}).length ||
  ["chat", "image_generation", "video_generation", "audio_generation"].some(
    (k) => m.capabilities?.[k] === true,
  );
export const kindOf = (m: Card) =>
  KINDS[
    Object.keys(KINDS).find((k) => m.capabilities?.[k] || m.capabilities?.[`${k}_generation`]) ?? ""
  ];
export const statusOf = (m: Card) => modelState(m.state ?? "")[0];

/** Statuses get colour only when they need attention; loaded ones stay plain. */
export const STATE: Record<string, [string, "default" | "warning" | "danger"]> = {
  loading: ["Loading", "warning"],
  failed: ["Failed", "danger"],
  parked: ["Parked", "default"],
};

export const FACETS = ["Family", "Guide", "Status", "Type"] as const;
export type Facet = (typeof FACETS)[number];
export type Facets = Record<Facet, string>;
export type Filters = Partial<Facets>;
export type ModelSort = Facet | "Name" | "Runs" | "Updated" | "Version";
export const SORTS: SortChoice<ModelSort>[][] = [
  [{ value: "Family", label: "Family" }],
  [{ value: "Guide", label: "Guide" }],
  [{ value: "Name", label: "Name", order: ["A–Z", "Z–A"] }],
  [{ value: "Runs", label: "Runs", order: ["Most First", "Fewest First"] }],
  [{ value: "Status", label: "Status" }],
  [{ value: "Type", label: "Type" }],
  [{ value: "Updated", label: "Updated", order: ["Newest First", "Oldest First"] }],
  [{ value: "Version", label: "Version", order: ["Highest First", "Lowest First"] }],
];

/** Filters Library › Models, with every facet's choices inline as chips. */
export function ModelFilters(props: {
  filters: Filters;
  onFilter: (facet: Facet, value: string | undefined) => void;
  options: Record<Facet, string[]>;
}) {
  const active = () => FACETS.filter((f) => props.filters[f]).length;
  return (
    <FilterPopup
      active={active()}
      onReset={() => FACETS.forEach((f) => props.onFilter(f, undefined))}
    >
      <FilterFacets
        facets={FACETS.filter((f) => props.options[f].length > 1 || props.filters[f]).map((f) => ({
          title: f,
          value: props.filters[f] ?? "",
          options: props.options[f].map((value) => ({ value, label: value })),
          onChange: (v) => props.onFilter(f, v || undefined),
        }))}
      />
    </FilterPopup>
  );
}

/** A model's card as Radiance serves it, read-only. */
export const RadianceCard = (props: {
  open: boolean;
  card: Card;
  title: string;
  onClose: () => void;
}) => (
  <Modal
    open={props.open}
    onOpenChange={() => props.onClose()}
    title={props.title}
    size="lg"
    footer={
      <DialogFooter>
        <Button onClick={() => props.onClose()}>Done</Button>
      </DialogFooter>
    }
  >
    <pre class="max-h-72 overflow-auto rounded-md bg-default p-3 text-xs">
      {JSON.stringify(props.card, null, 2)}
    </pre>
  </Modal>
);

/** The facets filtering Library › Models, one tap each to remove. */
export function ModelFilterChips(props: {
  filters: Filters;
  onFilter: (facet: Facet, value: string | undefined) => void;
}) {
  return (
    <ActiveFilters active={FACETS.some((f) => props.filters[f])}>
      <For each={FACETS.filter((f) => props.filters[f])}>
        {(f) => (
          <FilterChip label={props.filters[f]!} onRemove={() => props.onFilter(f, undefined)} />
        )}
      </For>
    </ActiveFilters>
  );
}
