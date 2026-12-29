import { Show } from "solid-js";

import type { StoreDraftMode, StoreWorkDefaults } from "../../../api/types.gen";
import { useSaveWorkDefaults } from "../../../queries/admin";
import {
  hasPlugin,
  useDeployment,
  useMe,
  usePreferences,
  useSavePreferences,
  useStudioDefaults,
} from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Select } from "../../../ui/select";
import { EveryonesPresets } from "./chat-presets";
import { DefaultRows, UncensoredGroup } from "./default-rows";
import { DreamEstimate } from "./dream-estimate";
import { Placed } from "./plugins";

const DRAFT_MINS: Array<{ value: string; label: string; description: string }> = [
  { value: "0", label: "Off", description: "Runs use full size." },
  { value: "10", label: "10 Images", description: "Draft 10+ image runs at ~1K." },
  { value: "20", label: "20 Images", description: "Draft 20+ image runs at ~1K." },
  { value: "40", label: "40 Images", description: "Draft 40+ image runs at ~1K." },
  { value: "80", label: "80 Images", description: "Draft 80+ image runs at ~1K." },
];

const DRAFT_UPGRADES: Array<{ value: StoreDraftMode; label: string; description: string }> = [
  { value: "off", label: "Off", description: "Liked drafts stay at ~1K." },
  { value: "upscale", label: "Upscale Liked", description: "Upscale liked drafts." },
  { value: "remake", label: "Native Remake", description: "Remake drafts at full size." },
];

/** Models: what this account's new work starts with, over Studio's in Administration › Generation. */
export default function Models() {
  const me = useMe();
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  const draftMin = () => preferences.data?.draftBulkMin ?? 0;
  const draftUpgrade = (): StoreDraftMode => preferences.data?.draftBulkImages ?? "off";
  return (
    <>
      <Group>
        <DefaultRows
          account
          own
          value={preferences.data ?? {}}
          onChange={(patch) => savePreferences.mutate(patch)}
          afterImages={
            <>
              <Row
                label="Images Bulk Draft"
                hint="Runs batches this big at ~1K."
                stack
                onDefault={
                  draftMin() > 0 ? () => savePreferences.mutate({ draftBulkMin: 0 }) : undefined
                }
              >
                <Select
                  hideLabel
                  label="Images Bulk Draft"
                  value={String(draftMin())}
                  options={DRAFT_MINS}
                  onChange={(v) => savePreferences.mutate({ draftBulkMin: Number(v) })}
                />
              </Row>
              <Show when={draftMin() > 0}>
                <Row
                  label="Images Bulk Draft Upgrade"
                  hint="How a liked bulk draft is upgraded to higher resolution."
                  stack
                  onDefault={
                    draftUpgrade() !== "off"
                      ? () => savePreferences.mutate({ draftBulkImages: "off" })
                      : undefined
                  }
                >
                  <Select
                    hideLabel
                    label="Images Bulk Draft Upgrade"
                    value={draftUpgrade()}
                    options={DRAFT_UPGRADES}
                    onChange={(v) =>
                      savePreferences.mutate({ draftBulkImages: v as StoreDraftMode })
                    }
                  />
                </Row>
              </Show>
            </>
          }
        />
      </Group>
      <Show when={me.data?.access.features?.uncensoredModels}>
        <UncensoredGroup
          account
          own
          value={preferences.data ?? {}}
          onChange={(patch) => savePreferences.mutate(patch)}
        />
      </Show>
    </>
  );
}

/** Administration › Assistant: the text and vision models that write and look for Studio itself, and the presets everyone's chats may start from. */
export function Assistant() {
  const me = useMe();
  const deployment = useDeployment();
  const offers = () => hasPlugin(me, "chat") && deployment.isSuccess && !deployment.data.singleUser;
  return (
    <Placed
      section="assistant"
      groupOf={() => ""}
      own={offers() ? { "Chat Presets": () => <EveryonesPresets /> } : undefined}
    />
  );
}

/** Administration › Dream: how Dream makes cards for everyone, while it runs. */
export function StudioDream() {
  return (
    <Placed
      section="dream"
      groupOf={() => ""}
      hint={(s, value) =>
        s.key === "plugins.dream.window" ? (
          <DreamEstimate hours={value as string | undefined} hint={s.description} />
        ) : undefined
      }
    />
  );
}

/** Administration › Generation: what everyone's new work starts with until they choose their own, then how Studio runs, retries and pauses it. */
export function Generation() {
  const me = useMe();
  const work = useStudioDefaults();
  const save = useSaveWorkDefaults();
  const set = (patch: Partial<StoreWorkDefaults>) => save.mutate({ ...work.data!, ...patch });
  return (
    <Placed
      section="generation"
      groupOf={() => "Activity"}
      own={{
        "New Work": () => (
          <Show when={work.data}>
            {(w) => (
              <Group title="New Work">
                <DefaultRows value={w()} onChange={set} />
              </Group>
            )}
          </Show>
        ),
        ...(me.data?.access.features?.uncensoredModels && {
          Uncensored: () => (
            <Show when={work.data}>{(w) => <UncensoredGroup value={w()} onChange={set} />}</Show>
          ),
        }),
      }}
    />
  );
}
