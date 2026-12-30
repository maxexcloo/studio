import { matches } from "../../../lib/lists/search";
import type { Choice } from "../../../ui/fields/select";
import { familyOrder } from "../../../ui/menus/menu-items";
import { GroupedPicker } from "../../../ui/pickers/grouped-picker";
import { Choice as PickerChoice, PickerChip } from "../../../ui/pickers/picker-chip";

/** A time zone setting: a search over the zones under their regions; Use Default clears a chosen one. */
export function ZoneSelect(props: {
  label: string;
  zones: Choice[];
  value?: string;
  unset: string;
  disabled?: boolean;
  onChange: (zone: string | undefined) => void;
}) {
  const groups = (q: string) => {
    const find = q.trim().toLowerCase();
    const regions = new Map<string, Choice[]>();
    for (const z of props.zones) {
      if (!matches(z.label, find)) continue;
      const region = z.value.includes("/") ? z.value.split("/")[0] : "Other";
      regions.set(region, [...(regions.get(region) ?? []), z]);
    }
    return [...regions].sort(([a], [b]) => familyOrder(a, b));
  };
  return (
    <div data-slot="select" class="flex min-w-0">
      <PickerChip
        label={props.label}
        tall
        select
        size="md"
        disabled={props.disabled}
        useDefault={{ differs: !!props.value, reset: () => props.onChange(undefined) }}
        text={props.zones.find((z) => z.value === props.value)?.label ?? props.unset}
      >
        {(close) => (
          <GroupedPicker
            label="Search Time Zones"
            groups={groups}
            id={(z) => z.value}
            empty="No Matches"
          >
            {(z) => (
              <PickerChoice
                on={props.value === z().value}
                onClick={() => {
                  props.onChange(z().value);
                  close();
                }}
              >
                {z().label}
              </PickerChoice>
            )}
          </GroupedPicker>
        )}
      </PickerChip>
    </div>
  );
}
