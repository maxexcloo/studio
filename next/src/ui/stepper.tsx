import { NumberField } from "@kobalte/core/number-field";
import { Minus, Plus } from "lucide";

import { Icon } from "./icon";

export function Stepper(props: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  disabled?: boolean;
}) {
  return (
    <NumberField
      rawValue={props.value}
      onRawValueChange={(v) => !Number.isNaN(v) && v !== props.value && props.onChange(v)}
      minValue={props.min}
      maxValue={props.max}
      disabled={props.disabled}
      class="number-field flex-row! items-center gap-3"
    >
      <NumberField.Label class="label text-[15px] font-normal md:text-sm">
        {props.label}
      </NumberField.Label>
      <div class="number-field__group w-32 grid-cols-[44px_1fr_44px]! md:w-28 md:grid-cols-[36px_1fr_36px]!">
        <NumberField.DecrementTrigger
          slot="decrement"
          aria-label="Fewer"
          class="number-field__decrement-button w-full!"
        >
          <Icon of={Minus} class="size-4" />
        </NumberField.DecrementTrigger>
        <NumberField.Input class="number-field__input px-0! text-center" />
        <NumberField.IncrementTrigger
          slot="increment"
          aria-label="More"
          class="number-field__increment-button w-full!"
        >
          <Icon of={Plus} class="size-4" />
        </NumberField.IncrementTrigger>
      </div>
    </NumberField>
  );
}
