import { RATING_OPTIONS } from "../../ui/filter-popup";
import { Select } from "../../ui/select";

export type PickerFilter = { kind: string; sort: string; verdict: string };
export const fresh: PickerFilter = { kind: "image", sort: "newest", verdict: "" };

/** What the picker lists: pictures or videos (a frame is taken), starred or not, in an order. */
export function ReferenceFilters(props: {
  value: PickerFilter;
  onChange: (value: PickerFilter) => void;
}) {
  const set = (patch: Partial<PickerFilter>) => props.onChange({ ...props.value, ...patch });
  // Each select takes its label's width and wraps to a second row rather than cutting a label short.
  return (
    <div class="flex flex-wrap gap-2">
      <Select
        class="grow"
        label="Type"
        value={props.value.kind}
        onChange={(kind) => set({ kind })}
        options={[
          { value: "image", label: "Images" },
          { value: "video", label: "Videos" },
        ]}
      />
      <Select
        class="grow"
        label="Rating"
        value={props.value.verdict}
        onChange={(verdict) => set({ verdict })}
        options={[{ value: "", label: "Any Rating" }, ...RATING_OPTIONS]}
      />
      <Select
        class="grow"
        label="Sort"
        value={props.value.sort}
        onChange={(sort) => set({ sort })}
        options={[
          { value: "newest", label: "Newest" },
          { value: "oldest", label: "Oldest" },
          { value: "starred", label: "Liked First" },
        ]}
      />
    </div>
  );
}
