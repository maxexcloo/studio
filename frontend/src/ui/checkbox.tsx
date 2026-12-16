import { Checkbox as KCheckbox } from "@kobalte/core/checkbox";
import { Check } from "lucide";

import { Icon } from "./icon";
import { dataTrue } from "./state";

/** The box: a field-coloured square whose accent fill grows in when checked. */
const CONTROL = [
  "relative inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-md border-(length:--border-width-field) border-field-border bg-field shadow-field outline-none no-highlight",
  "transition-[background-color,border-color] duration-200 ease-out motion-reduce:transition-none",
  "before:pointer-events-none before:absolute before:inset-0 before:z-0 before:origin-center before:scale-70 before:rounded-md before:bg-accent before:opacity-0 before:transition-[scale,opacity,background-color] before:duration-200 before:ease-linear before:content-[''] motion-reduce:before:transition-none",
  "group-hover:border-field-border-hover group-hover:before:bg-accent-hover",
  "group-data-[selected=true]:border-transparent group-data-[selected=true]:text-accent-foreground group-data-[selected=true]:before:scale-100 group-data-[selected=true]:before:opacity-100",
];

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
        "group inline-flex shrink-0 cursor-(--cursor-interactive) flex-row items-center gap-3 text-sm outline-none no-highlight select-none data-[disabled=true]:status-disabled",
        { "min-h-9 pointer-coarse:min-h-11": !props.disabled },
      ]}
    >
      <KCheckbox.Input />
      <KCheckbox.Control class={CONTROL}>
        <KCheckbox.Indicator class="relative z-10 flex size-3 items-center justify-center text-accent-foreground [&_svg]:size-full [&_svg]:transform-gpu">
          <Icon of={Check} />
        </KCheckbox.Indicator>
      </KCheckbox.Control>
      <KCheckbox.Label data-slot="label" class={{ "sr-only": props.hideLabel }}>
        {props.label}
      </KCheckbox.Label>
    </KCheckbox>
  );
}
