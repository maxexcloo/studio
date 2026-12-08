import { Alert, Anchor, Button, Divider, Group, Stack } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { Fragment, memo, useState } from "react";
import { Link } from "react-router";
import { queries } from "studio-web";
import type { ChatMessage, StoreGallerySet } from "studio-web/types";

import { type GalleryState, galleryPath } from "../gallery/viewerLink";
import { ChatImageStrip } from "./ChatImages";
import { ChatMarkdown } from "./ChatMarkdown";
import { ChatMessageActions, ChatMessageEditor } from "./ChatMessageActions";
import { StreamingReply } from "./ChatStreaming";
import { type OpenMedia, ChatTool } from "./ChatTool";
import type { Conversation } from "./data";
import { useEditMessage, useRegenerate } from "./turns";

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
 * A conversation's messages: the person's as bubbles at the end with Copy and Edit, replies as
 * text at the start with their tool calls and, at a turn's end, Show in Gallery, Copy and, for the
 * last, Regenerate; then the reasoning and reply streaming in and any failure, with Retry. Tool replies show inside their call.
 * Memoised, so typing in the composer beside it renders none of it; `open` is stable.
 */
export const ChatMessages = memo(function ChatMessages({
  conversation,
  model,
  messages,
  onStream,
  open,
}: {
  conversation?: Conversation;
  /** The model a regenerated or edited turn answers on. */
  model?: string;
  messages: ChatMessage[];
  /** Called as streamed text arrives; stable, so a delta renders only the streaming reply. */
  onStream: () => void;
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
  const regenerate = useRegenerate();
  const edit = useEditMessage();
  const [editing, setEditing] = useState<number>();
  const busy = replying || regenerate.isPending || edit.isPending;
  const lastTurn = messages.at(-1)?.turn;
  // A turn's replies copy as one text.
  const replyText = (turn: string) =>
    messages
      .filter((each) => each.turn === turn && each.role === "assistant" && each.content)
      .map((each) => each.content)
      .join("\n\n");
  // Messages before the last turn's context start fell outside the model's context.
  const from = conversation?.contextFrom ?? 0;
  const contextStart = messages.some(({ id }) => id < from)
    ? messages.find(({ id }) => id >= from)?.id
    : undefined;
  const show = (message: ChatMessage, index: number) => {
    if (message.role === "user")
      return editing === message.id && conversation ? (
        <ChatMessageEditor
          key={message.id}
          initial={message.content ?? ""}
          pending={edit.isPending}
          error={edit.error?.message}
          onCancel={() => {
            setEditing(undefined);
            edit.reset();
          }}
          onSend={(content) =>
            edit.mutate(
              {
                content,
                id: conversation.id,
                images: message.images,
                message: message.id,
                model,
              },
              { onSuccess: () => setEditing(undefined) },
            )
          }
        />
      ) : (
        <Fragment key={message.id}>
          {message.images?.length ? (
            <ChatImageStrip ids={message.images} label="Your Images" mine />
          ) : null}
          {message.content && <div className={classes.mine}>{message.content}</div>}
          <ChatMessageActions
            label="Actions for Your Message"
            text={message.content ?? ""}
            mine
            onEdit={busy ? undefined : () => setEditing(message.id)}
          />
        </Fragment>
      );
    if (message.role !== "assistant") return null;
    // A turn's last reply leads to the results it made.
    const last = messages.slice(index + 1).every((later) => later.turn !== message.turn);
    const run = last ? runs.get(message.turn) : undefined;
    return (
      <Stack key={message.id} gap="xs" className={classes.reply}>
        {message.content && <ChatMarkdown text={message.content} />}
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
        {last && (
          <ChatMessageActions
            label="Actions for Reply"
            text={replyText(message.turn)}
            onRegenerate={
              conversation && message.turn === lastTurn && !busy
                ? () => regenerate.mutate({ id: conversation.id, model })
                : undefined
            }
          />
        )}
      </Stack>
    );
  };
  return (
    <Stack gap="lg" role="log" aria-label="Messages" aria-busy={replying || undefined}>
      {messages.map((message, index) =>
        message.id === contextStart ? (
          <Fragment key={message.id}>
            <Divider
              label="Earlier messages are outside this model's context"
              labelPosition="center"
            />
            {show(message, index)}
          </Fragment>
        ) : (
          show(message, index)
        ),
      )}
      <StreamingReply id={conversation?.id} replying={replying} onText={onStream} />
      {conversation?.status === "failed" && conversation.error && (
        <Alert color="red" variant="light" className={classes.reply}>
          <Group justify="space-between" gap="xs">
            <span>{conversation.error}</span>
            <Button
              size="compact-sm"
              variant="light"
              color="red"
              disabled={busy}
              onClick={() => regenerate.mutate({ id: conversation.id, model })}
            >
              Retry
            </Button>
          </Group>
        </Alert>
      )}
    </Stack>
  );
});
