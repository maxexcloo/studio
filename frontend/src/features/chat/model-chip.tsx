import { Show } from "solid-js";

import { byName } from "../../lib/sort";
import { type ChatModel, useChatFamily, useChatModels } from "../../queries/chat";
import { offered } from "../../queries/models";
import { GroupedPicker } from "../../ui/grouped-picker";
import { familyOrder } from "../../ui/menu-items";
import { Choice, PickerChip } from "../../ui/picker-chip";
import { Segmented } from "../../ui/segmented";
import { chatPrefs } from "./current";

/** Chat models to pick from: a search, the current and recent ones, then families A–Z, Other and
 * Cloud, each by name alone. */
export function ChatModelList(props: { model: string; onPick: (id: string) => void }) {
  const models = useChatModels(),
    family = useChatFamily();
  const groups = (q: string) => {
    // A model no administrator has reviewed lists only while it is the one chosen.
    const all = offered(models.data ?? [], props.model);
    const find = q.trim().toLowerCase();
    const byId = new Map(all.map((m) => [m.id, m]));
    const recent = new Set(find ? [] : [props.model, ...chatPrefs.recent]);
    // Recent repeats its models under their families, so each family stays whole.
    const recentList = [...recent].flatMap((id) => byId.get(id) ?? []).filter((m) => !m.member);
    const families = new Map<string, ChatModel[]>();
    for (const m of all.toSorted(byName))
      if (!m.member && `${m.name} ${family(m)}`.toLowerCase().includes(find))
        families.set(family(m), [...(families.get(family(m)) ?? []), m]);
    return [
      ["Recent", recentList] as const,
      ...[...families].sort(([a], [b]) => familyOrder(a, b)),
    ].filter(([, list]) => list.length);
  };
  return (
    <GroupedPicker
      label="Search Models"
      groups={groups}
      id={(m) => m.id}
      loading={models.isPending}
      loadingLabel="Loading Models"
      empty={models.data?.length ? "No Matches" : "No Models"}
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
      ghost
      size="md"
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
