import { Pencil, Trash2 } from "lucide";
import { createSignal, Show } from "solid-js";

import { MAX_CHAT_INSTRUCTIONS, type StoreChatPreset } from "../../../api/types.gen";
import {
  CHAT_OFF,
  chatAddOns,
  OFF,
  sameAddOns,
  useEnhanceChoices,
} from "../../../app/enhance/enhance";
import { EnhanceFields } from "../../../app/enhance/enhance-fields";
import { sortedBy } from "../../../lib/lists/sort";
import { usePreferences, useSavePreferences } from "../../../queries/account/settings";
import { ready } from "../../../queries/client/client";
import { useChatModels } from "../../../queries/models/assistant";
import { Button } from "../../../ui/buttons/button";
import { taken } from "../../../ui/dialogs/dialogs";
import { Select } from "../../../ui/fields/select";
import { Slider } from "../../../ui/fields/slider";
import { TextArea } from "../../../ui/fields/text-field";
import { EachOpening } from "../../../ui/layers/opening";
import { Icon } from "../../../ui/marks/icon";
import { undoable } from "../../../ui/notices/undo";
import { Group, Preview, RecordRow } from "../../../ui/rows/group";
import { Row } from "../../../ui/rows/row";
import { PresetForm } from "../../chat/setup/preset-form";
import { mergePresets, withPreset } from "../../chat/setup/presets";
import {
  useDeleteSharedPreset,
  useSaveSharedPreset,
  useSharedPresets,
} from "../../chat/setup/queries";
import { useChatModelLists } from "../../models/chat-model-options";
import type { Preset } from "../../models/chat-presets";
import { ModelSelect } from "../../models/model-select";
import { thinkingOptions } from "../../models/thinking";

const LEVELS = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];
/** Medium is a chat's Variety until it is changed, which is saved as none. */
const VARIETY = LEVELS.map((l) => (l.value === "medium" ? { ...l, value: "" } : l));

/** Settings › Chat's presets: the account's own to create and change, and everyone's, which it only uses. */
export function OwnPresets() {
  const preferences = usePreferences();
  const save = useSavePreferences();
  const everyones = useSharedPresets();
  const saveShared = useSaveSharedPreset();
  const own = () => preferences.data?.chatPresets ?? [];
  const shared = () => ready(everyones) ?? [];
  const all = () => mergePresets(own(), shared());
  return (
    <Presets
      creates
      offers
      presets={all()}
      names={own()}
      sharedNames={shared()}
      onSave={(preset, saved, everyone) =>
        everyone
          ? saveShared.mutate({ preset })
          : save.mutate({ chatPresets: withPreset(own(), preset, saved) })
      }
      onDelete={(name) =>
        void save.mutate({ chatPresets: own().filter((p) => p.name !== name) }).catch(() => {})
      }
    />
  );
}

/** Administration › Chat's presets, which every account's chats may start from. */
export function EveryonesPresets() {
  const presets = useSharedPresets();
  const save = useSaveSharedPreset();
  const remove = useDeleteSharedPreset();
  const list = () => ready(presets) ?? [];
  return (
    <Presets
      creates
      presets={list()}
      names={list()}
      onSave={(preset, saved) => save.mutate({ preset, saved })}
      onDelete={(name) => {
        const preset = list().find((p) => p.name === name)!;
        void remove.mutate(name).then(
          () => undoable(`Deleted ${name}`, () => void save.mutate({ preset }).catch(() => {})),
          () => {},
        );
      }}
    />
  );
}

function Presets(props: {
  presets: Preset[];
  /** Those a preset saved here shares its names with. */
  names: StoreChatPreset[];
  /** Server-wide presets to check for name clashes when offering a new preset to everyone. */
  sharedNames?: StoreChatPreset[];
  creates?: boolean;
  offers?: boolean;
  onSave: (preset: StoreChatPreset, saved?: string, everyone?: boolean) => Promise<unknown>;
  onDelete: (name: string) => void;
}) {
  const models = useChatModels();
  const [editing, setEditing] = createSignal<{ saved?: StoreChatPreset }>();
  return (
    <>
      <Group title="Chat Presets">
        <Preview
          items={sortedBy(props.presets, (p) => p.name)}
          empty="No Presets"
          action={
            props.creates ? (
              <Button size="sm" variant="secondary" onClick={() => setEditing({})}>
                New Preset
              </Button>
            ) : undefined
          }
        >
          {(preset) => (
            <RecordRow
              name={preset.name}
              flags={[preset.everyone && "Everyone", preset.uncensored && "Uncensored"]}
              meta={ready(models)?.find((m) => m.id === preset.model)?.name}
              menu={
                preset.everyone
                  ? undefined
                  : [
                      {
                        label: "Edit",
                        icon: <Icon of={Pencil} />,
                        onSelect: () => setEditing({ saved: preset }),
                      },
                      {
                        label: "Delete",
                        icon: <Icon of={Trash2} />,
                        danger: true,
                        divider: true,
                        onSelect: () => props.onDelete(preset.name),
                      },
                    ]
              }
            />
          )}
        </Preview>
      </Group>
      <EachOpening of={editing()} onClose={() => setEditing(undefined)}>
        {({ saved }, opening) => (
          <PresetForm
            title={saved ? "Edit Preset" : "New Preset"}
            preset={saved ?? { name: "", model: "" }}
            offers={props.offers && !saved}
            refuse={(name, everyone) =>
              taken(everyone ? (props.sharedNames ?? props.names) : props.names, saved?.name)(name)
            }
            open={opening.open}
            onDone={opening.onClose}
            onSave={(preset, everyone) => props.onSave(preset, saved?.name, everyone)}
          >
            {(preset, set) => <SetupFields preset={preset} onChange={set} />}
          </PresetForm>
        )}
      </EachOpening>
    </>
  );
}

/** An optional setting of how freely the model writes; unset, the model keeps its own. */
const Sampling = (props: {
  label: string;
  hint: string;
  min: number;
  max: number;
  value?: number;
  onChange: (v: number | undefined) => void;
}) => (
  <Slider
    class="py-2.5"
    label={props.label}
    hint={props.hint}
    min={props.min}
    max={props.max}
    step={0.05}
    value={props.value ?? 1}
    format={(v) => (props.value === undefined ? "Default" : String(v))}
    onChange={(v) => props.onChange(Number(v.toFixed(2)))}
    onDefault={props.value === undefined ? undefined : () => props.onChange(undefined)}
  />
);

/** What a preset sets up in a chat, but its MCP servers, which are saved from a chat. */
function SetupFields(props: {
  preset: StoreChatPreset;
  onChange: (patch: Partial<StoreChatPreset>) => void;
}) {
  const lists = useChatModelLists();
  const models = useChatModels();
  const preferences = usePreferences();
  const enhance = useEnhanceChoices();
  const addOnsDefault = () => chatAddOns(undefined, preferences.data?.enhanceAddOns);
  const addOns = () => props.preset.enhanceAddOns ?? addOnsDefault();
  const writers = () => [...lists.local(), ...lists.cloud()];
  const model = () => ready(models)?.find((m) => m.id === props.preset.model);
  const levels = () => model()?.thinking ?? [];
  return (
    <>
      <TextArea
        label="Instructions"
        rows={4}
        maxLength={MAX_CHAT_INSTRUCTIONS}
        value={props.preset.instructions ?? ""}
        onChange={(instructions) => props.onChange({ instructions })}
        class="max-h-64"
      />
      <Group>
        <Row label="Model" stack>
          <ModelSelect
            label="Model"
            models={writers()}
            value={props.preset.model || undefined}
            unset="Choose…"
            onChange={(model) => props.onChange({ model: model ?? "" })}
          />
        </Row>
        <Row
          label="Fallback Model"
          hint="Takes over with these settings when the model fails or refuses."
          stack
        >
          <ModelSelect
            label="Fallback Model"
            models={writers().filter((m) => m.id !== props.preset.model)}
            value={props.preset.fallbackModel || undefined}
            unset="None"
            onChange={(fallbackModel) => props.onChange({ fallbackModel })}
          />
        </Row>
        <Show when={levels().length}>
          <Row
            label="Thinking"
            hint={
              props.preset.model.startsWith("cloud/")
                ? "Default is Low in chats, off in Studio's own writing. Extra High and Max often pass the 45 seconds that writing gets."
                : undefined
            }
            stack
          >
            <Select
              hideLabel
              label="Thinking"
              value={props.preset.thinking ?? ""}
              options={[
                { value: "", label: "Default" },
                ...thinkingOptions(levels(), props.preset.thinking ?? "", model()?.thinkingInstead),
              ]}
              onChange={(thinking) => props.onChange({ thinking })}
            />
          </Row>
        </Show>
        <EnhanceFields
          hint="Rewrites a chat's prompts together before they run."
          levels={enhance.levels(CHAT_OFF)}
          level={enhance.known(props.preset.enhance || OFF)}
          onLevel={(id) => props.onChange({ enhance: id === OFF ? undefined : id })}
          onLevelDefault={
            props.preset.enhance ? () => props.onChange({ enhance: undefined }) : undefined
          }
          addOns={enhance.addOns()}
          on={addOns()}
          onAddOns={(enhanceAddOns) => props.onChange({ enhanceAddOns })}
          onAddOnsDefault={
            sameAddOns(addOns(), addOnsDefault())
              ? undefined
              : () => props.onChange({ enhanceAddOns: undefined })
          }
        />
        <Row label="Variety" stack>
          <Select
            hideLabel
            label="Variety"
            value={props.preset.variety ?? ""}
            options={VARIETY}
            onChange={(variety) => props.onChange({ variety })}
          />
        </Row>
        <Sampling
          label="Temperature"
          hint="Lower is steadier, higher more surprising."
          min={0}
          max={2}
          value={props.preset.temperature}
          onChange={(temperature) => props.onChange({ temperature })}
        />
        <Sampling
          label="Top P"
          hint="Lower keeps to the likeliest words."
          min={0.05}
          max={1}
          value={props.preset.topP}
          onChange={(topP) => props.onChange({ topP })}
        />
      </Group>
    </>
  );
}
