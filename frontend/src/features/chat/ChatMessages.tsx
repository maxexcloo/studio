import { Alert, Anchor, Loader, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { queries } from "studio-web";
import type { ChatMessage, StoreGallerySet } from "studio-web/types";

import { type GalleryState, galleryPath } from "../gallery/viewerLink";
import { type OpenMedia, ChatTool } from "./ChatTool";
import type { Conversation } from "./data";

import classes from "./Chat.module.css";

/**
 * The conversation's runs by turn: each turn's results save as the run `chat:<id>:<turn>`, or
 * `mcp:<id>:<turn>` for a chat imported from LibreChat, whose MCP calls named its conversation.
 */
function useTurnRuns(id: string | undefined) {
  const all = useQuery({
    ...queries.allSets({ origin: ["chat", "mcp"], "origin-ref": id }),
    enabled: Boolean(id),
  }).data;
  return new Map<string, StoreGallerySet>(
    (all ?? []).map((run) => [run.id.replace(`${run.origin}:${id}:`, ""), run]),
  );
}

/**
 * A conversation's messages: the person's as bubbles at the end, replies as text at the start with
 * their tool calls and, at a turn's end, Show in Gallery, then the reply streaming in and any
 * failure. Tool replies show inside their call.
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
  const runs = useTurnRuns(conversation?.id);
  return (
    <Stack gap="lg" role="log" aria-label="Messages" aria-busy={replying || undefined}>
      {messages.map((message, index) => {
        if (message.role === "user")
          return (
            <div key={message.id} className={classes.mine}>
              {message.content}
            </div>
          );
        if (message.role !== "assistant") return null;
        // A turn's last reply leads to the results it made.
        const last = messages.slice(index + 1).every((later) => later.turn !== message.turn);
        const run = last ? runs.get(message.turn) : undefined;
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
            {run && (
              <Anchor
                component={Link}
                to={galleryPath(run.hasVideo ? "video" : "image")}
                state={{ set: run.id } satisfies GalleryState}
                size="sm"
              >
                Show in Gallery ({run.members})
              </Anchor>
            )}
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
