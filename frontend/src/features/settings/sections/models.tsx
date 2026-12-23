import { Show } from "solid-js";

import { MAX_CHAT_INSTRUCTIONS, type StoreWorkDefaults } from "../../../api/types.gen";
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
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { DefaultRows, ModelRows } from "./default-rows";
import { Placed } from "./plugins";

/** Models: what this account's new work starts with, over Studio's in Settings › Admin › Models. */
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
            <span
              class="min-w-0 truncate text-sm text-muted md:max-w-80"
              title={preferences.data?.chatInstructions}
            >
              {preferences.data?.chatInstructions?.split("\n")[0] || "None"}
            </span>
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

/** Settings › Admin › Models: what everyone's new work starts with until they choose their own, then Studio's other model settings. */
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
