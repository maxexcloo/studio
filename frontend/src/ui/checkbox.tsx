import { Checkbox as KCheckbox } from "@kobalte/core/checkbox";
import { Check } from "lucide";

import { Icon } from "./icon";

/** The box: a field-coloured square whose accent fill grows in when checked. */
const CONTROL = [
  "relative inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-md border-(length:--border-width-field) border-field-border bg-field shadow-field outline-none no-highlight",
  "transition-[background-color,border-color] duration-(--duration-base) ease-(--ease-out) motion-reduce:transition-none",
  "before:pointer-events-none before:absolute before:inset-0 before:z-0 before:origin-center before:scale-70 before:rounded-md before:bg-accent before:opacity-0 before:transition-[scale,opacity,background-color] before:duration-(--duration-base) before:ease-(--ease-out) before:content-[''] motion-reduce:before:transition-none",
  "group-hover:border-field-border-hover group-hover:before:bg-accent-hover",
  "group-data-checked:border-transparent group-data-checked:text-accent-foreground group-data-checked:before:scale-100 group-data-checked:before:opacity-100",
];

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
      <KCheckbox.Control class={CONTROL}>
        <KCheckbox.Indicator class="relative z-10 flex size-3 items-center justify-center text-accent-foreground [&_svg]:size-full [&_svg]:transform-gpu">
          <Icon of={Check} />
        </KCheckbox.Indicator>
      </KCheckbox.Control>
    </KCheckbox>
  );
}
