import { Button, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type RedditPost, redditQueries } from "studio-web/reddit";

import { iconSizes } from "../../theme";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";

const posted = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A comment's text from the HTML Reddit renders it as, read inertly, one paragraph a block. */
const paragraphs = (html: string) =>
  [
    ...new DOMParser()
      .parseFromString(html, "text/html")
      .body.querySelectorAll("p, li, pre, blockquote"),
  ]
    .map((block) => block.textContent?.trim() ?? "")
    .filter(Boolean);

/** A post's comments, newest first, loaded when asked for. */
export function RedditComments({ post }: { post: Pick<RedditPost, "id" | "subreddit"> }) {
  const [shown, setShown] = useState(false);
  const thread = useQuery({ ...redditQueries.post(post.id, post.subreddit), enabled: shown });
  if (!shown)
    return (
      <Button
        size="compact-sm"
        variant="default"
        leftSection={<icons.comments size={iconSizes.md} />}
        onClick={() => setShown(true)}
      >
        Comments
      </Button>
    );
  if (thread.error)
    return <LoadFailed error={thread.error}>Comments couldn't be loaded.</LoadFailed>;
  if (!thread.data) return <LoadingState label="Loading Comments" />;
  const comments = thread.data.comments ?? [];
  if (!comments.length) return <EmptyState>No comments.</EmptyState>;
  return (
    <Stack gap="sm" role="list" aria-label="Comments">
      {comments.map((comment, index) => (
        <Stack key={index} gap="3xs" role="listitem">
          <Text size="xs" c="dimmed">
            u/{comment.author} · {posted.format(comment.created * 1000)}
          </Text>
          {paragraphs(comment.body).map((text, line) => (
            <Text key={line} size="sm">
              {text}
            </Text>
          ))}
        </Stack>
      ))}
    </Stack>
  );
}
