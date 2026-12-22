import {
  Bookmark,
  Download,
  ExternalLink,
  Images,
  Image as ImageIcon,
  MessageSquare,
  Paperclip,
  TextCursorInput,
} from "lucide";
import { createEffect, createMemo, createSignal, untrack } from "solid-js";

import type { RedditPost, RedditPostMedia } from "../../data/plugins/reddit/queries";
import { Icon } from "../../ui/icon";
import { ExternalViewer, type ExternalAction, type ExternalItem } from "./external-viewer";
import type { Reddit } from "./reddit-actions";
import { PostDetails } from "./reddit-post";
import { allImported, imported, open } from "./reddit-state";

type Shown = { post: RedditPost; media: RedditPostMedia; index: number };

/** Posts in the viewer, stepping through each one's images and videos in turn. */
export function PostsViewer(props: {
  posts: RedditPost[];
  reddit: Reddit;
  /** The post the viewer opens on, and which of its images or videos. */
  start: string;
  at?: number;
  /** Renames the custom feed these posts are of. */
  onRenameFeed?: () => void;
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
  // Counts each press of Comments, which shows Details at them.
  const [comments, setComments] = createSignal(0);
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
  const guard = (run: () => Promise<unknown>) => async () => {
    setBusy(true);
    await run();
    setBusy(false);
  };
  const actions = ({ post, media, index }: Shown, details: () => void): ExternalAction[] => {
    const { reddit } = props;
    const item = imported(post, index);
    const many = post.media!.length;
    const saved = reddit.saved().has(post.id);
    return [
      item
        ? {
            label: "Show in Gallery",
            icon: <Icon of={ImageIcon} />,
            run: () => reddit.view(item, media.kind),
          }
        : {
            label: "Import",
            icon: <Icon of={Download} />,
            busy: busy(),
            run: guard(() => reddit.importOne(post, index)),
          },
      ...(many > 1
        ? [
            allImported(post)
              ? { label: "Show Run", icon: <Icon of={Images} />, run: () => reddit.openRun(post) }
              : {
                  label: `Import All ${many}`,
                  icon: <Icon of={Images} />,
                  busy: busy(),
                  run: guard(() => reddit.importAll(post)),
                },
          ]
        : []),
      {
        label: "Use as Reference",
        icon: <Icon of={Paperclip} />,
        busy: busy(),
        run: guard(() => reddit.use(post, index, "reference")),
      },
      {
        label: saved ? "Saved" : "Save",
        icon: <Icon of={Bookmark} class={{ "fill-current": saved }} />,
        on: saved,
        run: () => reddit.toggleSaved(post),
      },
      {
        label: "Comments",
        icon: <Icon of={MessageSquare} />,
        run: () => {
          details();
          setComments((n) => n + 1);
        },
      },
      ...(props.onRenameFeed
        ? [{ label: "Rename Feed", icon: <Icon of={TextCursorInput} />, run: props.onRenameFeed }]
        : []),
      {
        label: "Open on Reddit",
        icon: <Icon of={ExternalLink} />,
        run: () => void window.open(reddit.link(post), "_blank", "noopener,noreferrer"),
      },
    ];
  };
  return (
    <ExternalViewer
      items={items()}
      start={first()}
      onClose={props.onClose}
      onChange={(i) => i > shown().length - 6 && props.onMore?.()}
      actions={(i, details) => actions(shown()[i]!, details)}
      details={(i) => {
        const at = () => shown()[i]!;
        return (
          <PostDetails
            post={at().post}
            reddit={props.reddit}
            image={at().media.kind === "image" ? at().media.path : undefined}
            comments={comments()}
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
