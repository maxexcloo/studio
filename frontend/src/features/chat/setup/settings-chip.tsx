import { SlidersHorizontal } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { StoreChatPreset } from "../../../api/types.gen";
import { AddOnRows } from "../../../app/enhance/add-on-rows";
import { FOLLOW_GUIDES, followsGuides, GUIDES } from "../../../app/enhance/enhance";
import { usePreferences } from "../../../queries/account/settings";
import { closeThen } from "../../../queries/client/client";
import { askText } from "../../../ui/dialogs/dialogs";
import { Icon } from "../../../ui/marks/icon";
import { PickerHeading } from "../../../ui/pickers/grouped-picker";
import { CHOICES, Choice, PickerChip, UseDefault } from "../../../ui/pickers/picker-chip";
import type { Preset } from "../../models/chat-presets";
import { PresetForm } from "./preset-form";
import type { Setup } from "./presets";

/** How far the pictures in one request differ from one another. */
const VARIETY = [
  { value: "low", label: "Low", description: "Close variations of one idea." },
  { value: "", label: "Medium", description: "A distinct prompt for each." },
  { value: "high", label: "High", description: "Different subjects & looks." },
];

/**
 * The chat's own settings beside its model: the Standing Instructions every reply follows, which
 * the assistant also saves as the person sets them, the Variety of the pictures it asks for, how their
 * prompts are enhanced, and presets: saved setups to start from, made from the chat's own.
 */
export function ChatSettingsChip(props: {
  instructions: string;
  onInstructions: (v: string) => void;
  variety: string;
  onVariety: (v: string) => void;
  /** The chat's own Enhance add-ons, unset while it follows the account's. */
  addOns?: string[];
  onAddOns: (v?: string[]) => void;
  presets: Preset[];
  preset?: Preset;
  onPreset: (p: Preset) => void;
  /** What Save as Preset saves. */
  setup: Setup;
  onSavePreset: (preset: StoreChatPreset, everyone: boolean) => Promise<unknown>;
}) {
  // Each opening of Save as Preset starts afresh; it stays mounted while closing.
  const [saves, setSaves] = createSignal(0);
  const [saving, setSaving] = createSignal(false);
  const preferences = usePreferences();
  const follows = (addOns?: string[]) => followsGuides(addOns ?? preferences.data?.enhanceAddOns);
  const differs = () => follows(props.addOns) !== follows();
  return (
    <>
      <PickerChip
        label="Chat Settings"
        icon={<Icon of={SlidersHorizontal} />}
        size="md"
        panel
        narrow
        active={!!props.instructions || !!props.variety || differs()}
      >
        {(close) => (
          <div class={CHOICES}>
            <Show when={props.presets.length}>
              <div role="group" aria-label="Presets" class="mb-1 border-b border-separator pb-1">
                <PickerHeading>Presets</PickerHeading>
                <For each={props.presets} keyed={(p) => p.name}>
                  {(p) => (
                    <Choice
                      on={props.preset?.name === p().name}
                      hint={p().everyone && "Everyone"}
                      onClick={() => {
                        const { onPreset } = props,
                          preset = p();
                        closeThen(close, () => onPreset(preset));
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
            <div
              role="group"
              aria-label="Enhance Prompts"
              class="mt-1 border-t border-separator pt-1"
            >
              <PickerHeading
                action={<UseDefault disabled={!differs()} onClick={() => props.onAddOns()} />}
              >
                Enhance Prompts
              </PickerHeading>
              <AddOnRows
                addOns={[FOLLOW_GUIDES]}
                on={follows(props.addOns) ? [GUIDES] : []}
                onChange={(on) => props.onAddOns(on)}
              />
            </div>
            <div role="group" aria-label="Variety" class="mt-1 border-t border-separator pt-1">
              <PickerHeading>Variety</PickerHeading>
              <For each={VARIETY}>
                {(v) => (
                  <Choice
                    on={props.variety === v.value}
                    description={v.description}
                    onClick={() => {
                      const { onVariety } = props;
                      closeThen(close, () => onVariety(v.value));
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
                  setSaves((n) => n + 1);
                  setSaving(true);
                }}
              >
                Save as Preset…
              </Choice>
            </div>
          </div>
        )}
      </PickerChip>
      <Show when={saves()} keyed>
        {(_run) => (
          <PresetForm
            title="Save as Preset"
            hint="Adds this chat's model and settings to the model picker; a preset with the same name is replaced."
            preset={{ name: "", ...props.setup }}
            offers
            open={saving()}
            onDone={() => setSaving(false)}
            onSave={(preset, everyone) => props.onSavePreset(preset, everyone)}
          />
        )}
      </Show>
    </>
  );
}
