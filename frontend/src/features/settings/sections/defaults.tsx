import { useNavigate } from "@solidjs/router";
import { For, Show } from "solid-js";

import {
  MAX_CHAT_INSTRUCTIONS,
  type StoreProvider,
  type StoreWorkDefaults,
} from "../../../api/types.gen";
import { follow } from "../../../lib/link";
import { sortedBy } from "../../../lib/sort";
import { useAdmin, useAdminChange, useSaveWorkDefaults } from "../../../queries/admin";
import { modelName, useModels } from "../../../queries/models";
import {
  hasPlugin,
  useMe,
  usePreferences,
  useSavePreferences,
  useStudioDefaults,
} from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { askText } from "../../../ui/dialogs";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Segmented } from "../../../ui/segmented";
import { SwitchRow } from "../../../ui/switch";
import { DefaultRows, DefaultsGroup } from "./default-rows";

/** Defaults: what new work starts with for this account, overriding Studio's defaults. */
export default function Defaults() {
  const navigate = useNavigate();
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
      <Group>
        <Row label="Models" hint="Default models are set in Models.">
          <Button
            as="a"
            href="/settings/models"
            onClick={(e: MouseEvent) =>
              follow(e, () => navigate("/settings/models", { replace: true }))
            }
            variant="secondary"
            size="sm"
          >
            Open
          </Button>
        </Row>
      </Group>
      <Show when={hasPlugin(me, "chat")}>
        <Group title="Chat">
          <Row
            label="Chat Instructions"
            hint={preferences.data?.chatInstructions?.split("\n")[0] || "New chats follow these."}
          >
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                askText({
                  title: "Chat Instructions",
                  label: "Instructions",
                  action: "Save",
                  initial: preferences.data?.chatInstructions,
                  maxLength: MAX_CHAT_INSTRUCTIONS,
                  long: true,
                  optional: true,
                  hint: "New chats start with these; each chat's settings beside its model change its own.",
                  run: (chatInstructions) => savePreferences.mutate({ chatInstructions }),
                })
              }
            >
              Edit
            </Button>
          </Row>
        </Group>
      </Show>
    </>
  );
}

/** Studio-wide defaults for everyone, edited under Settings › Admin › Defaults. */
export function StudioDefaults() {
  const me = useMe();
  const work = useStudioDefaults();
  const save = useSaveWorkDefaults();
  const set = (patch: Partial<StoreWorkDefaults>) => save.mutate({ ...work.data!, ...patch });
  const provider = (
    label: string,
    hint: string,
    value: StoreProvider,
    onChange: (v: StoreProvider) => void,
  ) => (
    <Row label={label} hint={hint} stack>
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
          <Group
            title="Studio"
            hint="Used by everyone until they choose their own. Default models are set in Models."
          >
            <DefaultRows value={w()} onChange={set} />
          </Group>
          <Show when={hasPlugin(me, "dream") && hasPlugin(me, "cloud")}>
            <Group title="Dream">
              {provider(
                "Images",
                "Where Dream makes its images: on Radiance or in the cloud.",
                w().dreamImageProvider,
                (dreamImageProvider) => set({ dreamImageProvider }),
              )}
              {provider(
                "Videos",
                "Where Dream makes its videos: on Radiance or in the cloud.",
                w().dreamVideoProvider,
                (dreamVideoProvider) => set({ dreamVideoProvider }),
              )}
            </Group>
          </Show>
        </>
      )}
    </Show>
  );
}

const POLICY_KINDS = new Set(["image", "video", "audio", "chat"]);

/** Model Policy: which local generation and chat models are restricted to people with Uncensored Models access. */
export function ModelPolicy() {
  const admin = useAdmin();
  const models = useModels();
  const change = useAdminChange();
  return (
    <Group
      title="Uncensored Models"
      hint="Models turned on here show only to people with Uncensored Models access."
    >
      <For
        each={sortedBy(
          models.data?.filter((m) => POLICY_KINDS.has(m.capabilities.kind)),
          (m) => modelName(models.data, m.id),
        )}
        keyed={(m) => m.id}
      >
        {(m) => (
          <SwitchRow
            label={modelName(models.data, m().id)}
            hint={m().familyName}
            checked={!!admin.data?.restrictedModels?.includes(m().id)}
            onChange={(uncensored) => change.mutate({ op: "policy", model: m().id, uncensored })}
          />
        )}
      </For>
    </Group>
  );
}
