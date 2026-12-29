import { Show } from "solid-js";

import type { StoreDraftMode } from "../../../api/types.gen";
import { useSaveWorkDefaults } from "../../../queries/admin";
import {
  useMe,
  usePreferences,
  useSavePreferences,
  useStudioDefaults,
} from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Select } from "../../../ui/select";
import { TextLink } from "../../../ui/text-link";
import { EveryonesPresets } from "./chat-presets";
import { AccountRows, ImageCountRow, VideoLengthRow } from "./default-rows";
import { DreamEstimate } from "./dream-estimate";
import { AssistantNow, Placed } from "./plugins";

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

/** Models: what this account's new work starts with, over Studio's in Administration › Models. */
export default function Models() {
  const me = useMe();
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  const draftMin = () => preferences.data?.draftBulkMin ?? 0;
  const draftUpgrade = (): StoreDraftMode => preferences.data?.draftBulkImages ?? "off";
  return (
    <>
      <Group>
        <AccountRows
          own
          uncensored={!!me.data?.access.features?.uncensoredModels}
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
    </>
  );
}

/** Administration › Models: Studio's model for each role, A–Z, which a person's own under Settings › Models goes before, then what its background work uses now. */
export const Roles = () => (
  <Placed section="models" trail={{ "Default Models": () => <AssistantNow /> }} />
);

/** Administration › Chat: the presets everyone's chats may start from. */
export const StudioChat = () => <EveryonesPresets />;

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
      trail={{
        "": () => (
          <Row label="Models" hint="Dream makes cards on the models with Use in Dream on.">
            <TextLink href="/administration/models">Models</TextLink>
          </Row>
        ),
      }}
    />
  );
}

/** Administration › Generation: how much everyone's new work makes until they choose their own, then how Studio runs, retries and pauses it. */
export function Generation() {
  const work = useStudioDefaults();
  const save = useSaveWorkDefaults();
  const set = (patch: { imageCount?: number; videoSeconds?: number }) =>
    save.mutate({
      imageCount: work.data!.imageCount,
      videoSeconds: work.data!.videoSeconds,
      ...patch,
    });
  return (
    <Placed
      section="generation"
      groupOf={() => "Activity"}
      own={{
        "New Work": () => (
          <Show when={work.data}>
            {(w) => (
              <Group title="New Work">
                <ImageCountRow value={w()} onChange={set} />
                <VideoLengthRow value={w()} onChange={set} />
              </Group>
            )}
          </Show>
        ),
      }}
    />
  );
}
