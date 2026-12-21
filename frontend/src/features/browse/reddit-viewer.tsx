import { Bookmark, Check, Download, Images, Image as ImageIcon } from "lucide";
import { createEffect, createMemo, createSignal, untrack } from "solid-js";

import type { RedditPost, RedditPostMedia } from "../../data/plugins/reddit/queries";
import { ExternalViewer, type ExternalItem } from "./external-viewer";
import type { Reddit } from "./reddit-actions";
import { PostDetails } from "./reddit-post";
import { allImported, imported, open } from "./reddit-state";
import { USES } from "./use";

type Shown = { post: RedditPost; media: RedditPostMedia; index: number };

/** Posts in the viewer, stepping through each one's images and videos in turn. */
export function PostsViewer(props: {
  posts: RedditPost[];
  reddit: Reddit;
  /** The post the viewer opens on, and which of its images or videos. */
  start: string;
  at?: number;
  onMore?: () => void;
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
  const [busy, setBusy] = createSignal(false);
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
  const guard = (run: () => Promise<unknown>) => async () => {
    setBusy(true);
    await run();
    setBusy(false);
  };
  const actions = ({ post, media, index }: Shown) => {
    const { reddit } = props;
    const item = imported(post, index);
    const many = post.media!.length;
    return [
      {
        label: reddit.saved().has(post.id) ? "Saved" : "Save",
        icon: Bookmark,
        on: reddit.saved().has(post.id),
        run: () => reddit.toggleSaved(post),
      },
      item
        ? {
            label: "View in Gallery",
            icon: ImageIcon,
            run: () => reddit.view(item, media.kind),
          }
        : {
            label: "Import",
            icon: Download,
            busy: busy(),
            run: guard(() => reddit.importOne(post, index)),
          },
      ...(many > 1
        ? [
            {
              label: allImported(post) ? "All Imported" : `Import All ${many}`,
              icon: allImported(post) ? Check : Images,
              busy: busy() || allImported(post),
              run: guard(() => reddit.importAll(post)),
            },
          ]
        : []),
      ...USES.filter(
        (u) => u.use !== "import" && (media.kind === "image" || u.use === "reference"),
      ).map((u) => ({
        label: u.label,
        icon: u.icon,
        busy: busy(),
        creates: true,
        run: guard(() => reddit.use(post, index, u.use)),
      })),
    ];
  };
  return (
    <ExternalViewer
      items={items()}
      start={first()}
      onClose={props.onClose}
      onChange={(i) => i > shown().length - 6 && props.onMore?.()}
      actions={(i) => actions(shown()[i]!)}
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
    />
  );
}
