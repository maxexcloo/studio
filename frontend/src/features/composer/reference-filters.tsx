import { Show } from "solid-js";

import { FacetChoices, FilterPopup, FilterSection, RATING_OPTIONS } from "../../ui/filter-popup";
import { Segmented } from "../../ui/segmented";
import { SortMenu } from "../../ui/sort-menu";
import { TabList } from "../../ui/tabs";
import { SearchField } from "../../ui/text-field";

export type PickerTab = "gallery" | "uploads";
export type PickerFilter = { kind: string; sort: string; verdict: string };
export const fresh: PickerFilter = { kind: "image", sort: "newest", verdict: "" };

/**
 * A picker's one line: Gallery or Uploads, the search and, over the gallery, Sort and Filters:
 * pictures or videos (a frame is taken) and their rating. `filters` is left out where only one
 * kind of item fits.
 */
export function PickerBar(props: {
  tab: PickerTab;
  onTab: (tab: PickerTab) => void;
  q: string;
  onSearch: (q: string) => void;
  filters?: PickerFilter;
  onFilters: (filters: PickerFilter) => void;
}) {
  return (
    <div class="flex items-center gap-1 md:gap-2">
      <TabList
        class="shrink-0"
        label="Source"
        value={props.tab}
        onChange={props.onTab}
        options={[
          { value: "gallery", label: "Gallery" },
          { value: "uploads", label: "Uploads" },
        ]}
      />
      <SearchField
        class="min-w-0 flex-1"
        label="Search"
        value={props.q}
        onChange={props.onSearch}
      />
      <Show when={props.tab === "gallery" && props.filters}>
        {(filters) => {
          const set = (patch: Partial<PickerFilter>) => props.onFilters({ ...filters(), ...patch });
          const active = () =>
            Number(filters().kind !== fresh.kind) + Number(filters().verdict !== fresh.verdict);
          return (
            <>
              <SortMenu
                groups={[
                  [
                    { value: "newest", label: "Newest First" },
                    { value: "oldest", label: "Oldest First" },
                  ],
                  [{ value: "starred", label: "Liked First" }],
                ]}
                value={filters().sort}
                onChange={(sort) => set({ sort })}
              />
              <FilterPopup active={active()}>
                <FilterSection title="Type">
                  <Segmented
                    label="Type"
                    value={filters().kind}
                    onChange={(kind) => set({ kind })}
                    options={[
                      { value: "image", label: "Images" },
                      { value: "video", label: "Videos" },
                    ]}
                  />
                </FilterSection>
                <FilterSection title="Rating">
                  <FacetChoices
                    title="Rating"
                    value={filters().verdict}
                    onChange={(verdict) => set({ verdict })}
                    options={RATING_OPTIONS}
                  />
                </FilterSection>
              </FilterPopup>
            </>
          );
        }}
      </Show>
    </div>
  );
}
