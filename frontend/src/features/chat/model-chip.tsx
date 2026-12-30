import { createSignal } from "solid-js";

import type { ChatConversation } from "../../api/types.gen";
import { ready } from "../../queries/client/client";
import { useChatModels, useTextModel } from "../../queries/models/assistant";
import { answered, unanswered } from "../../queries/models/models";
import { Segmented } from "../../ui/buttons/segmented";
import { PickerChip } from "../../ui/pickers/picker-chip";
import { ChatModelList } from "../models/chat-model-list";
import { type Preset, presetId, thinkingOf } from "../models/chat-presets";

/** The model a chat answers on: its own, a new one's as picked for it alone, else the account's text model, else the first listed. Where that is a preset, `model` is its model and `preset` its ID, which a new chat starts as. It is empty until the models are read, and while Radiance isn't answering for a model only it lists: another never stands in then. */
export function useChatModel(
  conversation: () => ChatConversation | undefined,
  picked?: () => string | undefined,
) {
  const models = useChatModels();
  const text = useTextModel();
  const known = () => ready(models) ?? [];
  const listed = (id?: string) => (id ? known().find((m) => m.id === id) : undefined);
  const chosen = () => {
    const own = conversation()?.model || picked?.();
    if (!text.isSuccess || unanswered(models)) return listed(own || ready(text));
    return (
      listed(conversation()?.model) ??
      listed(picked?.()) ??
      listed(text.data) ??
      known().find((m) => !m.member && !m.preset)
    );
  };
  const model = () => chosen()?.preset?.model ?? chosen()?.id ?? "";
  const preset = () => (chosen()?.preset ? chosen()?.id : undefined);
  const readsImages = () => !!chosen()?.images;
  const readsDocuments = () => !!chosen()?.documents;
  return { known, model, preset, readsImages, readsDocuments };
}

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
