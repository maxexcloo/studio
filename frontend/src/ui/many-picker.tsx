import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

import { Button } from "./button";
import { GroupedPicker } from "./grouped-picker";
import { Choice } from "./picker-chip";

/** Ticks every one of `ids` when not all are ticked, else unticks them, keeping the rest. */
export const toggleAll = (value: string[], ids: string[]) =>
  ids.every((id) => value.includes(id))
    ? value.filter((id) => !ids.includes(id))
    : [...new Set([...value, ...ids])];

/** `Select All`, or `Select None` once all of `ids` are ticked. */
export function SelectAll(props: {
  value: string[];
  ids: string[];
  /** Where the button stands for one group, its name. */
  of?: string;
  onChange: (value: string[]) => void;
}) {
  const all = () => props.ids.every((id) => props.value.includes(id));
  return (
    <Button
      size="sm"
      variant="ghost"
      class="-my-1"
      tone="muted"
      aria-label={props.of ? `${all() ? "Select None" : "Select All"} in ${props.of}` : undefined}
      onClick={() => props.onChange(toggleAll(props.value, props.ids))}
    >
      {all() ? "Select None" : "Select All"}
    </Button>
  );
}

/**
 * A searchable picker that ticks several, as every picker that chooses several lists them: its
 * groups under their headings, each over two or more ending in its own Select All, and a check
 * after each ticked row.
 */
export function ManyPicker<T>(props: {
  label: string;
  groups: (q: string) => readonly (readonly [string, T[]])[];
  id: (item: T) => string;
  value: string[];
  onChange: (value: string[]) => void;
  empty: string;
  /** A row's text; its check follows. */
  children: (item: () => T) => JSX.Element;
}) {
  return (
    <GroupedPicker
      label={props.label}
      groups={props.groups}
      id={props.id}
      empty={props.empty}
      action={([label, items]) => (
        <Show when={label && items.length > 1}>
          <SelectAll
            value={props.value}
            ids={items.map(props.id)}
            of={label}
            onChange={props.onChange}
          />
        </Show>
      )}
    >
      {(item) => (
        <Choice
          on={props.value.includes(props.id(item()))}
          onClick={() => props.onChange(toggleAll(props.value, [props.id(item())]))}
        >
          {props.children(item)}
        </Choice>
      )}
    </GroupedPicker>
  );
}
