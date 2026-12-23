import { createEffect, createMemo, createSignal, untrack } from "solid-js";

import type { RedditPost, RedditPostMedia } from "../../data/plugins/reddit/queries";
import { ExternalViewer, type ExternalItem } from "./external-viewer";
import type { Reddit } from "./reddit-actions";
import { PostActions, PostDetails } from "./reddit-post";
import { open } from "./reddit-state";

/** Posts in the viewer, stepping through each one's images and videos in turn. */
export function PostsViewer(props: {
  posts: RedditPost[];
  reddit: Reddit;
  /** The post the viewer opens on, and which of its images or videos. */
  start: string;
  at?: number;
  onMore?: () => void;
  /** Called with the post shown as the viewer steps to it. */
  onShow?: (id: string) => void;
  onClose: () => void;
}) {
  // The listing may lose posts while they show, as one leaves Saved; the viewer only gains them.
  const [posts, setPosts] = createSignal(untrack(() => props.posts));
  createEffect(
    () => props.posts,
    (next) => {
      const have = new Set(untrack(posts).map((p) => p.id));
      const more = next.filter((p) => !have.has(p.id));
      if (more.length) setPosts((p) => [...p, ...more]);
    },
  );
  const shown = createMemo(() =>
    posts().flatMap((post) => (post.media ?? []).map((media, index) => ({ post, media, index }))),
  );
  const items = createMemo((): ExternalItem[] =>
    shown().map(({ post, media, index }) => ({
      key: `${post.id}:${index}`,
      kind: media.kind === "video" ? "video" : "image",
      url: media.file,
      stream: media.stream,
      thumbnail: media.thumbnail,
      width: media.width,
      height: media.height,
      title: post.title,
      subtitle: `r/${post.subreddit}${
        (post.media?.length ?? 0) > 1 ? ` · ${index + 1} of ${post.media!.length}` : ""
      }`,
    })),
  );
  const first = () =>
    Math.max(
      0,
      shown().findIndex((s) => s.post.id === props.start && s.index === (props.at ?? 0)),
    );
  return (
    <ExternalViewer
      items={items()}
      start={first()}
      onClose={props.onClose}
      onChange={(i) => {
        props.onShow?.(shown()[i]!.post.id);
        if (i > shown().length - 6) props.onMore?.();
      }}
      actions={(i) => props.reddit.acts(shown()[i]!.post, shown()[i]!.index)}
      details={(i) => {
        const at = () => shown()[i]!;
        return (
          <PostDetails
            post={at().post}
            reddit={props.reddit}
            image={at().media.kind === "image" ? at().media.path : undefined}
            onLeave={props.onClose}
            onOpen={(place) => {
              props.onClose();
              open(place);
            }}
          />
        );
      }}
      detailActions={(i) => {
        const at = () => shown()[i]!;
        return (
          <PostActions
            post={at().post}
            reddit={props.reddit}
            image={at().media.kind === "image" ? at().media.path : undefined}
          />
        );
      }}
    />
  );
}
