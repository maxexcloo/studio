import { modelState } from "../../../data/models/models";
import { KINDS } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { FacetChips } from "../../../ui/filters/active-filters";
import { FilterFacets } from "../../../ui/filters/filter-facets";
import { FilterPopup } from "../../../ui/filters/filter-popup";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import type { MenuItem } from "../../../ui/menus/menu";
import type { SortChoice } from "../../../ui/menus/sort-menu";
import { CopyButton } from "../../../ui/notices/copy-button";
import { Highlighted } from "../../../ui/text/markdown-code";

export type Card = {
  id: string;
  state?: string;
  capabilities?: Record<string, unknown>;
  pinned?: boolean;
};
/** What a model's menu and a selection's bar offer of benchmarks, which Performance's own part gives. */
export type ModelBenchmarks = {
  /** Rows beside Load and Park. */
  actions: (id: string) => MenuItem[];
  /** Rows that lead to its results. */
  places: (id: string) => MenuItem[];
  /** A selection's press, or nothing where no benchmark takes any of it; `busy` while every one it could run on has one. */
  several: (ids: string[]) => { busy: boolean; run: () => void } | undefined;
};
/** The composer output a model makes, if it makes one. */
export const output = (m: Card) =>
  (["image", "video", "audio"] as const).find((k) => m.capabilities?.[`${k}_generation`]);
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

export const FACETS = ["Content", "Family", "Guide", "Reviewed", "Speed", "Status"] as const;
export type Facet = (typeof FACETS)[number];
export type Facets = Record<Facet, string>;
export type Filters = Partial<Facets>;
export type ModelSort = "Name" | "Updated";
export const SORTS: SortChoice<ModelSort>[][] = [
  [{ value: "Name", label: "Name" }],
  [{ value: "Updated", label: "Updated", order: ["Recently Updated", "Least Recently Updated"] }],
];

/** Filters Administration › Models, with every facet's choices inline as chips. */
export function ModelFilters(props: {
  filters: Filters;
  onFilter: (facet: Facet, value: string | undefined) => void;
  options: Record<Facet, string[]>;
}) {
  const shown = () =>
    FACETS.filter((f) => props.options[f].length > 1 || props.filters[f]).map((f) => ({
      title: f,
      value: props.filters[f] ?? "",
      options: props.options[f].map((value) => ({ value, label: value })),
      onChange: (v: string) => props.onFilter(f, v || undefined),
    }));
  const active = () => FACETS.filter((f) => props.filters[f]).length;
  return (
    <FilterPopup
      active={active()}
      disabled={!shown().length && !active()}
      onReset={() => FACETS.forEach((f) => props.onFilter(f, undefined))}
    >
      <FilterFacets facets={shown()} />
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
    onOpenChange={(open) => !open && props.onClose()}
    title={props.title}
    size="lg"
    footer={
      <DialogFooter
        leading={<CopyButton variant="secondary" text={JSON.stringify(props.card, null, 2)} />}
      >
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
    onReset={() => FACETS.forEach((f) => props.onFilter(f, undefined))}
  />
);
