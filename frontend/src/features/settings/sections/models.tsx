import { For, Show } from "solid-js";

import {
  MAX_CHAT_INSTRUCTIONS,
  type StoreProvider,
  type StoreWorkDefaults,
} from "../../../api/types.gen";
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
import { Placed } from "./configuration";
import { DefaultRows, ModelRows } from "./default-rows";

/** Models: what this account's new work starts with, over Studio's in Settings › Admin › Models. */
export default function Models() {
  const me = useMe();
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  return (
    <>
      <Group title="Generation" hint="New work starts with these.">
        <ModelRows
          account
          value={preferences.data ?? {}}
          onChange={(patch) => savePreferences.mutate(patch)}
        />
        <DefaultRows
          account
          value={preferences.data ?? {}}
          onChange={(patch) => savePreferences.mutate(patch)}
        />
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

/** Studio's model settings by what they serve. */
const GROUPS: Record<string, string> = {
  assistant: "Assistant",
  models: "Assistant",
  "plugins.cloud": "Fallbacks",
  "plugins.dream": "Dream",
};

/** Settings › Admin › Models: what everyone's new work starts with until they choose their own, Studio's other model settings, then the models kept to people with Uncensored Models access. */
export function StudioModels() {
  const work = useStudioDefaults();
  const save = useSaveWorkDefaults();
  const set = (patch: Partial<StoreWorkDefaults>) => save.mutate({ ...work.data!, ...patch });
  return (
    <>
      <Show when={work.data}>
        {(w) => (
          <Group title="Generation">
            <ModelRows value={w()} onChange={set} />
            <DefaultRows value={w()} onChange={set} />
          </Group>
        )}
      </Show>
      <Placed
        section="models"
        titled
        groupOf={(key) => {
          const [block, plugin] = key.split(".");
          return GROUPS[block === "plugins" ? `plugins.${plugin}` : block] ?? "Other";
        }}
        rows={(group) => group === "Dream" && <DreamProviders />}
      />
      <ModelPolicy />
    </>
  );
}

/** Where Dream makes images and videos, beside Dream's models while Cloud runs too. */
function DreamProviders() {
  const me = useMe();
  const work = useStudioDefaults();
  const save = useSaveWorkDefaults();
  const provider = (label: string, key: "dreamImageProvider" | "dreamVideoProvider") => (
    <Row
      label={label}
      hint={`Where Dream makes its ${label.toLowerCase()}: on Radiance or in the cloud.`}
      stack
    >
      <Segmented<StoreProvider>
        label={label}
        value={work.data![key]}
        onChange={(value) => save.mutate({ ...work.data!, [key]: value })}
        options={[
          { value: "radiance", label: "Radiance" },
          { value: "cloud", label: "Cloud" },
        ]}
      />
    </Row>
  );
  return (
    <Show when={work.data && hasPlugin(me, "cloud")}>
      {provider("Images", "dreamImageProvider")}
      {provider("Videos", "dreamVideoProvider")}
    </Show>
  );
}

const POLICY_KINDS = new Set(["image", "video", "audio", "chat"]);

/** Which local generation and chat models are restricted to people with Uncensored Models access. */
function ModelPolicy() {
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
