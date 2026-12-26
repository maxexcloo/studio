import { createMemo, createSignal } from "solid-js";

import type { RedditPost } from "../../data/plugins/reddit/queries";
import { ago } from "../../lib/format";
import { Empty, LoadingState } from "../../ui/empty";
import { hideQuiet, unhide } from "../browse/hides";
import { BrowseReview, type BrowseCard } from "../browse/review";
import { promptOf, type Reddit } from "./reddit-actions";
import { PostDetails, usePostMetadata } from "./reddit-post";
import { open } from "./reddit-state";

type RedditCard = BrowseCard & { post: RedditPost };

/** Swipe-deck Review for Reddit media listings, feeding likes and hides into Taste. */
export function RedditReview(props: {
  posts: RedditPost[];
  scope: string;
  active: boolean;
  hasMore: boolean;
  reddit: Reddit;
  onLow: () => void;
  onUndoReady: (run?: () => void) => void;
  onZoom: (post: RedditPost) => void;
  onLeave: () => void;
}) {
  const [top, setTop] = createSignal<RedditPost | undefined>(undefined, { ownedWrite: true });
  const metadata = usePostMetadata({
    get post() {
      return top();
    },
    get image() {
      const first = top()?.media?.[0];
      return first?.kind === "image" && !/\.gif(?:\?|$)/i.test(first.path) ? first.path : undefined;
    },
  });
  const enrich = (p: RedditPost) =>
    p.id === top()?.id && metadata() ? { ...p, metadata: metadata() } : p;

  const cards = createMemo((): RedditCard[] =>
    props.posts.flatMap((post) => {
      const first = post.media?.[0];
      if (!first) return [];
      const count = post.media?.length ?? 0;
      return [
        {
          id: post.id,
          kind: first.kind === "video" ? "video" : "image",
          title: post.title,
          subtitle: [
            post.subreddit && `r/${post.subreddit}`,
            post.author && post.author !== "[deleted]" && `u/${post.author}`,
            ago(post.created * 1000),
            count > 1 && `${count} items`,
          ]
            .filter(Boolean)
            .join(" · "),
          url: first.file,
          stream: first.stream,
          thumbnail: first.thumbnail,
          width: first.width,
          height: first.height,
          liked: props.reddit.saved().has(post.id),
          hidden: props.reddit.hides.hides(
            { kind: "post", key: post.id },
            { kind: "user", key: post.author },
            { kind: "subreddit", key: post.subreddit },
          ),
          post,
        },
      ];
    }),
  );

  return (
    <BrowseReview
      items={cards()}
      scope={props.scope}
      active={props.active}
      empty={props.hasMore ? <LoadingState label="Loading Review" /> : <Empty>All Caught Up</Empty>}
      onLow={props.onLow}
      onTop={(c) => setTop(c?.post)}
      onUndoReady={props.onUndoReady}
      onZoom={(c) => props.onZoom(c.post)}
      onLike={(c) => props.reddit.likePost(enrich(c.post))}
      onUnlike={(c) => props.reddit.unlikePost(c.post)}
      onDislike={(c) => {
        const post = enrich(c.post);
        void hideQuiet("reddit", {
          kind: "post",
          key: post.id,
          name: post.title,
          thumbnail: post.media?.[0]?.thumbnail,
          prompt: promptOf(post),
        });
      }}
      onUndislike={(c) => unhide("reddit", { kind: "post", key: c.post.id })}
      offer={(c) => props.reddit.offer(enrich(c.post), 0, props.onLeave)}
      details={(c, close) => {
        const first = () => c.post.media?.[0];
        return (
          <PostDetails
            post={c.post}
            reddit={props.reddit}
            image={first()?.kind === "image" ? first()!.path : undefined}
            clip={first()?.kind === "video" ? `${c.post.id}:0` : undefined}
            size={first()}
            onLeave={() => {
              close();
              props.onLeave();
            }}
            onOpen={(place) => {
              close();
              props.onLeave();
              open(place);
            }}
          />
        );
      }}
    />
  );
}
