import { SlidersHorizontal } from "lucide";
import { For } from "solid-js";

import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { CHOICES, Choice, PickerChip } from "../../ui/picker-chip";

/** How far the pictures in one request differ from one another. */
const VARIETY = [
  { value: "low", label: "Low", description: "Close variations of one idea" },
  { value: "", label: "Medium", description: "A distinct prompt for each" },
  { value: "high", label: "High", description: "Different subjects, settings & looks" },
];

/**
 * The chat's own settings beside its model: the Standing Instructions every reply follows, which
 * the assistant also saves as the person sets them, and the Variety of the pictures it asks for.
 */
export function ChatSettingsChip(props: {
  instructions: string;
  onInstructions: (v: string) => void;
  variety: string;
  onVariety: (v: string) => void;
}) {
  return (
    <PickerChip
      label="Chat Settings"
      icon={<Icon of={SlidersHorizontal} />}
      text="Settings"
      panel
      narrow
      active={!!props.instructions || !!props.variety}
    >
      {(close) => (
        <div class={CHOICES}>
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
                hint: "Every reply in this chat follows them. Studio adds what you ask to keep for the whole chat.",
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
        </div>
      )}
    </PickerChip>
  );
}
