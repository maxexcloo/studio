import { modelState } from "../../data/models";
import { KINDS } from "../../queries/models";
import { FacetChips } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { CopyButton } from "../../ui/copy-button";
import { FilterFacets, FilterPopup } from "../../ui/filter-popup";
import { Highlighted } from "../../ui/markdown-code";
import { DialogFooter, Modal } from "../../ui/modal";
import type { SortChoice } from "../../ui/sort-menu";

export type Card = {
  id: string;
  state?: string;
  capabilities?: Record<string, unknown>;
  pinned?: boolean;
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

export const FACETS = ["Content", "Family", "Guide", "Reviewed", "Status"] as const;
export type Facet = (typeof FACETS)[number];
export type Facets = Record<Facet, string>;
export type Filters = Partial<Facets>;
export type ModelSort = "Family" | "Name" | "Type" | "Updated";
export const SORTS: SortChoice<ModelSort>[][] = [
  [{ value: "Family", label: "Family" }],
  [{ value: "Name", label: "Name" }],
  [{ value: "Type", label: "Type" }],
  [{ value: "Updated", label: "Updated", order: ["Recently Updated", "Least Recently Updated"] }],
];

/** Filters Administration › Models, with every facet's choices inline as chips. */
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
        <CopyButton variant="secondary" text={JSON.stringify(props.card, null, 2)} />
        <Button onClick={() => props.onClose()}>Done</Button>
      </DialogFooter>
    }
  >
    <pre class="max-h-72 overflow-auto rounded-md bg-default p-3 text-xs whitespace-pre-wrap select-text [overflow-wrap:anywhere]">
      <Highlighted text={JSON.stringify(props.card, null, 2)} lang="json" />
    </pre>
  </Modal>
);

/** The facets filtering Administration › Models, one tap each to remove. */
export const ModelFilterChips = (props: {
  filters: Filters;
  onFilter: (facet: Facet, value: string | undefined) => void;
}) => (
  <FacetChips
    facets={FACETS.map((f) => ({
      title: f,
      value: props.filters[f] ?? "",
      options: [],
      onChange: () => props.onFilter(f, undefined),
    }))}
  />
);
