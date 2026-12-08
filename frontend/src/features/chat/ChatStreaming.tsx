import { Loader, Text } from "@mantine/core";
import { useLayoutEffect } from "react";

import { iconSizes } from "../../theme/tokens";
import { ChatMarkdown } from "./ChatMarkdown";
import { ChatThinking } from "./ChatThinking";
import { useStreaming } from "./data";

import classes from "./Chat.module.css";

/**
 * The reasoning and reply streaming in for a running turn, else Replying… while it waits. Only
 * this renders with each delta; `onText` follows the end.
 */
export function StreamingReply({
  id,
  replying,
  onText,
}: {
  id: string | undefined;
  replying: boolean;
  onText: () => void;
}) {
  const streaming = useStreaming(id);
  useLayoutEffect(onText, [onText, streaming]);
  return (
    <>
      {streaming?.thinking && (
        <ChatThinking text={streaming.thinking} answering={Boolean(streaming.text)} />
      )}
      {streaming?.text ? (
        <div className={classes.reply}>
          <ChatMarkdown text={streaming.text} />
        </div>
      ) : (
        replying &&
        !streaming?.thinking && (
          <Text size="sm" c="dimmed" className={classes.replying}>
            <Loader size={iconSizes.xs} color="gray" type="dots" aria-hidden />
            Replying…
          </Text>
        )
      )}
    </>
  );
}
