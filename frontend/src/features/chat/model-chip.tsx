import { createSignal, untrack } from "solid-js";

import type { ChatConversation } from "../../api/types.gen";
import { byName } from "../../lib/sort";
import {
  type ChatModel,
  useChatFamily,
  useChatModels,
  useTextModel,
} from "../../queries/assistant";
import { offered } from "../../queries/models";
import { usePreferences } from "../../queries/settings";
import { GroupedPicker } from "../../ui/grouped-picker";
import { familyOrder } from "../../ui/menu-items";
import { Choice, PickerChip } from "../../ui/picker-chip";
import { Segmented } from "../../ui/segmented";
import { chatPrefs } from "./current";
import { type Preset, presetId, presetSubtitle, thinkingOf } from "./presets";

/** The model a chat answers on: its own, else the account's last picked (this browser's until it loads), else Studio's text model, else the first listed. Where that is a preset, `model` is its model and `preset` its ID, which a new chat starts as. */
export function useChatModel(conversation: () => ChatConversation | undefined) {
  const models = useChatModels();
  const text = useTextModel();
  const prefs = usePreferences();
  const listed = (id?: string) => (id ? models.data.find((m) => m.id === id) : undefined);
  const chosen = () =>
    listed(conversation()?.model) ??
    listed(prefs.data?.chatModel) ??
    listed(chatPrefs.model) ??
    listed(text.data) ??
    models.data.find((m) => !m.member && !m.preset);
  const model = () => chosen()?.preset?.model ?? chosen()?.id ?? "";
  const preset = () => (chosen()?.preset ? chosen()?.id : undefined);
  const readsImages = () => !!chosen()?.images;
  const readsDocuments = () => !!chosen()?.documents;
  return { models, model, preset, readsImages, readsDocuments };
}

/** Chat models to pick from: a search, the current and recent models, then families A–Z, Other and
 * Cloud, each by name with its presets among them. Picking a preset gives its ID. */
export function ChatModelList(props: { model: string; onPick: (id: string) => void }) {
  const models = useChatModels(),
    family = useChatFamily();
  // Snapshot Recent on open so picking a model never jumps or grows the list while it closes.
  const opened = untrack(() => [props.model, ...chatPrefs.recent]);
  const groups = (q: string): (readonly [string, ChatModel[]])[] => {
    // A model no administrator has reviewed lists only while it is the one chosen.
    const all = offered(models.data ?? [], props.model);
    const find = q.trim().toLowerCase();
    const byId = new Map(all.map((m) => [m.id, m]));
    const recent = new Set(find ? [] : opened);
    // Recent repeats its models under their families, so each family stays whole; a preset lists once.
    const recentList = [...recent]
      .flatMap((id) => byId.get(id) ?? [])
      .filter((m) => !m.member && !m.preset);
    const families = new Map<string, ChatModel[]>();
    for (const m of all.toSorted(byName))
      if (
        !m.member &&
        `${m.name} ${m.preset?.name ?? ""} ${family(m)}`.toLowerCase().includes(find)
      )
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
        <Choice
          on={props.model === m().id}
          description={presetSubtitle(m().name, m().preset?.name)}
          hint={m().preset?.everyone && "Everyone"}
          onClick={() => props.onPick(m().id)}
        >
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
  const current = () => models.data?.find((m) => m.id === props.model);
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
