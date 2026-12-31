import { createSignal } from "solid-js";

import { useChatModels } from "../../../queries/models/assistant";
import { answered } from "../../../queries/models/models";
import { Segmented } from "../../../ui/buttons/segmented";
import { PickerChip } from "../../../ui/pickers/picker-chip";
import { ChatModelList } from "../../models/chat-model-list";
import { type Preset, presetId } from "../../models/chat-presets";
import { thinkingOf } from "./presets";

type Thinking = "off" | "low" | "medium" | "high";
const THINKING: { value: Thinking; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

/** The chat's model chip, named by the preset the chat matches, with how hard the model thinks for a model that reasons. */
export function ChatModelChip(props: {
  model: string;
  disabled: boolean;
  onPick: (id: string) => void;
  thinking: string;
  onThinking: (v: Thinking) => void;
  /** The preset the chat matches. */
  preset?: Preset;
}) {
  const models = useChatModels();
  const current = () => answered(models).find((m) => m.id === props.model);
  // Hold the Thinking footer steady while a pick closes the popup so it never resizes mid-exit.
  const [frozen, setFrozen] = createSignal<boolean | undefined>(undefined, { ownedWrite: true });
  const reasoning = () => frozen() ?? !!current()?.reasoning;
  return (
    <PickerChip
      label="Model"
      shrink
      ghost
      size="md"
      tall
      disabled={props.disabled}
      text={props.preset?.name ?? current()?.name ?? "Model"}
      footer={() =>
        reasoning() ? (
          <div class="flex w-full items-center justify-between gap-3">
            <span class="text-sm">Thinking</span>
            <Segmented
              label="Thinking"
              value={thinkingOf(props.model, props.thinking) as Thinking}
              onChange={props.onThinking}
              options={THINKING}
            />
          </div>
        ) : undefined
      }
    >
      {(close) => {
        setFrozen(undefined);
        const leave = () => {
          setFrozen(!!current()?.reasoning);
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
