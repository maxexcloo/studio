import { Select } from "../../ui/select";

export type PickerFilter = { kind: string; sort: string; verdict: string };
export const fresh: PickerFilter = { kind: "image", sort: "newest", verdict: "" };

/** What the picker lists: pictures or videos (a frame is taken), starred or not, in an order. */
export function ReferenceFilters(props: {
  value: PickerFilter;
  onChange: (value: PickerFilter) => void;
}) {
  const set = (patch: Partial<PickerFilter>) => props.onChange({ ...props.value, ...patch });
  return (
    <div class="grid grid-cols-3 gap-2">
      <Select
        label="Type"
        value={props.value.kind}
        onChange={(kind) => set({ kind })}
        options={[
          { value: "image", label: "Images" },
          { value: "video", label: "Videos" },
        ]}
      />
      <Select
        label="Rating"
        value={props.value.verdict}
        onChange={(verdict) => set({ verdict })}
        options={[
          { value: "", label: "Any Rating" },
          { value: "star", label: "Starred" },
        ]}
      />
      <Select
        label="Sort"
        value={props.value.sort}
        onChange={(sort) => set({ sort })}
        options={[
          { value: "newest", label: "Newest" },
          { value: "oldest", label: "Oldest" },
          { value: "starred", label: "Starred First" },
        ]}
      />
    </div>
  );
}
