import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import { PickerHeading } from "../../ui/pickers/grouped-picker";
import { Choice } from "../../ui/pickers/picker-chip";
import type { AddOn, Level } from "./enhance";

/** Enhance in a popup's list: its level, one of several, and its add-ons, each on or off by itself. */
export function EnhanceRows(props: {
  levels: Level[];
  level: string;
  onLevel: (id: string) => void;
  addOns: AddOn[];
  on: string[];
  onAddOns: (on: string[]) => void;
  /** Beside the heading, such as Use Default. */
  action?: JSX.Element;
}) {
  return (
    <>
      <PickerHeading action={props.action}>Enhance Prompts</PickerHeading>
      <For each={props.levels} keyed={(l) => l.id}>
        {(l) => (
          <>
            <Show when={l().section}>
              {(section) => <PickerHeading>{section()}</PickerHeading>}
            </Show>
            <Choice
              on={props.level === l().id}
              description={l().hint}
              onClick={() => props.onLevel(l().id)}
            >
              {l().name}
            </Choice>
          </>
        )}
      </For>
      <Show when={props.levels.length}>
        <PickerHeading>Add-Ons</PickerHeading>
      </Show>
      <For each={props.addOns} keyed={(a) => a.id}>
        {(a) => (
          <Choice
            toggle
            on={props.on.includes(a().id)}
            description={a().hint}
            onClick={() => {
              const id = a().id;
              props.onAddOns(
                props.on.includes(id) ? props.on.filter((o) => o !== id) : [...props.on, id],
              );
            }}
          >
            {a().name}
          </Choice>
        )}
      </For>
    </>
  );
}
