import { Checkbox as KCheckbox } from "@kobalte/core/checkbox";
import { Check } from "lucide";

import { Icon } from "./icon";
import { dataTrue } from "./state";

/** A checkbox and its label; `hideLabel` keeps the label for screen readers only. */
export function Checkbox(props: {
  label: string;
  checked: boolean;
  onChange?: (on: boolean) => void;
  hideLabel?: boolean;
  disabled?: boolean;
}) {
  return (
    <KCheckbox
      checked={props.checked}
      onChange={props.onChange}
      disabled={props.disabled}
      data-selected={dataTrue(props.checked)}
      data-disabled={dataTrue(!!props.disabled)}
      class={[
        "checkbox inline-flex shrink-0 flex-row items-center gap-3 text-sm",
        { "min-h-9 pointer-coarse:min-h-11": !props.disabled },
      ]}
    >
      <KCheckbox.Input />
      <KCheckbox.Control class="checkbox__control">
        <KCheckbox.Indicator class="checkbox__indicator text-accent-foreground">
          <Icon of={Check} />
        </KCheckbox.Indicator>
      </KCheckbox.Control>
      <KCheckbox.Label data-slot="label" class={{ "sr-only": props.hideLabel }}>
        {props.label}
      </KCheckbox.Label>
    </KCheckbox>
  );
}
