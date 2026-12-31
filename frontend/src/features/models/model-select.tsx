import { Show } from "solid-js";

import { closeThen } from "../../queries/client/client";
import { useModelName, type MediaModel } from "../../queries/models/models";
import { SPEEDS } from "../../ui/menus/menu-items";
import { PickerChip } from "../../ui/pickers/picker-chip";
import { Dot, ModelList } from "./model-list";
import { modelLabel } from "./profile";

/**
 * A model setting, picked as the composer picks its model. Unset, it shows `unset`, what the
 * setting falls back to; Use Default clears a chosen model. In a row it is a select's size.
 */
export function ModelSelect(props: {
  label: string;
  models: MediaModel[];
  /** Fast and Quality, where the setting may name one in place of a model. */
  classes?: MediaModel[];
  value?: string;
  unset: string;
  disabled?: boolean;
  onChange: (id: string | undefined) => void;
}) {
  const modelName = useModelName();
  const current = () =>
    [...(props.classes ?? []), ...props.models].find((m) => m.id === props.value);
  return (
    <div data-slot="select" class="flex min-w-0">
      <PickerChip
        label={props.label}
        tall
        select
        size="md"
        disabled={props.disabled}
        useDefault={{ differs: !!props.value, reset: () => props.onChange(undefined) }}
        text={
          <span class="flex min-w-0 items-center gap-1.5">
            <Show when={current()}>{(m) => <Dot state={m().state} />}</Show>
            <span class="truncate">
              {current()
                ? modelLabel(current()!, props.models)
                : (props.value && (SPEEDS[props.value] ?? modelName(props.value))) || props.unset}
            </span>
          </span>
        }
      >
        {(close) => (
          <ModelList
            list={props.models}
            classes={props.classes}
            current={props.value}
            onPick={(m) => {
              const { onChange } = props;
              closeThen(close, () => onChange(m.id));
            }}
          />
        )}
      </PickerChip>
    </div>
  );
}
