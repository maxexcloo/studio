import { createSignal, untrack } from "solid-js";

import { byName } from "../../lib/sort";
import { type ChatModel, useChatFamily, useChatModels } from "../../queries/assistant";
import { offered } from "../../queries/models";
import { GroupedPicker } from "../../ui/grouped-picker";
import { familyOrder } from "../../ui/menu-items";
import { Choice, PickerChip } from "../../ui/picker-chip";
import { Segmented } from "../../ui/segmented";
import { chatPrefs } from "./current";
import { offeredPresets, type Preset, thinkingOf } from "./presets";

/** A chat's saved presets, the one it matches and what picking one does. */
type Presets = {
  presets: Preset[];
  preset?: Preset;
  onPreset: (p: Preset) => void;
};
type Row = { model: ChatModel; preset?: Preset };

/** Chat models to pick from: a search, a chat's presets, the current and recent models, then
 * families A–Z, Other and Cloud, each by name alone. */
export function ChatModelList(props: {
  model: string;
  onPick: (id: string) => void;
  presets?: Presets;
}) {
  const models = useChatModels(),
    family = useChatFamily();
  // Snapshot Recent on open so picking a model never jumps or grows the list while it closes.
  const opened = untrack(() => [props.model, ...chatPrefs.recent]);
  const groups = (q: string): (readonly [string, Row[]])[] => {
    // A model no administrator has reviewed lists only while it is the one chosen.
    const all = offered(models.data ?? [], props.model);
    const find = q.trim().toLowerCase();
    const presets = offeredPresets(props.presets?.presets, all).filter(({ preset, model }) =>
      `${preset.name} ${model.name}`.toLowerCase().includes(find),
    );
    const byId = new Map(all.map((m) => [m.id, m]));
    const recent = new Set(find ? [] : opened);
    // Recent repeats its models under their families, so each family stays whole.
    const recentList = [...recent].flatMap((id) => byId.get(id) ?? []).filter((m) => !m.member);
    const families = new Map<string, ChatModel[]>();
    for (const m of all.toSorted(byName))
      if (!m.member && `${m.name} ${family(m)}`.toLowerCase().includes(find))
        families.set(family(m), [...(families.get(family(m)) ?? []), m]);
    const rows = (list: ChatModel[]): Row[] => list.map((model) => ({ model }));
    return [
      ["Presets", presets] as const,
      ["Recent", rows(recentList)] as const,
      ...[...families]
        .sort(([a], [b]) => familyOrder(a, b))
        .map(([name, list]) => [name, rows(list)] as const),
    ].filter(([, list]) => list.length);
  };
  return (
    <GroupedPicker
      label="Search Models"
      groups={groups}
      id={(r) => (r.preset ? `preset:${r.preset.name}` : r.model.id)}
      loading={models.isPending}
      loadingLabel="Loading Models"
      empty={models.data?.length ? "No Matches" : "No Models"}
    >
      {(row) => (
        <Choice
          on={
            row().preset
              ? props.presets?.preset?.name === row().preset?.name
              : props.model === row().model.id
          }
          description={row().preset && row().model.name}
          hint={row().preset?.everyone && "Everyone"}
          onClick={() => {
            const { model, preset } = row();
            if (preset) props.presets?.onPreset(preset);
            else props.onPick(model.id);
          }}
        >
          <span class="block truncate">{row().preset?.name ?? row().model.name}</span>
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
  presets: Presets;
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
      text={props.presets.preset?.name ?? current()?.name ?? "Model"}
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
            model={props.model}
            onPick={(id) => {
              leave();
              props.onPick(id);
            }}
            presets={{
              presets: props.presets.presets,
              preset: props.presets.preset,
              onPreset: (p) => {
                leave();
                props.presets.onPreset(p);
              },
            }}
          />
        );
      }}
    </PickerChip>
  );
}
