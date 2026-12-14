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
import { modelName, useModels } from "../../../queries/models";
import {
  hasPlugin,
  isAdmin,
  useMe,
  usePreferences,
  useSavePreferences,
  useStudioDefaults,
} from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Segmented } from "../../../ui/segmented";
import { Stepper } from "../../../ui/stepper";
import { SwitchRow } from "../../../ui/switch";
import { byName, Row } from "../form";
import { DefaultRows, DefaultsGroup } from "./default-rows";

/** Defaults: what new work starts with, yours over Studio's, and for administrators Studio's for everyone. */
export default function Defaults() {
  const me = useMe();
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  return (
    <>
      <DefaultsGroup
        title="Yours"
        value={preferences.data ?? {}}
        onChange={(patch) => savePreferences.mutate(patch)}
      />
      <Show when={isAdmin(me)}>
        <StudioDefaults />
      </Show>
    </>
  );
}

function StudioDefaults() {
  const me = useMe();
  const work = useStudioDefaults();
  const save = useSaveWorkDefaults();
  const set = (patch: Partial<StoreWorkDefaults>) => save.mutate({ ...work.data!, ...patch });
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
          <Group title="Studio" hint="What everyone starts with until they choose their own.">
            <DefaultRows value={w()} onChange={set} />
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
        </>
      )}
    </Show>
  );
}

const POLICY: { key: keyof DreamVersionedPolicy; label: string; hint: string; max: number }[] = [
  { key: "imageLimit", label: "Images a Day", hint: "Each person's daily image limit.", max: 500 },
  {
    key: "imageIdleMinutes",
    label: "Images After Idle",
    hint: "Minutes the queue is idle before Dream makes images.",
    max: 240,
  },
  {
    key: "unseenLimit",
    label: "Pause After Unreviewed",
    hint: "Most unseen images, and most unseen videos, anyone can pause Dream at.",
    max: 2000,
  },
  {
    key: "imageSwitchMinutes",
    label: "Switch Theme After",
    hint: "Minutes on one theme before Dream moves on.",
    max: 240,
  },
  { key: "videoLimit", label: "Videos a Day", hint: "Each person's daily video limit.", max: 100 },
  {
    key: "videoIdleMinutes",
    label: "Videos After Idle",
    hint: "Minutes the queue is idle before Dream makes videos.",
    max: 480,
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
          <Group title="Ceiling">
            <SwitchRow
              label="Hard Ceiling"
              hint="Never pass the daily limits, even when someone asks for more."
              checked={p().hardCeiling}
              onChange={(hardCeiling) => set({ hardCeiling })}
            />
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
      <For each={byName(models.data, (m) => modelName(models.data, m.id))}>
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
