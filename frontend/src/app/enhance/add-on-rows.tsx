import { For } from "solid-js";

import { Choice } from "../../ui/pickers/picker-chip";
import type { AddOn } from "./enhance";

/** Enhance's add-ons in a popup's list, each turned on and off by itself. */
export function AddOnRows(props: {
  addOns: AddOn[];
  on: string[];
  onChange: (on: string[]) => void;
}) {
  return (
    <For each={props.addOns} keyed={(a) => a.id}>
      {(a) => (
        <Choice
          toggle
          on={props.on.includes(a().id)}
          description={a().hint}
          onClick={() => {
            const id = a().id;
            props.onChange(
              props.on.includes(id) ? props.on.filter((o) => o !== id) : [...props.on, id],
            );
          }}
        >
          {a().name}
        </Choice>
      )}
    </For>
  );
}
