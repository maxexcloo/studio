import { RadioGroup } from "@kobalte/core/radio-group";
import { For } from "solid-js";

/** A row of swatches picking one choice, named by their labels. */
export function Swatches<T extends string>(props: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; swatch: string }[];
  /** Round dots for colours, or wide cards for themes. */
  round?: boolean;
}) {
  return (
    <RadioGroup
      value={props.value}
      onChange={(v) => props.onChange(v as T)}
      aria-label={props.label}
      class={props.round ? "flex flex-wrap gap-1.5" : "grid grid-cols-4 gap-3"}
    >
      <For each={props.options}>
        {(o) => (
          <RadioGroup.Item value={o.value} class="flex flex-col items-center gap-1.5">
            <RadioGroup.ItemInput class="peer" />
            <RadioGroup.ItemControl
              class={[
                "cursor-pointer border border-border transition-shadow peer-focus-visible:status-focused data-checked:border-foreground data-checked:ring-2 data-checked:ring-foreground data-checked:ring-offset-2 data-checked:ring-offset-surface",
                props.round ? "size-7 rounded-full" : "aspect-3/2 w-full rounded-md",
              ]}
              style={{ background: o.swatch }}
            />
            <RadioGroup.ItemLabel
              class={[
                "cursor-pointer text-xs text-muted data-checked:text-foreground",
                props.round && "sr-only",
              ]}
            >
              {o.label}
            </RadioGroup.ItemLabel>
          </RadioGroup.Item>
        )}
      </For>
    </RadioGroup>
  );
}
