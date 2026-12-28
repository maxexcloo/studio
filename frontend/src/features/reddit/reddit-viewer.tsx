import { ArrowBigUp, MessageSquare } from "lucide";
import { createMemo, createSignal, Show, untrack } from "solid-js";

import type { RedditPost } from "../../data/plugins/reddit/queries";
import { ago, compact } from "../../lib/format";
import { Icon } from "../../ui/icon";
import { ExternalViewer, type ExternalItem } from "../browse/external-viewer";
import { useGrowingList } from "../browse/growing-list";
import type { Reddit } from "./reddit-actions";
import { PostDetails, usePostMetadata } from "./reddit-post";
import { open } from "./reddit-state";
import { stillPath } from "./redlib";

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
  const posts = useGrowingList(() => props.posts);
  const shown = createMemo(() =>
    posts().flatMap((post) => (post.media ?? []).map((media, index) => ({ post, media, index }))),
  );
  const items = createMemo((): ExternalItem[] =>
    shown().map(({ post, media, index }) => ({
      key: `${post.id}:${index}`,
      set: post.id,
      kind: media.kind === "video" ? "video" : "image",
      url: media.file,
      stream: media.stream,
      thumbnail: media.thumbnail,
      width: media.width,
      height: media.height,
      title: post.title,
      subtitle: () => (
        <>
          <span class="min-w-0 truncate">r/{post.subreddit}</span>
          <Show when={post.score !== undefined}>
            <span class="inline-flex shrink-0 items-center gap-0.5" title="Upvotes">
              <Icon of={ArrowBigUp} class="size-3.5" />
              {compact(post.score!)}
            </span>
          </Show>
          <span class="inline-flex shrink-0 items-center gap-0.5" title="Comments">
            <Icon of={MessageSquare} class="size-3" />
            {compact(post.comments)}
          </span>
          <span class="shrink-0">{ago(post.created * 1000)}</span>
          {/* Alone, the viewer's own count says it. */}
          <Show when={(post.media?.length ?? 0) > 1 && posts().length > 1}>
            <span class="shrink-0">
              {index + 1} / {post.media!.length}
            </span>
          </Show>
        </>
      ),
    })),
  );
  const first = () =>
    Math.max(
      0,
      shown().findIndex((s) => s.post.id === props.start && s.index === (props.at ?? 0)),
    );
  // The post shown gives Use Prompt what its image's file or its page says, as its Details do.
  const [at, setAt] = createSignal(untrack(first));
  const metadata = usePostMetadata({
    get post() {
      return (shown()[at()] ?? shown()[0])?.post;
    },
    get image() {
      return stillPath(shown()[at()]?.media);
    },
  });
  return (
    <ExternalViewer
      items={items()}
      start={first()}
      strip
      onClose={props.onClose}
      onChange={(i) => {
        setAt(i);
        props.onShow?.(shown()[i]!.post.id);
        if (i > shown().length - 6) props.onMore?.();
      }}
      offer={(i) => {
        const { post, index } = shown()[i]!;
        return props.reddit.offer(
          i === at() && metadata() ? { ...post, metadata: metadata() } : post,
          index,
          props.onClose,
        );
      }}
      details={(i) => {
        const at = () => shown()[i]!;
        return (
          <PostDetails
            post={at().post}
            reddit={props.reddit}
            image={stillPath(at().media)}
            clip={at().media.kind === "video" ? `${at().post.id}:${at().index}` : undefined}
            size={at().media}
            onLeave={props.onClose}
            onOpen={(place) => {
              props.onClose();
              open(place);
            }}
          />
        );
      }}
    />
  );
}
