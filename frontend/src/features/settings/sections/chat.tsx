import { Trash2 } from "lucide";
import { Show } from "solid-js";

import { MAX_CHAT_INSTRUCTIONS } from "../../../api/types.gen";
import { sortedBy } from "../../../lib/sort";
import { useChatModels } from "../../../queries/chat";
import { hasPlugin, useMe, usePreferences, useSavePreferences } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { askText } from "../../../ui/dialogs";
import { Group, Preview, RecordRow } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { Row, RowValue } from "../../../ui/row";
import { Servers } from "./mcp-servers";

/** Chat: its saved presets, what every chat starts with and remembers, and the outside MCP servers chats may call. */
export default function Chat() {
  const me = useMe();
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  const models = useChatModels();
  const modelName = (id: string) =>
    models.isSuccess ? models.data.find((m) => m.id === id)?.name : undefined;
  return (
    <>
      <Show when={preferences.data?.chatPresets?.length}>
        <Group title="Chat Presets">
          <Preview items={sortedBy(preferences.data?.chatPresets, (p) => p.name)}>
            {(preset) => (
              <RecordRow
                name={preset.name}
                meta={modelName(preset.model)}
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
      <Group title="New Chats">
        <Row
          label="Instructions"
          hint="New chats follow these."
          stack
          onDefault={
            preferences.data?.chatInstructions
              ? () => savePreferences.mutate({ chatInstructions: "" })
              : undefined
          }
        >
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
      <Show when={hasPlugin(me, "mcp")}>
        <Servers />
      </Show>
    </>
  );
}
