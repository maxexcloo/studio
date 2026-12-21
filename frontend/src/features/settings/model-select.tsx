import { Show } from "solid-js";

import type { MediaModel } from "../../queries/models";
import { PickerChip, UseDefault } from "../../ui/picker-chip";
import { Dot, ModelList } from "../composer/model-list";
import { modelLabel } from "../composer/profile";

/**
 * A model setting, picked as the composer picks its model. Unset, it shows `unset`, what the
 * setting falls back to; Use Default clears a chosen model.
 */
export function ModelSelect(props: {
  label: string;
  models: MediaModel[];
  value?: string;
  unset: string;
  disabled?: boolean;
  onChange: (id: string | undefined) => void;
}) {
  const current = () => props.models.find((m) => m.id === props.value);
  return (
    <PickerChip
      label={props.label}
      tall
      titled
      shrink
      disabled={props.disabled}
      actions={<UseDefault disabled={!props.value} onClick={() => props.onChange(undefined)} />}
      text={
        <span class="flex min-w-0 items-center gap-1.5">
          <Show when={current()}>{(m) => <Dot state={m().state} />}</Show>
          <span class="truncate">
            {current() ? modelLabel(current()!, props.models) : props.unset}
          </span>
        </span>
      }
    >
      {(close) => (
        <ModelList
          list={props.models}
          current={props.value}
          onPick={(m) => {
            props.onChange(m.id);
            close();
          }}
        />
      )}
    </PickerChip>
  );
}
