import { useState } from "react";

import { Composer } from "@/core";
import { BottomBar, FormGroup, FormRow, Stack, State, Surface, TopBar } from "@/kit";

/** Placeholder space: one conversation with the composer. */
export default function ChatSpace() {
  const [messages, setMessages] = useState<string[]>([]);
  return (
    <Surface
      bottom={
        <BottomBar>
          <Composer
            label="Message"
            onSubmit={(text) => setMessages([...messages, text])}
            placeholder="Ask, plan or describe an image"
          />
        </BottomBar>
      }
      label="Chat"
      top={<TopBar title="New Chat" />}
    >
      {messages.length === 0 ? (
        <State
          description="Chat plans images and videos with you; send a message to start."
          kind="empty"
          title="Start a Conversation"
        />
      ) : (
        <Stack measure padding={4}>
          <FormGroup
            footer="Placeholder: replies and generated media appear inline here."
            title="Sent"
          >
            {messages.map((message, index) => (
              <FormRow key={index} label={message} />
            ))}
          </FormGroup>
        </Stack>
      )}
    </Surface>
  );
}
