import { useState } from "react";

import { LibrarySheet, SettingsSheet, useHost, useRegistry } from "@/core";
import { actionProps, FormGroup, FormRow, IconButton, Stack, Surface, TopBar } from "@/kit";

import { newConversation, openConversation, useConversations } from "./conversations";

/** Placeholder space: the conversation list, with Settings and the Library one step away. */
export default function ChatsSpace() {
  const { go } = useHost();
  const { library } = useRegistry();
  const { current, recent } = useConversations();
  const [sheet, setSheet] = useState<"library" | "settings">();
  const close = (open: boolean) => !open && setSheet(undefined);
  const open = (id: string) => {
    openConversation(id);
    go("chat");
  };
  return (
    <Surface
      label="Chats"
      top={
        <TopBar
          actions={
            <>
              {library.length > 0 && (
                <IconButton {...actionProps("library")} onPress={() => setSheet("library")} />
              )}
              <IconButton
                {...actionProps("newChat")}
                onPress={() => {
                  newConversation();
                  go("chat");
                }}
              />
            </>
          }
          leading={<IconButton {...actionProps("settings")} onPress={() => setSheet("settings")} />}
          title="Chats"
        />
      }
    >
      <Stack measure padding={4}>
        <FormGroup title="Recent">
          {recent.map((conversation) => (
            <FormRow
              detail={conversation.messages.at(-1)?.text}
              isSelected={conversation.id === current?.id}
              key={conversation.id}
              label={conversation.title}
              onPress={() => open(conversation.id)}
            />
          ))}
        </FormGroup>
      </Stack>
      <SettingsSheet isOpen={sheet === "settings"} onOpenChange={close} />
      <LibrarySheet isOpen={sheet === "library"} onOpenChange={close} />
    </Surface>
  );
}
