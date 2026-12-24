import { Trash2 } from "lucide";
import { Show } from "solid-js";

import { MAX_CHAT_INSTRUCTIONS, type StoreWorkDefaults } from "../../../api/types.gen";
import { sortedBy } from "../../../lib/sort";
import { useSaveWorkDefaults } from "../../../queries/admin";
import {
  hasPlugin,
  useMe,
  usePreferences,
  useSavePreferences,
  useStudioDefaults,
} from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { askText } from "../../../ui/dialogs";
import { Group, Preview, RecordRow } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { Row, RowValue } from "../../../ui/row";
import { DefaultRows, ModelRows } from "./default-rows";
import { Placed } from "./plugins";

/** Models: what this account's new work starts with, over Studio's in Administration › Models. */
export default function Models() {
  const me = useMe();
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  return (
    <>
      <Group title="Generation">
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
          <Row label="Chat Instructions" hint="New chats follow these." stack>
            <RowValue
              text={preferences.data?.chatInstructions?.split("\n")[0] || "None"}
              title={preferences.data?.chatInstructions}
            />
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
          <Row label="Memory" hint="Every chat remembers this." stack>
            <RowValue
              text={preferences.data?.chatMemory?.split("\n")[0] || "None"}
              title={preferences.data?.chatMemory}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                askText({
                  title: "Memory",
                  label: "Memory",
                  action: "Save",
                  initial: preferences.data?.chatMemory,
                  maxLength: MAX_CHAT_INSTRUCTIONS,
                  long: true,
                  optional: true,
                  hint: "Chat adds to this when you ask it to remember something; one line each.",
                  run: (chatMemory) => savePreferences.mutate({ chatMemory }),
                })
              }
            >
              Edit
            </Button>
          </Row>
        </Group>
        <Show when={preferences.data?.chatPresets?.length}>
          <Group title="Chat Presets" hint="Saved from a chat's settings beside its model.">
            <Preview items={sortedBy(preferences.data?.chatPresets, (p) => p.name)}>
              {(preset) => (
                <RecordRow
                  name={preset.name}
                  menu={[
                    {
                      label: "Delete",
                      icon: <Icon of={Trash2} />,
                      danger: true,
                      onSelect: () =>
                        savePreferences.mutate({
                          chatPresets: (preferences.data?.chatPresets ?? []).filter(
                            (p) => p.name !== preset.name,
                          ),
                        }),
                    },
                  ]}
                />
              )}
            </Preview>
          </Group>
        </Show>
      </Show>
    </>
  );
}

/** Studio's model settings by what they serve. */
const GROUPS: Record<string, string> = {
  assistant: "Assistant",
  models: "Assistant",
  "plugins.dream": "Dream",
};

/** Administration › Models: what everyone's new work starts with until they choose their own, then Studio's other model settings. */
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
      />
    </>
  );
}
