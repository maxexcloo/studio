import { Bot } from "lucide";
import { createEffect, onCleanup } from "solid-js";

import { persisted } from "../../../lib/saved/persisted";
import { useChatModels } from "../../../queries/assistant";
import { useAssistantModel } from "../../../queries/composer";
import { unanswered } from "../../../queries/models";
import { Icon } from "../../../ui/marks/icon";
import { PickerChip } from "../../../ui/pickers/picker-chip";
import { ChatModelList } from "../../models/chat-model-list";
import { setWriter } from "./trail";

// No model picked follows Studio's text model.
const [prefs, savePrefs] = persisted("iterate", { writer: "" });
let mounted = 0;

/**
 * Picks the chat model that rewrites a change, and hands it to the trail. `bare` shows its icon alone.
 */
export function WriterChip(props: { bare?: boolean }) {
  const models = useChatModels();
  const standard = useAssistantModel();
  const listed = (id: string) =>
    models.isSuccess ? models.data.find((m) => m.id === id) : undefined;
  // A model picked earlier that is no longer listed gives way to Studio's, unless Radiance isn't
  // answering, when it may only be out of reach.
  const picked = () =>
    models.isSuccess && !unanswered(models) && !listed(prefs.writer) ? "" : prefs.writer;
  const model = () => picked() || standard();
  mounted++;
  createEffect(model, (id) => void setWriter(id));
  onCleanup(() => {
    if (--mounted === 0) setWriter("");
  });
  return (
    <PickerChip
      label="Writing Model"
      shrink
      tall
      icon={<Icon of={Bot} />}
      text={props.bare ? undefined : (listed(model())?.name ?? "Model")}
      useDefault={{ differs: !!picked(), reset: () => savePrefs({ writer: "" }) }}
    >
      {(close) => (
        <ChatModelList
          model={model()}
          onPick={(id) => {
            savePrefs({ writer: id });
            close();
          }}
        />
      )}
    </PickerChip>
  );
}
