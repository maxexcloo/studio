import { Composer } from "@/core";
import { actionProps, BottomBar, IconButton, Stack, State, Surface, TopBar } from "@/kit";

import { newConversation, send, useConversations } from "./conversations";

import styles from "./Chat.module.css";

/** Placeholder space: the open conversation with the composer. */
export default function ChatSpace() {
  const { current } = useConversations();
  const messages = current?.messages ?? [];
  return (
    <Surface
      bottom={
        <BottomBar>
          <Composer label="Message" onSubmit={send} placeholder="Ask, plan or describe an image" />
        </BottomBar>
      }
      label="Chat"
      top={
        <TopBar
          actions={<IconButton {...actionProps("newChat")} onPress={newConversation} />}
          title={current?.title ?? "New Chat"}
        />
      }
    >
      {messages.length === 0 ? (
        <State
          description="Chat plans images and videos with you; send a message to start."
          kind="empty"
          title="Start a Conversation"
        />
      ) : (
        <Stack gap={2} measure padding={4}>
          {/* In the Pager the dots stand in for the bar's title, so the conversation names itself. */}
          <h2 className={styles.title}>{current?.title}</h2>
          {messages.map((message, index) => (
            <p className={styles.message} data-from={message.from} key={index}>
              {message.text}
            </p>
          ))}
        </Stack>
      )}
    </Surface>
  );
}
