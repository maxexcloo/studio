import { Checkbox as KCheckbox } from "@kobalte/core/checkbox";

import { CheckBox } from "../marks/selection-marks";

/** A label and its checkbox, trailing at the row's end; `hideLabel` keeps the label for screen readers only. */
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
      class={[
        "group shrink-0 cursor-(--cursor-interactive) flex-row items-center gap-3 text-sm outline-none no-highlight select-none data-disabled:status-disabled",
        props.hideLabel ? "inline-flex" : "flex w-full",
        { "min-h-9 pointer-coarse:min-h-11": !props.disabled },
      ]}
    >
      <KCheckbox.Input />
      <KCheckbox.Label
        data-slot="label"
        class={props.hideLabel ? "sr-only" : "min-w-0 flex-1 truncate"}
      >
        {props.label}
      </KCheckbox.Label>
      <KCheckbox.Control class="shrink-0">
        <CheckBox on={props.checked} />
      </KCheckbox.Control>
    </KCheckbox>
  );
}
