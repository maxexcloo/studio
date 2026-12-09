import { For, Show } from "solid-js";
import type { DreamVersionedPolicy, StoreBackend, StoreWorkDefaults } from "studio-web/types";

import {
  useAdmin,
  useAdminChange,
  useDreamPolicy,
  useSaveDreamPolicy,
  useSaveWorkDefaults,
} from "../../../queries/admin";
import { modelName, useModels, type Model } from "../../../queries/models";
import { useWorkDefaults } from "../../../queries/settings";
import { Segmented } from "../../../ui/segmented";
import { Select } from "../../../ui/select";
import { Stepper } from "../../../ui/stepper";
import { SwitchRow } from "../../../ui/switch";
import { Group, Row } from "../form";

/** Text models aren't Radiance's; Studio's chat setting names them. */
const TEXT_MODELS = ["qwen3-32b", "gemma-3-27b", "gpt-oss-20b"];

/** A model picker over ids, showing their names. */
function ModelSelect(props: {
  label: string;
  value: string;
  models: Model[];
  all: Model[];
  onChange: (id: string) => void;
}) {
  const name = (id: string) => modelName(props.all, id);
  return (
    <Select
      class="w-48"
      label={props.label}
      value={name(props.value)}
      options={props.models.map((m) => name(m.id))}
      onChange={(n) => props.onChange(props.models.find((m) => name(m.id) === n)!.id)}
    />
  );
}

/** Defaults: the models new work starts with, for everyone. */
export default function Defaults() {
  const work = useWorkDefaults();
  const models = useModels();
  const save = useSaveWorkDefaults();
  const set = (patch: Partial<StoreWorkDefaults>) => save.mutate({ ...work.data!, ...patch });
  const of = (kind: string, edit = false) =>
    (models.data ?? []).filter(
      (m) => m.capabilities.kind === kind && (!edit || m.capabilities.edit),
    );
  const backend = (label: string, value: StoreBackend, onChange: (v: StoreBackend) => void) => (
    <Row label={label}>
      <Segmented<StoreBackend>
        label={label}
        value={value}
        onChange={onChange}
        options={[
          { value: "radiance", label: "Radiance" },
          { value: "cloud", label: "Cloud" },
        ]}
      />
    </Row>
  );
  return (
    <Show when={work.data}>
      {(w) => (
        <>
          <Group title="Images">
            <Row label="Default">
              <ModelSelect
                label="Default image model"
                value={w().imageModel}
                models={of("image")}
                all={models.data ?? []}
                onChange={(imageModel) => set({ imageModel })}
              />
            </Row>
            <Row label="Edit Model" hint="Edit, Recreate and masks use it.">
              <ModelSelect
                label="Edit model"
                value={w().editModel}
                models={of("image", true)}
                all={models.data ?? []}
                onChange={(editModel) => set({ editModel })}
              />
            </Row>
          </Group>
          <Group title="Videos">
            <Row label="Model">
              <ModelSelect
                label="Video model"
                value={w().videoModel}
                models={of("video")}
                all={models.data ?? []}
                onChange={(videoModel) => set({ videoModel })}
              />
            </Row>
            <Row label="Clip Length" hint="Seconds">
              <Stepper
                label="Clip length in seconds"
                value={w().videoSeconds}
                min={2}
                max={10}
                onChange={(videoSeconds) => set({ videoSeconds })}
              />
            </Row>
          </Group>
          <Group title="Dream">
            {backend("Images", w().dreamImageBackend, (dreamImageBackend) =>
              set({ dreamImageBackend }),
            )}
            {backend("Videos", w().dreamVideoBackend, (dreamVideoBackend) =>
              set({ dreamVideoBackend }),
            )}
          </Group>
          <Group title="Text">
            <Row label="Model" hint="Chats, prompt writing and captions.">
              <Select
                class="w-48"
                label="Text model"
                value={w().textModel}
                options={TEXT_MODELS}
                onChange={(textModel) => set({ textModel })}
              />
            </Row>
          </Group>
        </>
      )}
    </Show>
  );
}

const POLICY: { key: keyof DreamVersionedPolicy; label: string; hint: string; max: number }[] = [
  {
    key: "imageIdleMinutes",
    label: "Images After Idle",
    hint: "Minutes the queue is idle before Dream makes images.",
    max: 240,
  },
  {
    key: "imageSwitchMinutes",
    label: "Switch Theme After",
    hint: "Minutes on one theme before Dream moves on.",
    max: 240,
  },
  { key: "imageLimit", label: "Images a Day", hint: "Each person's daily image limit.", max: 500 },
  {
    key: "videoIdleMinutes",
    label: "Videos After Idle",
    hint: "Minutes the queue is idle before Dream makes videos.",
    max: 480,
  },
  { key: "videoLimit", label: "Videos a Day", hint: "Each person's daily video limit.", max: 100 },
  {
    key: "unseenLimit",
    label: "Pause After Unreviewed",
    hint: "Dream pauses once this many wait for review.",
    max: 500,
  },
];

/** Dream Policy: delays and limits for everyone's Dream. */
export function DreamPolicy() {
  const policy = useDreamPolicy();
  const save = useSaveDreamPolicy();
  const set = (patch: Partial<DreamVersionedPolicy>) => save.mutate({ ...policy.data!, ...patch });
  return (
    <Show when={policy.data}>
      {(p) => (
        <>
          <Group title="Delays and Limits">
            <For each={POLICY}>
              {(f) => (
                <Row label={f.label} hint={f.hint}>
                  <Stepper
                    label={f.label}
                    value={p()[f.key] as number}
                    min={0}
                    max={f.max}
                    onChange={(v) => set({ [f.key]: v })}
                  />
                </Row>
              )}
            </For>
          </Group>
          <Group
            title="Ceiling"
            hint={p().override ? `Overrides: ${p().override}` : "No account overrides."}
          >
            <SwitchRow
              label="Hard Ceiling"
              hint="Never pass the daily limits, even when someone asks for more."
              checked={p().hardCeiling}
              onChange={(hardCeiling) => set({ hardCeiling })}
            />
          </Group>
        </>
      )}
    </Show>
  );
}

/** Model Policy: which local models may run uncensored prompts. */
export function ModelPolicy() {
  const admin = useAdmin();
  const models = useModels();
  const change = useAdminChange();
  return (
    <Group
      title="Uncensored Models"
      hint="People who turn on Uncensored in Account see only these models' uncensored use."
    >
      <For each={models.data}>
        {(m) => (
          <SwitchRow
            label={modelName(models.data, m.id)}
            hint={m.familyName}
            checked={!admin.data?.restrictedModels?.includes(m.id)}
            onChange={(uncensored) => change.mutate({ op: "policy", model: m.id, uncensored })}
          />
        )}
      </For>
    </Group>
  );
}
