import { Switch as KSwitch } from "@kobalte/core/switch";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

import { dataTrue } from "./state";

export function SwitchRow(props: {
  label: string;
  hint?: JSX.Element;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <KSwitch
      checked={props.checked}
      onChange={props.onChange}
      disabled={props.disabled}
      data-selected={dataTrue(props.checked)}
      class="switch w-full py-2.5"
    >
      <KSwitch.Input />
      <div class="switch__content w-full justify-between">
        <div class="min-w-0">
          <KSwitch.Label data-slot="label" class="block text-[15px] font-normal md:text-sm">
            {props.label}
          </KSwitch.Label>
          <Show when={props.hint}>
            <KSwitch.Description class="description text-xs text-muted">
              {props.hint}
            </KSwitch.Description>
          </Show>
        </div>
        <KSwitch.Control class="switch__control">
          <KSwitch.Thumb class="switch__thumb" />
        </KSwitch.Control>
      </div>
    </KSwitch>
  );
}

/** Just the switch, for a row that carries its own label; `label` is its accessible name. */
export function Switch(props: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <KSwitch
      checked={props.checked}
      onChange={props.onChange}
      disabled={props.disabled}
      data-selected={dataTrue(props.checked)}
      class="switch min-h-11 shrink-0 items-center"
    >
      <KSwitch.Input aria-label={props.label} />
      <KSwitch.Control class="switch__control">
        <KSwitch.Thumb class="switch__thumb" />
      </KSwitch.Control>
    </KSwitch>
  );
}
