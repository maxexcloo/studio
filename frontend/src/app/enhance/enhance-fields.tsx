import { For } from "solid-js";

import { Checkbox } from "../../ui/fields/checkbox";
import { Select } from "../../ui/fields/select";
import { Row } from "../../ui/rows/row";
import type { AddOn, Level } from "./enhance";

/** Enhance as a page's setting rows: its level and its add-ons, each with its own Use Default. */
export function EnhanceFields(props: {
  hint: string;
  levels: Level[];
  level: string;
  onLevel: (id: string) => void;
  /** Given while the level differs from its default. */
  onLevelDefault?: () => void;
  addOns: AddOn[];
  on: string[];
  onAddOns: (on: string[]) => void;
  /** Given while the add-ons differ from their default. */
  onAddOnsDefault?: () => void;
}) {
  return (
    <>
      <Row label="Enhance Prompts" hint={props.hint} stack onDefault={props.onLevelDefault}>
        <Select
          hideLabel
          label="Enhance Prompts"
          value={props.level}
          options={props.levels.map((l) => ({
            value: l.id,
            label: l.name,
            description: l.hint,
            section: l.section,
          }))}
          onChange={(id) => props.onLevel(id)}
        />
      </Row>
      <Row
        label="Enhance Add-Ons"
        hint="Extras applied on top of Enhance Prompts."
        stack
        onDefault={props.onAddOnsDefault}
      >
        <div class="flex flex-col">
          <For each={props.addOns} keyed={(a) => a.id}>
            {(a) => (
              <Checkbox
                label={a().name}
                checked={props.on.includes(a().id)}
                onChange={(on) =>
                  props.onAddOns(
                    on ? [...props.on, a().id] : props.on.filter((id) => id !== a().id),
                  )
                }
              />
            )}
          </For>
        </div>
      </Row>
    </>
  );
}
