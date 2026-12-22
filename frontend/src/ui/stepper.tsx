import { NumberField } from "@kobalte/core/number-field";
import { Minus, Plus } from "lucide";

import { Icon } from "./icon";

/** The field: a value between − and + buttons, 44 px buttons on touch screens, 36 px with a mouse on a wide screen. */
const GROUP =
  "grid h-9 w-36 grid-cols-[44px_1fr_44px] items-center overflow-hidden rounded-field bg-field text-sm text-field-foreground outline-none transition-[background-color,box-shadow] duration-(--duration-fast) ease-(--ease-smooth) motion-reduce:transition-none hover:not-focus-within:bg-field-hover focus-within:status-focused-field focus-within:bg-(--field-focus) pointer-coarse:min-h-11 md:pointer-fine:w-32 md:pointer-fine:grid-cols-[36px_1fr_36px]";
const STEP =
  "flex h-full w-full items-center justify-center border-(length:--border-width-field) border-field-placeholder/15 bg-transparent text-field-foreground outline-none transition-[background-color,border-color] duration-(--duration-fast) ease-(--ease-smooth) cursor-(--cursor-interactive) active:bg-field-foreground/10 disabled:status-disabled motion-reduce:transition-none";

export function Stepper(props: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  /** How the value reads, such as with its unit. */
  format?: Intl.NumberFormatOptions;
  disabled?: boolean;
}) {
  return (
    <NumberField
      rawValue={props.value}
      onRawValueChange={(v) => !Number.isNaN(v) && v !== props.value && props.onChange(v)}
      minValue={props.min}
      maxValue={props.max}
      formatOptions={props.format}
      disabled={props.disabled}
      data-slot="stepper"
      class="flex flex-row items-center gap-3"
    >
      <NumberField.Label class="label w-fit text-base font-normal md:text-sm">
        {props.label}
      </NumberField.Label>
      <div class={GROUP}>
        <NumberField.DecrementTrigger
          slot="decrement"
          aria-label="Decrease"
          title="Decrease"
          class={[STEP, "rounded-s-field rounded-e-none border-e"]}
        >
          <Icon of={Minus} />
        </NumberField.DecrementTrigger>
        <NumberField.Input class="min-w-0 rounded-none border-0 bg-transparent py-2 text-center pointer-coarse:min-h-11 text-base tabular-nums shadow-none outline-none md:text-sm" />
        <NumberField.IncrementTrigger
          slot="increment"
          aria-label="Increase"
          title="Increase"
          class={[STEP, "rounded-s-none rounded-e-field border-s"]}
        >
          <Icon of={Plus} />
        </NumberField.IncrementTrigger>
      </div>
    </NumberField>
  );
}
