import { useState } from "react";

import { LibrarySheet, SettingsSheet, useHost, useRegistry } from "@/core";
import { FormGroup, FormRow, IconButton, Stack, Surface, TopBar } from "@/kit";

const CHATS = [
  { detail: "Moodboard for the harbour series", title: "Harbour Mornings" },
  { detail: "Iterating on the lunar garden prompt", title: "Lunar Garden" },
  { detail: "Which upscaler suits film grain", title: "Upscaler Notes" },
  { detail: "Short loops for the intro", title: "Video Loops" },
];

/** Placeholder space: the conversation list, with Settings and the Library one step away. */
export default function ChatsSpace() {
  const { go } = useHost();
  const { library } = useRegistry();
  const [sheet, setSheet] = useState<"library" | "settings">();
  const close = (open: boolean) => !open && setSheet(undefined);
  return (
    <Surface
      label="Chats"
      top={
        <TopBar
          actions={
            <>
              {library.length > 0 && (
                <IconButton icon="library" label="Library" onPress={() => setSheet("library")} />
              )}
              <IconButton icon="plus" label="New Chat" onPress={() => go("chat")} />
            </>
          }
          leading={
            <IconButton icon="settings" label="Settings" onPress={() => setSheet("settings")} />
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
      <SettingsSheet isOpen={sheet === "settings"} onOpenChange={close} />
      <LibrarySheet isOpen={sheet === "library"} onOpenChange={close} />
    </Surface>
  );
}
