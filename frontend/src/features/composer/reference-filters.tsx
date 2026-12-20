import { Search } from "lucide";
import { Show } from "solid-js";

import { FacetChoices, FilterPopup, FilterSection, RATING_OPTIONS } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { TabList } from "../../ui/tabs";
import { TextField } from "../../ui/text-field";

export type PickerTab = "gallery" | "uploads";
export type PickerFilter = { kind: string; sort: string; verdict: string };
export const fresh: PickerFilter = { kind: "image", sort: "newest", verdict: "" };

/**
 * A picker's one line: Gallery or Uploads, the search and, over the gallery, Filters: pictures or
 * videos (a frame is taken), their rating and their order. `filters` is left out where only one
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
      <TextField
        class="min-w-0 flex-1"
        label="Search"
        hideLabel
        value={props.q}
        onChange={props.onSearch}
        placeholder="Search"
        icon={<Icon of={Search} />}
        inputmode="search"
      />
      <Show when={props.tab === "gallery" && props.filters}>
        {(filters) => {
          const set = (patch: Partial<PickerFilter>) => props.onFilters({ ...filters(), ...patch });
          const active = () =>
            (Object.keys(fresh) as (keyof PickerFilter)[]).filter((k) => filters()[k] !== fresh[k])
              .length;
          return (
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
              <FilterSection title="Sort">
                <Segmented
                  label="Sort"
                  value={filters().sort}
                  onChange={(sort) => set({ sort })}
                  options={[
                    { value: "newest", label: "Newest" },
                    { value: "oldest", label: "Oldest" },
                    { value: "starred", label: "Liked First" },
                  ]}
                />
              </FilterSection>
            </FilterPopup>
          );
        }}
      </Show>
    </div>
  );
}
