import { Select as KSelect } from "@kobalte/core/select";
import { Check, ChevronDown } from "lucide";

import { Icon } from "./icon";
import { scrollList } from "./menu";

/** An option shown by its label; a plain string is its own label. */
export type Choice = { value: string; label: string };
const named = (o: string | Choice): Choice => (typeof o === "string" ? { value: o, label: o } : o);

export function Select(props: {
  value: string;
  onChange: (v: string) => void;
  options: (string | Choice)[];
  label: string;
  class?: string;
  disabled?: boolean;
}) {
  const options = () => props.options.map(named);
  return (
    <KSelect<Choice>
      value={options().find((o) => o.value === props.value)}
      onChange={(v) => v && props.onChange(v.value)}
      options={options()}
      // Kobalte reads an empty key as no selection, so an option valued "" (Everyone, Any) needs a prefix.
      optionValue={(o) => `=${o.value}`}
      optionTextValue="label"
      disallowEmptySelection
      disabled={props.disabled}
      gutter={4}
      class={["select", props.class]}
      itemComponent={(item) => (
        <KSelect.Item item={item.item} class="list-box-item list-box-item--default">
          <KSelect.ItemLabel class="flex-1">{item.item.rawValue.label}</KSelect.ItemLabel>
          <KSelect.ItemIndicator class="list-box-item__indicator">
            <Icon of={Check} />
          </KSelect.ItemIndicator>
        </KSelect.Item>
      )}
    >
      <KSelect.Label class="sr-only">{props.label}</KSelect.Label>
      <KSelect.Trigger class="select__trigger w-full items-center justify-between">
        <KSelect.Value<Choice> class="select__value">
          {(s) => s.selectedOption()?.label}
        </KSelect.Value>
        <KSelect.Icon class="select__indicator">
          <Icon of={ChevronDown} />
        </KSelect.Icon>
      </KSelect.Trigger>
      <KSelect.Portal>
        <KSelect.Content class="select__popover popover z-(--layer-popover) min-w-(--kb-popper-anchor-width)">
          <KSelect.Listbox
            ref={scrollList}
            class="list-box max-h-72 overflow-y-auto overscroll-none"
          />
        </KSelect.Content>
      </KSelect.Portal>
    </KSelect>
  );
}
