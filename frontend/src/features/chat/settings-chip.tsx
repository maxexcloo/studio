import { SlidersHorizontal } from "lucide";
import { For, Show } from "solid-js";

import type { StoreChatPreset } from "../../api/types.gen";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { CHOICES, Choice, PickerChip } from "../../ui/picker-chip";

/** How far the pictures in one request differ from one another. */
const VARIETY = [
  { value: "low", label: "Low", description: "Close variations of one idea." },
  { value: "", label: "Medium", description: "A distinct prompt for each." },
  { value: "high", label: "High", description: "Different subjects & looks." },
];

/**
 * The chat's own settings beside its model: the Standing Instructions every reply follows, which
 * the assistant also saves as the person sets them, the Variety of the pictures it asks for, and
 * presets: saved setups to start from, made from the chat's own.
 */
export function ChatSettingsChip(props: {
  instructions: string;
  onInstructions: (v: string) => void;
  variety: string;
  onVariety: (v: string) => void;
  presets: StoreChatPreset[];
  onPreset: (p: StoreChatPreset) => void;
  onSavePreset: (name: string) => void;
}) {
  return (
    <PickerChip
      label="Chat Settings"
      icon={<Icon of={SlidersHorizontal} />}
      size="md"
      panel
      narrow
      active={!!props.instructions || !!props.variety}
    >
      {(close) => (
        <div class={CHOICES}>
          <Show when={props.presets.length}>
            <div role="group" aria-label="Presets" class="mb-1 border-b border-separator pb-1">
              <p class="px-3 pt-2 pb-1 text-xs font-medium text-muted">Presets</p>
              <For each={props.presets} keyed={(p) => p.name}>
                {(p) => (
                  <Choice
                    onClick={() => {
                      props.onPreset(p());
                      close();
                    }}
                  >
                    {p().name}
                  </Choice>
                )}
              </For>
            </div>
          </Show>
          <Choice
            description={props.instructions.split("\n").join(" · ") || "None"}
            onClick={() => {
              close();
              askText({
                title: "Standing Instructions",
                label: "Instructions",
                action: "Save",
                initial: props.instructions,
                long: true,
                optional: true,
                hint: "Every reply in this chat follows them.",
                run: props.onInstructions,
              });
            }}
          >
            Standing Instructions…
          </Choice>
          <div role="group" aria-label="Variety" class="mt-1 border-t border-separator pt-1">
            <p class="px-3 pt-2 pb-1 text-xs font-medium text-muted">Variety</p>
            <For each={VARIETY}>
              {(v) => (
                <Choice
                  on={props.variety === v.value}
                  description={v.description}
                  onClick={() => {
                    props.onVariety(v.value);
                    close();
                  }}
                >
                  {v.label}
                </Choice>
              )}
            </For>
          </div>
          <div class="mt-1 border-t border-separator pt-1">
            <Choice
              onClick={() => {
                close();
                askText({
                  title: "Save as Preset",
                  label: "Name",
                  action: "Save",
                  placeholder: "Storyboard Helper",
                  maxLength: 60,
                  hint: "Saves this chat's model and settings; a preset with the same name is replaced.",
                  run: (name) => props.onSavePreset(name.trim()),
                });
              }}
            >
              Save as Preset…
            </Choice>
          </div>
        </div>
      )}
    </PickerChip>
  );
}
