import { createMemo, createSignal } from "solid-js";

import type { RedditPost } from "../../data/plugins/reddit/queries";
import { ago } from "../../lib/format";
import { hideQuiet, unhide } from "../browse/hides";
import { BrowseReview, type BrowseCard } from "../browse/review";
import type { ReviewPages } from "../browse/review-pages";
import type { Reddit } from "./reddit-actions";
import { PostDetails, usePostMetadata } from "./reddit-post";
import { open } from "./reddit-state";
import { stillPath } from "./redlib";

type RedditCard = BrowseCard & { post: RedditPost };

/** Swipe-deck Review for Reddit media listings, feeding likes and hides into Taste. */
export function RedditReview(props: {
  posts: RedditPost[];
  scope: string;
  active: boolean;
  pages: ReviewPages;
  reddit: Reddit;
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
      return stillPath(top()?.media?.[0]);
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
      pages={props.pages}
      onTop={(c) => setTop(c?.post)}
      onUndoReady={props.onUndoReady}
      onZoom={(c) => props.onZoom(c.post)}
      onLike={(c) => props.reddit.likePost(enrich(c.post))}
      onUnlike={(c) => props.reddit.unlikePost(c.post)}
      onDislike={(c) => void hideQuiet("reddit", props.reddit.hideOf(enrich(c.post)))}
      onUndislike={(c) => unhide("reddit", props.reddit.hideOf(c.post))}
      offer={(c) => props.reddit.offer(enrich(c.post), 0, props.onLeave)}
      details={(c, close) => {
        const first = () => c.post.media?.[0];
        return (
          <PostDetails
            post={c.post}
            reddit={props.reddit}
            image={stillPath(first())}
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
