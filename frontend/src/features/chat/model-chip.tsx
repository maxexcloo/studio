import { Show } from "solid-js";

import { type ChatModel, useChatModels } from "../../queries/chat";
import { GroupedPicker } from "../../ui/grouped-picker";
import { Choice, PickerChip } from "../../ui/picker-chip";
import { Segmented } from "../../ui/segmented";
import { chatPrefs } from "./current";

/** Chat models to pick from: a search, the current and recent ones, then Local and
 * Cloud, each by name. */
export function ChatModelList(props: { model: string; onPick: (id: string) => void }) {
  const models = useChatModels();
  const groups = (q: string) => {
    const all = models.data ?? [];
    const find = q.trim().toLowerCase();
    const out = { Recent: [], Local: [], Cloud: [] } as Record<string, ChatModel[]>;
    const byId = new Map(all.map((m) => [m.id, m]));
    const recent = new Set(find ? [] : [props.model, ...chatPrefs.recent]);
    // Recent repeats its models in Local or Cloud, so each list stays whole.
    for (const id of recent) {
      const m = byId.get(id);
      if (m && !m.member) out.Recent!.push(m);
    }
    for (const m of all.toSorted((a, b) => a.name.localeCompare(b.name)))
      if (!m.member && m.name.toLowerCase().includes(find))
        out[m.cloud ? "Cloud" : "Local"]!.push(m);
    return Object.entries(out).filter(([, list]) => list.length);
  };
  return (
    <GroupedPicker
      label="Search Models"
      groups={groups}
      id={(m) => m.id}
      loading={models.isPending}
      loadingLabel="Loading Models"
      empty={models.data?.length ? "No models match." : "No models yet."}
    >
      {(m) => (
        <Choice on={props.model === m().id} onClick={() => props.onPick(m().id)}>
          <span class="block truncate">{m().name}</span>
        </Choice>
      )}
    </GroupedPicker>
  );
}

type Thinking = "off" | "low" | "medium" | "high";
const THINKING: { value: Thinking; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

/** The chat's model chip, with how hard the model thinks for a model that reasons. */
export function ChatModelChip(props: {
  model: string;
  disabled: boolean;
  onPick: (id: string) => void;
  thinking: string;
  onThinking: (v: Thinking) => void;
}) {
  const models = useChatModels();
  const current = () => models.data?.find((m) => m.id === props.model);
  return (
    <PickerChip
      label="Model"
      shrink
      tall
      disabled={props.disabled}
      text={current()?.name ?? "Model"}
      footer={
        <Show when={current()?.reasoning}>
          <div class="flex items-center justify-between gap-3">
            <span class="text-sm">Thinking</span>
            <Segmented
              label="Thinking"
              value={props.thinking as Thinking}
              onChange={props.onThinking}
              options={THINKING}
            />
          </div>
        </Show>
      }
    >
      {(close) => (
        <ChatModelList
          model={props.model}
          onPick={(id) => {
            props.onPick(id);
            close();
          }}
        />
      )}
    </PickerChip>
  );
}
