import type { JSX } from "@solidjs/web";
import { For } from "solid-js";

import { Chip } from "./chips";
import { Labelled } from "./group";
import { type FamilyItem, ManyPicker } from "./many-picker";
import { PickerChip } from "./picker-chip";

/** Chosen names as removable chips, then what adds more. */
export function NameChips(props: {
  label: string;
  value: string[];
  name: (v: string) => string;
  onChange: (v: string[]) => void;
  children: JSX.Element;
}) {
  return (
    <Labelled label={props.label}>
      <div class="flex flex-wrap items-center gap-2">
        <For each={props.value}>
          {(v) => (
            <Chip
              removeLabel={`Remove ${props.name(v)}`}
              onRemove={() => props.onChange(props.value.filter((x) => x !== v))}
            >
              {props.name(v)}
            </Chip>
          )}
        </For>
        {props.children}
      </div>
    </Labelled>
  );
}

/** Models, LoRAs or characters by name: those chosen, and a searchable list that ticks them. */
export const NamePicker = (props: {
  label: string;
  value: string[];
  name: (v: string) => string;
  groups: (q: string) => (readonly [string, FamilyItem[]])[];
  onChange: (v: string[]) => void;
}) => (
  <NameChips label={props.label} value={props.value} name={props.name} onChange={props.onChange}>
    <PickerChip label={props.label} tall text={props.value.length ? "Choose" : "Any"}>
      {() => (
        <ManyPicker
          label={`Search ${props.label}`}
          groups={props.groups}
          id={(x) => x.id}
          value={props.value}
          onChange={props.onChange}
          empty="No Matches"
        >
          {(x) => <span class="block truncate">{x().name}</span>}
        </ManyPicker>
      )}
    </PickerChip>
  </NameChips>
);
