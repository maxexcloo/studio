import { Show } from "solid-js";

import type { MediaModel } from "../../queries/models";
import { PickerChip } from "../../ui/picker-chip";
import { Dot, ModelList } from "../composer/model-list";
import { modelLabel } from "../composer/profile";

/**
 * A model setting, picked as the composer picks its model. Unset, it shows `unset`, what the
 * setting falls back to; Use Default clears a chosen model. In a row it is a select's size.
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
    // Inset as the selects beside it: the name 12 px in, ▾ 8 px from the end.
    <div data-slot="select" class="flex min-w-0 [&>button]:ps-3 [&>button]:pe-2">
      <PickerChip
        label={props.label}
        tall
        fill
        size="md"
        disabled={props.disabled}
        useDefault={{ differs: !!props.value, reset: () => props.onChange(undefined) }}
        text={
          <span class="flex min-w-0 items-center gap-1.5">
            <Show when={current()}>{(m) => <Dot state={m().state} />}</Show>
            <span class="truncate">
              {current() ? modelLabel(current()!, props.models) : props.value || props.unset}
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
    </div>
  );
}
