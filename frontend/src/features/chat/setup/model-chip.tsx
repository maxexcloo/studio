import { createSignal, Show } from "solid-js";

import { useChatModels } from "../../../queries/models/assistant";
import { answered } from "../../../queries/models/models";
import { Segmented } from "../../../ui/buttons/segmented";
import { Select } from "../../../ui/fields/select";
import { PickerChip } from "../../../ui/pickers/picker-chip";
import { ChatModelList } from "../../models/chat-model-list";
import { type Preset, presetId } from "../../models/chat-presets";
import { thinkingOptions } from "../../models/thinking";
import { thinkingOf } from "./presets";

/** The chat's model chip, named by the preset the chat matches, with how hard the model thinks for a model that reasons. */
export function ChatModelChip(props: {
  model: string;
  disabled: boolean;
  onPick: (id: string) => void;
  useDefault?: { differs: boolean; reset: () => void };
  thinking: string;
  onThinking: (v: string) => void;
  /** The preset the chat matches. */
  preset?: Preset;
}) {
  const models = useChatModels();
  const current = () => answered(models).find((m) => m.id === props.model);
  // Hold the Thinking footer steady while a pick closes the popup so it never resizes mid-exit.
  const [frozen, setFrozen] = createSignal<string[] | undefined>(undefined, { ownedWrite: true });
  const levels = () => frozen() ?? current()?.thinking ?? [];
  const level = () => thinkingOf(props.model, props.thinking);
  const options = () => thinkingOptions(levels(), level(), current()?.thinkingInstead);
  return (
    <PickerChip
      label="Model"
      shrink
      ghost
      size="md"
      tall
      disabled={props.disabled}
      useDefault={props.useDefault}
      text={props.preset?.name ?? current()?.name ?? "Model"}
      footer={() =>
        levels().length ? (
          <div class="flex w-full items-center justify-between gap-3">
            <span class="text-sm">Thinking</span>
            {/* A row holds four; more are a list. */}
            <Show
              when={options().length <= 4}
              fallback={
                <Select
                  hideLabel
                  label="Thinking"
                  class="w-32"
                  value={level()}
                  onChange={props.onThinking}
                  options={options()}
                />
              }
            >
              <Segmented
                label="Thinking"
                value={level()}
                onChange={props.onThinking}
                options={options()}
              />
            </Show>
          </div>
        ) : undefined
      }
    >
      {(close) => {
        setFrozen(undefined);
        const leave = () => {
          setFrozen(current()?.thinking);
          close();
        };
        return (
          <ChatModelList
            model={props.preset ? presetId(props.preset) : props.model}
            onPick={(id) => {
              leave();
              props.onPick(id);
            }}
          />
        );
      }}
    </PickerChip>
  );
}
