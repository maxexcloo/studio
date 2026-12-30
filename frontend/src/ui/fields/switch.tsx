import { Switch as KSwitch } from "@kobalte/core/switch";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

import { UseDefault } from "../rows/row";

export function SwitchRow(props: {
  label: string;
  hint?: JSX.Element;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  /** Given while the switch differs from its default, `Use Default` beside it puts it back. */
  onDefault?: () => void;
}) {
  return (
    <KSwitch
      checked={props.checked}
      onChange={props.onChange}
      disabled={props.disabled}
      class="switch w-full py-2.5"
    >
      <KSwitch.Input />
      <div class="switch__content w-full justify-between">
        <div class="min-w-0">
          <KSwitch.Label data-slot="label" class="block text-base font-normal md:text-sm">
            {props.label}
          </KSwitch.Label>
          <Show when={props.hint}>
            <KSwitch.Description class="text-xs font-normal text-muted">
              {props.hint}
            </KSwitch.Description>
          </Show>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <UseDefault onDefault={props.onDefault} />
          <KSwitch.Control class="switch__control">
            <KSwitch.Thumb class="switch__thumb" />
          </KSwitch.Control>
        </div>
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
      class="switch min-h-11 shrink-0 justify-center"
    >
      <KSwitch.Input aria-label={props.label} />
      <KSwitch.Control class="switch__control">
        <KSwitch.Thumb class="switch__thumb" />
      </KSwitch.Control>
    </KSwitch>
  );
}
