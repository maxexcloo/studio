import { For, Show } from "solid-js";

import type {
  DreamVersionedPolicy,
  StoreProvider,
  StoreWorkDefaults,
} from "../../../api/types.gen";
import {
  useAdmin,
  useAdminChange,
  useDreamPolicy,
  useSaveDreamPolicy,
  useSaveWorkDefaults,
} from "../../../queries/admin";
import { modelName, useModels, type Model } from "../../../queries/models";
import { hasPlugin, useMe, useStudioDefaults } from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Segmented } from "../../../ui/segmented";
import { Select } from "../../../ui/select";
import { Stepper } from "../../../ui/stepper";
import { SwitchRow } from "../../../ui/switch";
import { Row } from "../form";

const NONE = "unset";
const LENGTHS = [0, 5, 8, 10, 15].map((n) => ({
  value: String(n),
  label: n ? `${n} seconds` : "Auto",
}));
const COUNTS = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
  value: String(n),
  label: n ? String(n) : "Default",
}));
/** Choices for a count or length an account may leave to Studio's default (0). */
export const withStudioDefault = (options: { value: string; label: string }[]) =>
  options.map((o) => (o.value === "0" ? { ...o, label: "Studio Default" } : o));
export { COUNTS, LENGTHS };

/** A model picker over ids, showing their names; unset means `unset`, by default the first ready one. */
export function ModelSelect(props: {
  label: string;
  unset?: string;
  value: string;
  models: Model[];
  onChange: (id: string) => void;
}) {
  return (
    <Select
      class="w-56 max-md:w-44"
      label={props.label}
      value={props.value || NONE}
      options={[
        { value: NONE, label: props.unset ?? "Default (First Ready)" },
        ...props.models.map((m) => ({ value: m.id, label: m.name })),
      ]}
      onChange={(id) => props.onChange(id === NONE ? "" : id)}
    />
  );
}

/** Defaults: the models new work starts with, for everyone. */
export default function Defaults() {
  const work = useStudioDefaults();
  const models = useModels();
  const save = useSaveWorkDefaults();
  const set = (patch: Partial<StoreWorkDefaults>) => save.mutate({ ...work.data!, ...patch });
  const me = useMe();
  const of = (kind: string, edit = false) =>
    (models.data ?? []).filter(
      (m) => m.capabilities.kind === kind && (!edit || m.capabilities.edit),
    );
  const provider = (label: string, value: StoreProvider, onChange: (v: StoreProvider) => void) => (
    <Row label={label} stack>
      <Segmented<StoreProvider>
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
            <Row label="Model" stack>
              <ModelSelect
                label="Image Model"
                value={w().imageModel}
                models={of("image")}
                onChange={(imageModel) => set({ imageModel })}
              />
            </Row>
            <Row label="Count" hint="Images a run makes; Default makes one." stack>
              <Select
                class="w-40"
                label="Image Count"
                value={String(w().imageCount)}
                options={COUNTS}
                onChange={(v) => set({ imageCount: Number(v) })}
              />
            </Row>
            <Row label="Edit Model" hint="Edit, Recreate and masks use it." stack>
              <ModelSelect
                label="Edit Model"
                value={w().editModel}
                models={of("image", true)}
                onChange={(editModel) => set({ editModel })}
              />
            </Row>
          </Group>
          <Group title="Videos">
            <Row label="Model" stack>
              <ModelSelect
                label="Video Model"
                value={w().videoModel}
                models={of("video")}
                onChange={(videoModel) => set({ videoModel })}
              />
            </Row>
            <Row label="Clip Length" stack>
              <Select
                class="w-40"
                label="Clip Length"
                value={String(w().videoSeconds)}
                options={LENGTHS}
                onChange={(v) => set({ videoSeconds: Number(v) })}
              />
            </Row>
          </Group>
          <Show when={hasPlugin(me, "dream") && hasPlugin(me, "cloud")}>
            <Group title="Dream">
              {provider("Images", w().dreamImageProvider, (dreamImageProvider) =>
                set({ dreamImageProvider }),
              )}
              {provider("Videos", w().dreamVideoProvider, (dreamVideoProvider) =>
                set({ dreamVideoProvider }),
              )}
            </Group>
          </Show>
          <Group title="Text">
            <Row label="Model" hint="Chats, prompt writing and captions." stack>
              <ModelSelect
                label="Text Model"
                value={w().textModel}
                models={of("chat")}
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
    hint: "Most unseen images, and most unseen videos, anyone can pause Dream at.",
    max: 2000,
  },
];

/** Dream Policy: delays and limits for everyone's Dream. */
export function DreamPolicy() {
  const policy = useDreamPolicy();
  const save = useSaveDreamPolicy();
  // Number fields report their starting value as a change; only a different one saves.
  const set = (patch: Partial<DreamVersionedPolicy>) => {
    const now = policy.data!;
    if (Object.entries(patch).some(([k, v]) => now[k as keyof typeof now] !== v))
      save.mutate({ ...now, ...patch });
  };
  return (
    <Show when={policy.data}>
      {(p) => (
        <>
          <Group title="Account Overrides">
            <Row label="Dream" hint="Make new media from each account's taste." stack>
              <Segmented
                label="Dream"
                value={p().override || "account"}
                onChange={(v) => set({ override: v === "account" ? "" : v })}
                options={[
                  { value: "account", label: "Per Account" },
                  { value: "on", label: "On" },
                  { value: "off", label: "Off" },
                ]}
              />
            </Row>
          </Group>
          <Group title="Delays & Limits">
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
          <Group title="Ceiling">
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
