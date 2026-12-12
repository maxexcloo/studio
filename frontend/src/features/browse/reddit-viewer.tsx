import { Download } from "lucide";
import { createSignal, For, Show, untrack } from "solid-js";
import { toast } from "solid-sonner";

import type { RedditPost } from "../../data/plugins/reddit/queries";
import { ago } from "../../lib/format";
import {
  importRedditMedia,
  useRedditMetadata,
  useRedditPost,
  useRedditSite,
} from "../../queries/browse";
import { Spinner } from "../../ui/empty";
import { Embedded } from "./embedded";
import { ExternalViewer, type ExternalItem } from "./external-viewer";
import { useImported, USES } from "./use";

/** Imports every image and video of a post as one run. */
export async function importPost(p: RedditPost) {
  await Promise.all((p.media ?? []).map((_, i) => importRedditMedia(p, i)));
}

/** Reddit renders a comment as HTML; it reads as its text. */
const plain = (html: string) =>
  new DOMParser().parseFromString(html, "text/html").body.textContent?.trim();

function Comments(props: { post: RedditPost }) {
  const detail = useRedditPost(() => props.post);
  return (
    <Show when={detail.data} fallback={<Spinner />}>
      <ul class="divide-y divide-separator text-sm">
        <For each={detail.data!.comments ?? []}>
          {(c) => (
            <li class="py-2">
              <p class="text-xs text-muted">
                u/{c.author} · {ago(c.created * 1000)}
              </p>
              <p>{plain(c.body)}</p>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}

/** Posts in the viewer, stepping through each one's images and videos in turn. */
export function PostsViewer(props: {
  posts: RedditPost[];
  /** The post the viewer opens on. */
  start: number;
  onMore?: () => void;
  onOpen: (place: string) => void;
  onClose: () => void;
}) {
  const done = useImported();
  const site = useRedditSite();
  const [busy, setBusy] = createSignal(false);
  const shown = () =>
    props.posts.flatMap((post) =>
      (post.media ?? []).map((media, index) => ({ post, media, index })),
    );
  const items = (): ExternalItem[] =>
    shown().map(({ post, media, index }) => ({
      key: `${post.id}:${index}`,
      kind: media.kind === "video" ? "video" : "image",
      url: media.file,
      stream: media.stream,
      thumbnail: media.thumbnail,
      title: post.title,
      subtitle: `r/${post.subreddit} · u/${post.author}${
        (post.media?.length ?? 0) > 1 ? ` · ${index + 1} of ${post.media!.length}` : ""
      }`,
    }));
  const first = () =>
    Math.max(
      0,
      shown().findIndex((s) => s.post.id === props.posts[props.start]?.id),
    );
  const guard = async (run: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await run();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't import");
    } finally {
      setBusy(false);
    }
  };
  return (
    <ExternalViewer
      items={items()}
      start={first()}
      onClose={props.onClose}
      onChange={(i) => i > shown().length - 4 && props.onMore?.()}
      actions={(i) => {
        const { post: initialPost, index: initialIndex } = untrack(() => shown()[i]!);
        return [
          {
            label:
              (initialPost.media?.length ?? 0) > 1
                ? `Import All ${initialPost.media!.length}`
                : "Import",
            icon: Download,
            busy: busy(),
            run: () =>
              guard(async () => {
                await importPost(initialPost);
                toast.success(`Imported ${initialPost.media!.length} to Images`);
              }),
          },
          ...USES.filter((u) => u.use !== "import").map((u) => ({
            label: u.label,
            icon: u.icon,
            busy: busy(),
            run: () =>
              guard(async () => done(await importRedditMedia(initialPost, initialIndex), u.use)),
          })),
        ];
      }}
      details={(i) => {
        const post = () => shown()[i]!.post;
        const embedded = useRedditMetadata(() => {
          const { media } = shown()[i]!;
          return media.kind === "video" ? undefined : media.path;
        });
        return (
          <div class="flex flex-col gap-3 pb-4 text-sm">
            <p class="font-medium">{post().title}</p>
            <p class="flex flex-wrap gap-x-3 text-muted">
              <button
                class="hover:text-foreground"
                onClick={() => props.onOpen(`/r/${post().subreddit}`)}
              >
                r/{post().subreddit}
              </button>
              <button
                class="hover:text-foreground"
                onClick={() => props.onOpen(`/user/${post().author}/submitted`)}
              >
                u/{post().author}
              </button>
              <span>{ago(post().created * 1000)}</span>
            </p>
            <a
              class="text-muted hover:text-foreground"
              href={`https://www.reddit.com/r/${post().subreddit}/comments/${post().id}`}
              target="_blank"
              rel="noreferrer"
            >
              Open on Reddit
            </a>
            <Show when={site.data?.redlibUrl}>
              {(url) => (
                <a
                  class="text-muted hover:text-foreground"
                  href={`${url()}/r/${post().subreddit}/comments/${post().id}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open in Redlib
                </a>
              )}
            </Show>
            <Embedded metadata={embedded.data?.metadata} />
            <Comments post={post()} />
          </div>
        );
      }}
    />
  );
}
