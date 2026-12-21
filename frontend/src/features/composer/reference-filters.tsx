import { SlidersHorizontal, Upload } from "lucide";
import { Show } from "solid-js";

import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { Spinner } from "../../ui/empty";
import { RATING_OPTIONS } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { defaultRow } from "../../ui/menu-items";
import { SortMenu } from "../../ui/sort-menu";
import { SearchField } from "../../ui/text-field";
import { SORTS, type Sort } from "../gallery/state";

export type PickerFilter = {
  source: "gallery" | "uploads";
  kind: string;
  verdict: string;
  sort: Sort;
  /** Fixes Shuffle's order until a sort is picked again. */
  seed: string;
};
export const fresh: PickerFilter = {
  source: "gallery",
  kind: "image",
  verdict: "",
  sort: "newest",
  seed: "0",
};

/**
 * A picker's list query: the gallery or uploads, searched, filtered and sorted, of `only` the kind
 * given, else the gallery's chosen type.
 */
export const listOf = (f: PickerFilter, q: string, only?: string) => ({
  origin: f.source === "uploads" ? "upload" : undefined,
  kind: only ?? (f.source === "gallery" ? f.kind : undefined),
  verdict: f.verdict || undefined,
  sort: f.sort,
  seed: f.sort === "shuffle" ? f.seed : undefined,
  q: q || undefined,
});

/**
 * A picker's one line, as a gallery's toolbar: Search, Sort, Filters (the gallery or uploads,
 * pictures or videos where `types`, and rating) and Upload.
 */
export function PickerBar(props: {
  q: string;
  onSearch: (q: string) => void;
  filters: PickerFilter;
  onFilters: (filters: PickerFilter) => void;
  /** Whether Type applies, left out where only one kind of item fits. */
  types?: boolean;
  /** The files Upload takes, as an input's `accept`. */
  accept: string;
  uploading?: boolean;
  onFiles: (files: FileList) => void;
}) {
  let input!: HTMLInputElement;
  const set = (patch: Partial<PickerFilter>) => props.onFilters({ ...props.filters, ...patch });
  const typed = () => !!props.types && props.filters.source === "gallery";
  const active = () =>
    Number(props.filters.source !== fresh.source) +
    Number(typed() && props.filters.kind !== fresh.kind) +
    Number(props.filters.verdict !== fresh.verdict);
  const options = (
    section: string,
    list: { value: string; label: string }[],
    key: "source" | "kind" | "verdict",
  ): MenuItem[] =>
    list.map((o, i) => ({
      label: o.label,
      section: i ? undefined : section,
      checked: o.value === props.filters[key],
      keepOpen: true,
      onSelect: () => set({ [key]: o.value }),
    }));
  const reset = () => set({ source: fresh.source, kind: fresh.kind, verdict: fresh.verdict });
  const items = (): MenuItem[] => [
    defaultRow(!!active(), reset),
    ...options(
      "Source",
      [
        { value: "gallery", label: "Gallery" },
        { value: "uploads", label: "Uploads" },
      ],
      "source",
    ),
    ...(typed()
      ? options(
          "Type",
          [
            { value: "image", label: "Images" },
            { value: "video", label: "Videos" },
          ],
          "kind",
        )
      : []),
    ...options("Rating", [{ value: "", label: "Any" }, ...RATING_OPTIONS], "verdict"),
  ];
  return (
    <div class="flex shrink-0 items-center gap-1 select-none">
      <SearchField
        class="mr-1 min-w-0 flex-1"
        label="Search"
        value={props.q}
        onChange={props.onSearch}
      />
      <SortMenu
        groups={SORTS}
        value={props.filters.sort}
        fallback={fresh.sort}
        onChange={(sort) => set({ sort, seed: String(Math.floor(Math.random() * 2 ** 31)) })}
      />
      <Menu
        label="Filters"
        items={items}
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
      />
      <Button
        variant="ghost"
        label="Upload"
        disabled={props.uploading}
        onClick={() => input.click()}
      >
        <Show when={props.uploading} fallback={<Icon of={Upload} />}>
          <Spinner />
        </Show>
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        accept={props.accept}
        aria-label="Upload Files"
        tabindex="-1"
        class="sr-only"
        onChange={(e) => {
          if (e.currentTarget.files) props.onFiles(e.currentTarget.files);
          e.currentTarget.value = "";
        }}
      />
    </div>
  );
}
