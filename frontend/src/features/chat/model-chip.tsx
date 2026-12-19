import { Search } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { type ChatModel, useChatModels } from "../../queries/chat";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { pickerKeys } from "../../ui/picker-keys";
import { Segmented } from "../../ui/segmented";
import { TextField } from "../../ui/text-field";
import { Chip, Choice } from "../composer/chip";
import { chatPrefs } from "./current";

/** Chat models to pick from: a search, the current and recent ones, then Local and Cloud, each by name. */
export function ChatModelList(props: { model: string; onPick: (id: string) => void }) {
  const models = useChatModels();
  const [q, setQ] = createSignal("");
  const groups = createMemo(() => {
    const all = models.data ?? [];
    const find = q().trim().toLowerCase();
    const out = new Map<string, ChatModel[]>();
    const add = (group: string, m: ChatModel) => {
      const list = out.get(group);
      if (list) list.push(m);
      else out.set(group, [m]);
    };
    const byId = new Map(all.map((m) => [m.id, m]));
    const recent = new Set(find ? [] : [props.model, ...chatPrefs.recent]);
    for (const id of recent) if (byId.has(id)) add("Recent", byId.get(id)!);
    for (const m of all.toSorted((a, b) => a.name.localeCompare(b.name)))
      if (!m.member && !recent.has(m.id) && `${m.name} ${m.provider}`.toLowerCase().includes(find))
        add(m.cloud ? "Cloud" : "Local", m);
    return [...out];
  });
  return (
    <div {...pickerKeys}>
      <TextField
        label="Search Models"
        hideLabel
        value={q()}
        onChange={setQ}
        placeholder="Search Models"
        icon={<Icon of={Search} />}
        inputmode="search"
      />
      <For
        each={groups()}
        keyed={([group]) => group}
        fallback={<Empty compact>No models match.</Empty>}
      >
        {(group) => (
          <div>
            <p class="px-3 pt-2 pb-1 text-xs text-muted">{group()[0]}</p>
            <For each={group()[1]} keyed={(m) => m.id}>
              {(m) => (
                <Choice on={props.model === m().id} onClick={() => props.onPick(m().id)}>
                  <span class="block truncate">{m().name}</span>
                </Choice>
              )}
            </For>
          </div>
        )}
      </For>
    </div>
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
    <Chip
      label="Model"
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
    </Chip>
  );
}
