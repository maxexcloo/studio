import { Select as KSelect } from "@kobalte/core/select";
import { Check, ChevronDown } from "lucide";

import { Icon } from "./icon";

export function Select(props: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  label: string;
  class?: string;
  disabled?: boolean;
}) {
  return (
    <KSelect
      value={props.value}
      onChange={(v) => v && props.onChange(v)}
      options={props.options}
      disallowEmptySelection
      disabled={props.disabled}
      gutter={4}
      class={["select", props.class]}
      itemComponent={(item) => (
        <KSelect.Item item={item.item} class="list-box-item list-box-item--default">
          <KSelect.ItemLabel class="flex-1">{item.item.rawValue}</KSelect.ItemLabel>
          <KSelect.ItemIndicator class="list-box-item__indicator">
            <Icon of={Check} class="size-4" />
          </KSelect.ItemIndicator>
        </KSelect.Item>
      )}
    >
      <KSelect.Label class="sr-only">{props.label}</KSelect.Label>
      <KSelect.Trigger class="select__trigger w-full items-center justify-between">
        <KSelect.Value<string> class="select__value">{(s) => s.selectedOption()}</KSelect.Value>
        <KSelect.Icon class="select__indicator">
          <Icon of={ChevronDown} class="size-4" />
        </KSelect.Icon>
      </KSelect.Trigger>
      <KSelect.Portal>
        <KSelect.Content class="select__popover popover z-[70] min-w-(--kb-popper-anchor-width)">
          <KSelect.Listbox class="list-box max-h-72 overflow-y-auto" />
        </KSelect.Content>
      </KSelect.Portal>
    </KSelect>
  );
}
