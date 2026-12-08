import { Anchor, Group, Text } from "@mantine/core";
import { type UseInfiniteQueryResult, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type RedditPost, redditQueries } from "studio-web/reddit";

import { AIMetadataBadge, AIMetadataDetails } from "../gallery/AIMetadata";
import { BrowserGrid } from "../gallery/BrowserGrid";
import { type BrowserMedia, BrowserViewer } from "../gallery/BrowserViewer";
import { RedditComments } from "./RedditComments";
import { RedditLinks } from "./RedditLinks";
import { useRedditPostBar } from "./RedditPostActions";

/** One image or video of a post, as the viewer steps through them: a gallery's in order. */
type Shown = { post: RedditPost; index: number; media: BrowserMedia };

const flatten = (posts: RedditPost[]): Shown[] =>
  posts.flatMap((post) =>
    (post.media ?? []).map((media, index) => ({
      post,
      index,
      media: {
        key: `${post.id}:${index}`,
        kind: media.kind === "video" ? ("video" as const) : ("image" as const),
        url: media.file,
        stream: media.stream,
        thumbnail: media.thumbnail,
      },
    })),
  );

const posted = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/**
 * A Redlib listing's posts as tiles, each its first picture, opening into the viewer, which steps
 * through every image and video of each post in turn.
 */
export function RedditPosts({
  listing,
  posts,
  results,
  columns,
  positions,
  selected,
  importing,
  onToggle,
  onOpen,
}: {
  listing: UseInfiniteQueryResult;
  posts: RedditPost[];
  /** The listing's path, which keeps its scroll position. */
  results: string;
  columns: number;
  positions: Map<string, number>;
  selected?: Set<string>;
  importing: boolean;
  onToggle: (id: string) => void;
  onOpen: (path: string) => void;
}) {
  const [openKey, setOpenKey] = useState<string>();
  const shown = flatten(posts);
  const at = shown.findIndex(({ media }) => media.key === openKey);
  return (
    <>
      <BrowserGrid
        label="Posts"
        columns={columns}
        listing={listing}
        results={results}
        positions={positions}
        empty="No posts with images or videos."
        tiles={posts.map((post) => {
          const first = post.media![0]!;
          return {
            key: post.id,
            label: post.title,
            picture: {
              url: first.file,
              thumbnailUrl: first.thumbnail,
              type: first.kind === "video" ? "video" : "image",
              width: 0,
              height: 0,
              count: post.media!.length,
            },
            title: `r/${post.subreddit}`,
            detail: post.title,
          };
        })}
        selected={selected}
        selectingDisabled={importing}
        onOpen={(index) => {
          const post = posts[index]!;
          if (selected) onToggle(post.id);
          else setOpenKey(`${post.id}:0`);
        }}
      />
      {at >= 0 && (
        <ShownViewer
          shown={shown[at]!}
          previous={shown[at - 1]}
          next={shown[at + 1]}
          onMove={setOpenKey}
          onOpen={(path) => {
            setOpenKey(undefined);
            onOpen(path);
          }}
          onClose={() => setOpenKey(undefined)}
        />
      )}
    </>
  );
}

/** One post alone in the viewer, stepping through its images and videos. */
export function PostViewer({
  post,
  onOpen,
  onClose,
}: {
  post: RedditPost;
  onOpen: (path: string) => void;
  onClose: () => void;
}) {
  const shown = flatten([post]);
  const [key, setKey] = useState(shown[0]?.media.key);
  const at = Math.max(
    0,
    shown.findIndex(({ media }) => media.key === key),
  );
  return (
    <ShownViewer
      shown={shown[at]!}
      previous={shown[at - 1]}
      next={shown[at + 1]}
      onMove={setKey}
      onOpen={onOpen}
      onClose={onClose}
    />
  );
}

function ShownViewer({
  shown: { post, index, media },
  previous,
  next,
  onMove,
  onOpen,
  onClose,
}: {
  shown: Shown;
  previous?: Shown;
  next?: Shown;
  onMove: (key: string) => void;
  onOpen: (path: string) => void;
  onClose: () => void;
}) {
  const bar = useRedditPostBar(post, index);
  const path = post.media?.[index]?.path ?? "";
  const embedded = useQuery({
    ...redditQueries.metadata(path),
    enabled: media.kind === "image" && Boolean(path),
  }).data?.metadata;
  const count = post.media?.length ?? 0;
  return (
    <BrowserViewer
      title={count > 1 ? `${post.title} · ${index + 1} of ${count}` : post.title}
      media={media}
      previous={previous?.media}
      next={next?.media}
      moving={!bar.busy}
      onMove={(to) => onMove(String(to.key))}
      onClose={onClose}
      actions={bar.actions}
      busy={bar.busy}
      details={
        <>
          <AIMetadataBadge metadata={embedded} />
          <Text fw={500}>{post.title}</Text>
          <Group gap="xs">
            <Anchor component="button" size="sm" onClick={() => onOpen(`/r/${post.subreddit}`)}>
              r/{post.subreddit}
            </Anchor>
            {post.author && (
              <Anchor
                component="button"
                size="sm"
                onClick={() => onOpen(`/user/${post.author}/submitted`)}
              >
                u/{post.author}
              </Anchor>
            )}
          </Group>
          {post.created > 0 && (
            <Text size="sm" c="dimmed">
              {posted.format(post.created * 1000)}
            </Text>
          )}
          <RedditLinks path={`/r/${post.subreddit}/comments/${post.id}/`} />
          {bar.errors}
          {embedded && <AIMetadataDetails metadata={embedded} />}
          <RedditComments post={post} />
        </>
      }
    >
      {bar.dialogs}
    </BrowserViewer>
  );
}
