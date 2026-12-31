import { SlidersHorizontal } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { StoreChatPreset } from "../../../api/types.gen";
import {
  CHAT_OFF,
  chatAddOns,
  GUIDES,
  OFF,
  sameAddOns,
  useEnhanceChoices,
} from "../../../app/enhance/enhance";
import { EnhanceRows } from "../../../app/enhance/enhance-rows";
import { useMe, usePreferences } from "../../../queries/account/settings";
import { closeThen } from "../../../queries/client/client";
import { askText } from "../../../ui/dialogs/dialogs";
import { EachOpening } from "../../../ui/layers/opening";
import { Icon } from "../../../ui/marks/icon";
import { PickerHeading } from "../../../ui/pickers/grouped-picker";
import { CHOICES, Choice, PickerChip, UseDefault } from "../../../ui/pickers/picker-chip";
import type { Preset } from "../../models/chat-presets";
import { PresetForm } from "./preset-form";
import type { Enhance, Setup } from "./presets";

/** How far the pictures in one request differ from one another. */
const VARIETY = [
  { value: "low", label: "Low", description: "Close variations of one idea." },
  { value: "", label: "Medium", description: "A distinct prompt for each." },
  { value: "high", label: "High", description: "Different subjects & looks." },
];

/** Enhance for the chat, the composer's rows with Use Default. Without the prompt assistant only Follow Guides applies. */
function ChatEnhance(props: {
  value: Enhance;
  onChange: (v: Enhance) => void;
  addOnsDefault: string[];
  differs: boolean;
}) {
  const me = useMe();
  const choices = useEnhanceChoices();
  const writes = () => !!me.data?.access.features?.promptAssistant;
  return (
    <EnhanceRows
      action={
        <UseDefault disabled={!props.differs} onClick={() => props.onChange({ enhance: "" })} />
      }
      levels={writes() ? choices.levels(CHAT_OFF) : []}
      level={choices.known(props.value.enhance || OFF)}
      onLevel={(id) => props.onChange({ ...props.value, enhance: id === OFF ? "" : id })}
      addOns={choices.addOns().filter((a) => writes() || a.id === GUIDES)}
      on={props.value.enhanceAddOns ?? props.addOnsDefault}
      onAddOns={(enhanceAddOns) => props.onChange({ ...props.value, enhanceAddOns })}
    />
  );
}

/**
 * The chat's own settings beside its model: the Standing Instructions every reply follows, which
 * the assistant also saves as the person sets them, the Variety of the pictures it asks for, how their
 * prompts are enhanced, and presets: saved setups to start from, made from the chat's own. It also says
 * how much of the chat its model still has room for.
 */
export function ChatSettingsChip(props: {
  instructions: string;
  onInstructions: (v: string) => void;
  variety: string;
  onVariety: (v: string) => void;
  enhance: Enhance;
  onEnhance: (v: Enhance) => void;
  presets: Preset[];
  preset?: Preset;
  onPreset: (p: Preset) => void;
  /** What Save as Preset saves. */
  setup: Setup;
  onSavePreset: (preset: StoreChatPreset, everyone: boolean) => Promise<unknown>;
  /** The percent of its model's context the chat leaves free, where it's known. */
  room?: number;
  /** What the model is told of the messages that no longer fit it. */
  summary?: string;
  onSummary: () => void;
}) {
  /** Save as Preset's opening, a new one each time. */
  const [saving, setSaving] = createSignal<object>();
  const preferences = usePreferences();
  const addOnsDefault = () => chatAddOns(undefined, preferences.data?.enhanceAddOns);
  const differs = () =>
    !!props.enhance.enhance ||
    !sameAddOns(props.enhance.enhanceAddOns ?? addOnsDefault(), addOnsDefault());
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
              <ChatEnhance
                value={props.enhance}
                onChange={props.onEnhance}
                addOnsDefault={addOnsDefault()}
                differs={differs()}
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
            <Show when={props.room !== undefined || props.summary}>
              <div role="group" aria-label="Room" class="mt-1 border-t border-separator pt-1">
                <Show when={props.room !== undefined}>
                  <div class="flex min-h-9 items-center gap-3 px-3 py-2 text-sm">
                    <span class="min-w-0 flex-1">
                      Room Left
                      <span class="block text-xs text-muted">
                        {props.room
                          ? "Until earlier messages are shortened"
                          : `Earlier messages are ${props.summary ? "summarised" : "shortened"}`}
                      </span>
                    </span>
                    <span class="shrink-0 text-xs text-muted tabular-nums">{props.room}%</span>
                  </div>
                </Show>
                <Show when={props.summary}>
                  {(summary) => (
                    <Choice
                      description={summary().split("\n").join(" · ")}
                      onClick={() => {
                        const { onSummary } = props;
                        closeThen(close, onSummary);
                      }}
                    >
                      Summary of Earlier Messages…
                    </Choice>
                  )}
                </Show>
              </div>
            </Show>
            <div class="mt-1 border-t border-separator pt-1">
              <Choice
                onClick={() => {
                  close();
                  setSaving({});
                }}
              >
                Save as Preset…
              </Choice>
            </div>
          </div>
        )}
      </PickerChip>
      <EachOpening of={saving()} onClose={() => setSaving(undefined)}>
        {(_saving, opening) => (
          <PresetForm
            title="Save as Preset"
            hint="Adds this chat's model and settings to the model picker; a preset with the same name is replaced."
            preset={{ name: "", ...props.setup }}
            offers
            open={opening.open}
            onDone={opening.onClose}
            onSave={(preset, everyone) => props.onSavePreset(preset, everyone)}
          />
        )}
      </EachOpening>
    </>
  );
}
