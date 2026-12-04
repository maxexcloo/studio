import { useState } from "react";

import { SettingsSheet, useHost } from "@/core";
import { FormGroup, FormRow, IconButton, Stack, Surface, TopBar } from "@/kit";

const CHATS = [
  { detail: "Moodboard for the harbour series", title: "Harbour Mornings" },
  { detail: "Iterating on the lunar garden prompt", title: "Lunar Garden" },
  { detail: "Which upscaler suits film grain", title: "Upscaler Notes" },
  { detail: "Short loops for the intro", title: "Video Loops" },
];

/** Placeholder space: the conversation list. */
export default function ChatsSpace() {
  const { go } = useHost();
  const [settings, setSettings] = useState(false);
  return (
    <Surface
      label="Chats"
      top={
        <TopBar
          actions={<IconButton icon="plus" label="New Chat" onPress={() => go("chat")} />}
          leading={
            <IconButton icon="settings" label="Settings" onPress={() => setSettings(true)} />
          }
          title="Chats"
        />
      }
    >
      <Stack measure padding={4}>
        <FormGroup title="Recent">
          {CHATS.map((chat) => (
            <FormRow
              detail={chat.detail}
              key={chat.title}
              label={chat.title}
              onPress={() => go("chat")}
            />
          ))}
        </FormGroup>
      </Stack>
      <SettingsSheet isOpen={settings} onOpenChange={setSettings} />
    </Surface>
  );
}
