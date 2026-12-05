import { Alert, Loader, Stack, Text } from "@mantine/core";
import type { ChatMessage } from "studio-web/types";

import { type OpenMedia, ChatTool } from "./ChatTool";
import type { Conversation } from "./data";

import classes from "./Chat.module.css";

/**
 * A conversation's messages: the person's as bubbles at the end, replies as text at the start with
 * their tool calls, then the reply streaming in and any failure. Tool replies show inside their call.
 */
export function ChatMessages({
  conversation,
  messages,
  streaming,
  open,
}: {
  conversation?: Conversation;
  messages: ChatMessage[];
  streaming?: string;
  open: OpenMedia;
}) {
  const results = new Map(
    messages.flatMap((message) =>
      message.role === "tool" && message.tool_call_id
        ? [[message.tool_call_id, message.content ?? ""] as const]
        : [],
    ),
  );
  const replying = conversation?.status === "running";
  return (
    <Stack gap="lg" role="log" aria-label="Messages" aria-busy={replying || undefined}>
      {messages.map((message) => {
        if (message.role === "user")
          return (
            <div key={message.id} className={classes.mine}>
              {message.content}
            </div>
          );
        if (message.role !== "assistant") return null;
        return (
          <Stack key={message.id} gap="xs" className={classes.reply}>
            {message.content && <div className={classes.text}>{message.content}</div>}
            {message.tool_calls?.map((call) => (
              <ChatTool
                key={call.id}
                name={call.function.name}
                result={results.get(call.id)}
                open={open}
              />
            ))}
          </Stack>
        );
      })}
      {streaming ? (
        <div className={`${classes.reply} ${classes.text}`}>{streaming}</div>
      ) : (
        replying && (
          <Text size="sm" c="dimmed" className={classes.replying}>
            <Loader size={12} color="gray" type="dots" aria-hidden />
            Replying…
          </Text>
        )
      )}
      {conversation?.status === "failed" && conversation.error && (
        <Alert color="red" variant="light" className={classes.reply}>
          {conversation.error}
        </Alert>
      )}
    </Stack>
  );
}
