import { Plus, Upload } from "lucide";
import { Show } from "solid-js";

import { useFacets } from "../../queries/media";
import { Button } from "../../ui/button";
import { type FilterFacet, FilterFacets, FilterPopup, RATING_OPTIONS } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { SortMenu } from "../../ui/sort-menu";
import { SearchField } from "../../ui/text-field";
import { Controls } from "../../ui/toolbar";
import { SORTS, type Sort } from "../gallery/state";

export type PickerFilter = {
  source: "gallery" | "uploads" | "characters";
  kind: string;
  verdict: string;
  sort: Sort;
  /** Fixes Shuffle's order until a sort is picked again. */
  seed: string;
};
// Best First is for looking through results, not finding one to use.
const PICKER_SORTS = SORTS.map((g) => g.filter((s) => s.value !== "best"));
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

/** The kinds a picker's Type filter offers: a picture's, and a song's. */
export const PICTURE_TYPES = [
  { value: "image", label: "Image" },
  { value: "video", label: "Video" },
];
export const SONG_TYPES = [
  { value: "audio", label: "Audio" },
  { value: "video", label: "Video" },
];
/** The kind the Type filter shows, its first where the one chosen isn't among them. */
export const typeOf = (f: PickerFilter, types: typeof PICTURE_TYPES) =>
  types.some((t) => t.value === f.kind) ? f.kind : types[0]!.value;

/**
 * A picker's one line of search and controls; Filters choose the gallery or uploads, pictures or
 * videos where `types`, and rating. Upload shows on uploads alone.
 */
export function PickerBar(props: {
  /** What the search finds, as `Search References`. */
  noun: string;
  q: string;
  onSearch: (q: string) => void;
  filters: PickerFilter;
  onFilters: (filters: PickerFilter) => void;
  /** The kinds Type offers, left out where only one kind of item fits. */
  types?: typeof PICTURE_TYPES;
  /** Offers the account's characters as a source. */
  characters?: boolean;
  onNewCharacter?: () => void;
  /** The files Upload takes, as an input's `accept`. */
  accept: string;
  uploading?: boolean;
  onFiles: (files: FileList) => void;
}) {
  let input!: HTMLInputElement;
  const set = (patch: Partial<PickerFilter>) => props.onFilters({ ...props.filters, ...patch });
  const typed = () => (props.filters.source === "gallery" ? props.types : undefined);
  const active = () =>
    Number(props.filters.source !== fresh.source) +
    Number(!!typed() && typeOf(props.filters, typed()!) !== typed()![0]!.value) +
    Number(props.filters.source !== "characters" && props.filters.verdict !== fresh.verdict);
  const reset = () => set({ source: fresh.source, kind: fresh.kind, verdict: fresh.verdict });
  const media = () => props.filters.source !== "characters";
  const galleryFacets = useFacets(
    () => ({
      origin: props.filters.source === "uploads" ? "upload" : undefined,
      kind: props.filters.source === "gallery" ? props.filters.kind : undefined,
      q: props.q || undefined,
    }),
    media,
  );
  const ratingOptions = () => {
    const available = galleryFacets.data?.ratings;
    if (!available) return RATING_OPTIONS;
    const present = new Set(available.map((r) => r.value));
    return RATING_OPTIONS.filter((o) => o.value === props.filters.verdict || present.has(o.value));
  };
  const facets = (): FilterFacet[] => [
    ...(media() && ratingOptions().length > 0
      ? [
          {
            title: "Rating",
            value: props.filters.verdict,
            options: ratingOptions(),
            onChange: (verdict: string) => set({ verdict }),
          },
        ]
      : []),
    {
      title: "Source",
      value: props.filters.source,
      options: [
        ...(props.characters ? [{ value: "characters", label: "Characters" }] : []),
        { value: "gallery", label: "Gallery" },
        { value: "uploads", label: "Uploads" },
      ],
      onChange: (source) => set({ source: source as PickerFilter["source"] }),
      required: true,
    },
    ...(typed()
      ? [
          {
            title: "Type",
            value: typeOf(props.filters, typed()!),
            options: typed()!,
            onChange: (kind: string) => set({ kind }),
            required: true,
          },
        ]
      : []),
  ];
  return (
    <div class="flex shrink-0 items-center gap-1 select-none">
      <SearchField
        class="min-w-0 flex-1"
        label={`Search ${props.noun}`}
        value={props.q}
        onChange={props.onSearch}
      />
      <Controls
        sort={
          <Show when={media()}>
            <SortMenu
              groups={PICKER_SORTS}
              value={props.filters.sort}
              fallback={fresh.sort}
              onChange={(sort) => set({ sort, seed: String(Math.floor(Math.random() * 2 ** 31)) })}
            />
          </Show>
        }
        filters={
          <FilterPopup active={active()} onReset={reset}>
            <FilterFacets facets={facets()} />
          </FilterPopup>
        }
        imports={
          <>
            <Show when={props.filters.source === "uploads"}>
              <Button
                variant="ghost"
                label="Upload"
                pending={props.uploading}
                onClick={() => input.click()}
              >
                <Icon of={Upload} />
              </Button>
            </Show>
            <Show when={!media() && props.onNewCharacter}>
              <Button variant="ghost" label="New Character" onClick={() => props.onNewCharacter!()}>
                <Icon of={Plus} />
              </Button>
            </Show>
          </>
        }
      />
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
