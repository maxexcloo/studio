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
import { DefaultRows } from "./default-rows";
import { Placed } from "./plugins";

const DRAFT_MODES: Array<{ value: StoreDraftMode; label: string; description: string }> = [
  { value: "off", label: "Off", description: "Bulk runs use full size." },
  {
    value: "upscale",
    label: "Upscale Liked",
    description: "1K drafts, upscale when liked.",
  },
  {
    value: "remake",
    label: "Native Remake",
    description: "1K drafts, remake at full size.",
  },
];

/** Models: what this account's new work starts with, over Studio's in Administration › Generation. */
export default function Models() {
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  const draftMode = (): StoreDraftMode => preferences.data?.draftBulkImages ?? "off";
  return (
    <Group>
      <DefaultRows
        account
        value={preferences.data ?? {}}
        onChange={(patch) => savePreferences.mutate(patch)}
      />
      <Row
        label="Draft Bulk Images"
        hint="Runs multi-image batches at ~1K and upgrades the ones you like."
        stack
        onDefault={
          draftMode() !== "off"
            ? () => savePreferences.mutate({ draftBulkImages: "off" })
            : undefined
        }
      >
        <Select
          hideLabel
          label="Draft Bulk Images"
          value={draftMode()}
          options={DRAFT_MODES}
          onChange={(v) => savePreferences.mutate({ draftBulkImages: v as StoreDraftMode })}
        />
      </Row>
    </Group>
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
  return <Placed section="dream" groupOf={() => ""} />;
}

/** Administration › Generation: what everyone's new work starts with until they choose their own, then how Studio runs, retries and pauses it. */
export function Generation() {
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
      }}
    />
  );
}
