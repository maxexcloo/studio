import { Bot } from "lucide";
import { createEffect, onCleanup, Show } from "solid-js";

import { persisted } from "../../lib/persisted";
import { useChatModels } from "../../queries/chat";
import { useAssistantModel } from "../../queries/composer";
import { Icon } from "../../ui/icon";
import { PickerChip, UseDefault } from "../../ui/picker-chip";
import { ChatModelList } from "../chat/model-chip";
import { setWriter } from "./trail";

// No model picked follows Studio's text model.
const [prefs, savePrefs] = persisted("iterate", { writer: "" });
let mounted = 0;

/** Picks the chat model that rewrites a change, and hands it to the trail; mounted only while Chat runs. */
export function WriterChip() {
  const models = useChatModels();
  const standard = useAssistantModel();
  const listed = (id: string) =>
    models.isSuccess ? models.data.find((m) => m.id === id) : undefined;
  // A model picked earlier that is no longer listed gives way to Studio's.
  const picked = () => (models.isSuccess && !listed(prefs.writer) ? "" : prefs.writer);
  const model = () => picked() || standard();
  mounted++;
  createEffect(model, setWriter);
  onCleanup(() => {
    if (--mounted === 0) setWriter("");
  });
  return (
    <PickerChip
      label="Writing Model"
      titled
      shrink
      icon={<Icon of={Bot} />}
      text={listed(model())?.name ?? "Model"}
      actions={
        <Show when={picked()}>
          <UseDefault onClick={() => savePrefs({ writer: "" })} />
        </Show>
      }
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
