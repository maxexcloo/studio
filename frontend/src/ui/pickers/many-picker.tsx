import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

import { sortedBy } from "../../lib/lists/sort";
import { Button } from "../buttons/button";
import { familyOrder, headingOf } from "../menus/menu-items";
import { GroupedPicker } from "./grouped-picker";
import { Choice } from "./picker-chip";

/** A model or LoRA as a picker lists it: a model under its class and family. */
export type FamilyItem = {
  id: string;
  name: string;
  family: string;
  caps?: { speed?: string };
};

/** Those a search finds, A–Z under their headings (`headingOf`), as every model and LoRA picker lists them. */
export const familyGroups = (
  items: FamilyItem[],
  q: string,
): (readonly [string, FamilyItem[]])[] => {
  const find = q.trim().toLowerCase();
  const out = new Map<string, FamilyItem[]>();
  for (const x of sortedBy(items, (x) => x.name))
    if (`${x.name} ${x.family} ${headingOf(x)}`.toLowerCase().includes(find))
      out.set(headingOf(x), [...(out.get(headingOf(x)) ?? []), x]);
  return [...out].sort(([a], [b]) => familyOrder(a, b));
};

/** Ticks every one of `ids` when not all are ticked, else unticks them, keeping the rest. */
const toggleAll = <T,>(value: T[], ids: T[]) =>
  ids.every((id) => value.includes(id))
    ? value.filter((id) => !ids.includes(id))
    : [...new Set([...value, ...ids])];

/** `Select All`, or `Select None` once all of `ids` are ticked. */
export function SelectAll<T>(props: {
  value: T[];
  ids: T[];
  /** Where the button stands for one group, its name. */
  of?: string;
  onChange: (value: T[]) => void;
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
 * groups under their headings, each over two or more ending in its own Select All, and a box
 * at each row's end.
 */
export function ManyPicker<T>(props: {
  label: string;
  groups: (q: string) => readonly (readonly [string, T[]])[];
  id: (item: T) => string;
  value: string[];
  onChange: (value: string[]) => void;
  empty: string;
  /** A row's text; its box follows. */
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
          toggle
          on={props.value.includes(props.id(item()))}
          onClick={() => props.onChange(toggleAll(props.value, [props.id(item())]))}
        >
          {props.children(item)}
        </Choice>
      )}
    </GroupedPicker>
  );
}
