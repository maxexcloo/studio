import { Alert, Anchor, Button, Group, Stack, Text, Title } from "@mantine/core";
import { type UseQueryResult, useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "studio-web";
import { type RedditPost as Post, redditQueries } from "studio-web/reddit";

import { plural } from "../../../shared/plural";
import { formatDateTime } from "../../ui/dates";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { galleryPath } from "../gallery/viewerLink";
import { useStageDraft } from "../generation/openComposer";
import { useWriteRecreation } from "../generation/writeRecreation";
import type { RedditPage } from "./pages";
import { mediaCount } from "./RedditPosts";

import classes from "../gallery/Browser.module.css";

/**
 * A post's actions: Import saves every image and video to the account's Uploads as one set, which
 * Open Set then shows; Recreate with AI imports a single-image post's image and writes a prompt
 * for it in the composer.
 */
export function useRedditPostActions(post?: Post) {
  const navigate = useNavigate();
  const ai = useWriteRecreation(useStageDraft());
  const [imported, setImported] = useState<string>();
  const media = post?.media ?? [];
  const upload = useMutation({
    meta: { inlineError: true },
    mutationFn: async (id: string) => {
      const results = await Promise.allSettled(
        media.map((_, index) =>
          api.request("POST /api/plugins/reddit/posts/{id}/import", {
            params: { id },
            body: { index },
          }),
        ),
      );
      const failed = results.flatMap((result, index) =>
        result.status === "rejected" ? [`${index + 1}: ${(result.reason as Error).message}`] : [],
      );
      if (failed.length === media.length) throw new Error(`Nothing was imported. ${failed[0]}`);
      if (failed.length)
        throw new Error(
          `${plural(media.length - failed.length, "item")} added to Uploads. Item ${failed[0]}`,
        );
    },
    onSuccess: (_, id) => setImported(id),
  });
  const single = media.length === 1 && media[0]!.kind === "image";
  const done = post && imported === post.id;
  const actions = post && (
    <>
      {done && media.length > 1 ? (
        <Button
          size="compact-sm"
          variant="default"
          onClick={() =>
            navigate(galleryPath(media[0]!.kind === "video" ? "video" : "image"), {
              state: { set: `reddit:${post.id}` },
            })
          }
        >
          Open Set
        </Button>
      ) : (
        <Button
          size="compact-sm"
          variant="default"
          disabled={done || upload.isPending || !media.length}
          onClick={() => upload.mutate(post.id)}
        >
          {done ? "Imported" : "Import"}
        </Button>
      )}
      {single && (
        <Button
          size="compact-sm"
          disabled={!ai.profile || ai.write.isPending}
          onClick={() =>
            ai.write.mutate({
              image: false,
              media: async () =>
                (
                  await api.request("POST /api/plugins/reddit/posts/{id}/import", {
                    params: { id: post.id },
                    body: { index: 0 },
                  })
                ).id,
              model: ai.profile!.id,
            })
          }
        >
          Recreate with AI
        </Button>
      )}
    </>
  );
  const errors = upload.error && <Alert color="red">{upload.error.message}</Alert>;
  return { actions, busy: upload.isPending, errors };
}

/** One post: its title, where and who it is from, and its images and videos. */
export function RedditPost({
  post,
  errors,
  onPage,
}: {
  post: UseQueryResult<Post>;
  errors: ReactNode;
  onPage: (page: RedditPage) => void;
}) {
  const redlib = useQuery(redditQueries.redlib()).data?.redlibUrl;
  if (post.isPending) return <LoadingState fill label="Loading Post" />;
  if (post.error) return <LoadFailed error={post.error}>The post couldn't be loaded.</LoadFailed>;
  const { data } = post;
  return (
    <div className={classes.scroller} data-scroll-owner>
      <Stack maw={900} mx="auto">
        <Stack gap={4}>
          <Title order={2} size="h3">
            {data.title}
          </Title>
          <Group gap="xs" c="dimmed">
            <Anchor
              component="button"
              size="sm"
              onClick={() => onPage({ place: { kind: "subreddit", name: data.subreddit } })}
            >
              r/{data.subreddit}
            </Anchor>
            <Anchor
              component="button"
              size="sm"
              onClick={() => onPage({ place: { kind: "user", name: data.author } })}
            >
              u/{data.author}
            </Anchor>
            <Text size="sm">{formatDateTime(new Date(data.createdAt).toISOString())}</Text>
            <Text size="sm">{mediaCount(data)}</Text>
            <Anchor
              size="sm"
              href={redlib ? `${redlib}/comments/${data.id}` : data.url}
              target="_blank"
              rel="noreferrer"
            >
              <Group gap={4} component="span">
                <icons.external size={14} />
                Open on Reddit
              </Group>
            </Anchor>
          </Group>
        </Stack>
        {errors}
        {(data.media ?? []).map((asset, index) =>
          asset.kind === "video" ? (
            <video
              key={asset.url}
              className={classes.media}
              src={asset.url}
              controls
              playsInline
              preload="metadata"
              aria-label={`Video ${index + 1}`}
            />
          ) : (
            <img
              key={asset.url}
              className={classes.media}
              src={asset.url}
              alt={`Image ${index + 1}`}
              loading="lazy"
              referrerPolicy="no-referrer"
            />
          ),
        )}
      </Stack>
    </div>
  );
}
