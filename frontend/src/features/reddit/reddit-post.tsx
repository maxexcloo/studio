import type { JSX } from "@solidjs/web";
import { ArrowBigUp, Bookmark, Check, Clock, Download, ExternalLink, WandSparkles } from "lucide";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import type { CommentSort, RedditComment, RedditPost } from "../../data/plugins/reddit/queries";
import { compact, duration } from "../../lib/format";
import { useRedditMetadata, useRedditPost } from "../../queries/reddit";
import { Button } from "../../ui/button";
import { Chip, ToggleChip } from "../../ui/chips";
import { DetailSection } from "../../ui/detail-section";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { LongText } from "../../ui/long-text";
import { Sheet } from "../../ui/sheet";
import { SortMenu } from "../../ui/sort-menu";
import { lengthOf } from "../browse/clip-length";
import { Embedded } from "../browse/embedded";
import { Posted } from "../browse/posted";
import { followable, type Reddit } from "./reddit-actions";
import { Byline, Counts, Flags } from "./reddit-meta";
import { allImported, openText } from "./reddit-state";
import { memberLabel } from "./redlib";

const BLOCKS: Record<string, string> = {
  P: "wrap-anywhere",
  PRE: "overflow-x-auto rounded-sm bg-default p-2 font-mono text-xs whitespace-pre-wrap",
  BLOCKQUOTE: "border-l-2 border-separator pl-3 text-muted",
  UL: "list-disc space-y-1 pl-5",
  OL: "list-decimal space-y-1 pl-5",
  LI: "",
  H1: "font-semibold",
  H2: "font-semibold",
  H3: "font-semibold",
};

/** Reddit's HTML rebuilt from the few elements its Markdown makes, so nothing else in it runs. */
export function Rich(props: { html: string; onOpen?: (url: string) => boolean }) {
  const build = (node: Node): JSX.Element => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (!(node instanceof HTMLElement)) return null;
    const inside = () => [...node.childNodes].map(build);
    const block = BLOCKS[node.tagName];
    if (block !== undefined) {
      if (node.tagName === "LI") return <li>{inside()}</li>;
      if (node.tagName === "UL") return <ul class={block}>{inside()}</ul>;
      if (node.tagName === "OL") return <ol class={block}>{inside()}</ol>;
      if (node.tagName === "PRE") return <pre class={block}>{inside()}</pre>;
      return <div class={block}>{inside()}</div>;
    }
    switch (node.tagName) {
      case "A": {
        const raw = node.getAttribute("href") ?? "";
        const href = raw.startsWith("/") ? `https://www.reddit.com${raw}` : raw;
        if (!/^https?:\/\//.test(href)) return inside();
        return (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            class="underline decoration-separator underline-offset-2 hover:decoration-current"
            onClick={(e: MouseEvent) => {
              if (props.onOpen?.(href)) e.preventDefault();
            }}
          >
            {inside()}
          </a>
        );
      }
      case "BR":
        return <br />;
      case "STRONG":
        return <strong class="font-medium">{inside()}</strong>;
      case "EM":
        return <em>{inside()}</em>;
      case "CODE":
        return <code class="font-mono text-[0.9em]">{inside()}</code>;
      case "DEL":
        return <del>{inside()}</del>;
      // Pictures within text are the post's media, shown with it.
      case "IMG":
      case "FIGURE":
      case "SCRIPT":
      case "STYLE":
        return null;
      default:
        return inside();
    }
  };
  const body = createMemo(() =>
    build(new DOMParser().parseFromString(props.html, "text/html").body),
  );
  return <div class="space-y-2 wrap-anywhere">{body()}</div>;
}

/** Follows a Reddit link within Studio where it names a place to list. */
export const follow = (close: () => void) => (url: string) => {
  if (!/^https:\/\/(?:www\.|old\.)?reddit\.com\/(?:r|u|user)\/[\w+-]+\/?$/.test(url)) return false;
  close();
  openText(url);
  return true;
};

/** The settings a post shares: its shown image's own, else what the post or its page says. */
export function usePostMetadata(props: { post: RedditPost; image?: string }) {
  const detail = useRedditPost(() => props.post);
  const embedded = useRedditMetadata(() => props.image);
  const file = () => (props.image ? embedded.data?.metadata : undefined);
  return () => file() ?? props.post.metadata ?? detail.data?.post?.metadata;
}

/** Use Prompt, pinned under a post's Details, which writes its settings in the composer. */
export function PostActions(props: { post: RedditPost; reddit: Reddit; image?: string }) {
  const metadata = usePostMetadata(props);
  return (
    <Show when={metadata()?.prompt ? metadata() : undefined}>
      {(m) => (
        <Button onClick={() => props.reddit.usePrompt(m())}>
          <Icon of={WandSparkles} />
          Use Prompt
        </Button>
      )}
    </Show>
  );
}

function Comment(props: { comment: RedditComment; reddit: Reddit; onLeave: () => void }) {
  return (
    <li
      class="border-l-2 py-2 pl-3 text-sm"
      style={{
        "margin-left": `${Math.min(props.comment.depth, 5) * 0.75}rem`,
        "border-color": props.comment.depth ? "var(--separator)" : "transparent",
      }}
    >
      <p class="flex items-center gap-1.5 pb-1 text-xs text-muted tabular-nums">
        <span class="truncate font-medium">u/{props.comment.author}</span>
        <Show when={props.comment.op}>
          <Chip size="sm">OP</Chip>
        </Show>
        <span class="shrink-0">
          {" · "}
          <Posted created={props.comment.created} />
        </span>
        <Show when={props.comment.score !== undefined}>
          <span class="flex shrink-0 items-center" title="Score">
            <Icon of={ArrowBigUp} class="size-3.5" />
            {compact(props.comment.score!)}
          </span>
        </Show>
      </p>
      <Rich html={props.comment.body} onOpen={follow(() => props.onLeave())} />
      <Show when={props.comment.metadata?.prompt}>
        <Button
          variant="secondary"
          size="sm"
          class="mt-2"
          onClick={() => props.reddit.usePrompt(props.comment.metadata!)}
        >
          <Icon of={WandSparkles} />
          Use Prompt
        </Button>
      </Show>
    </li>
  );
}

const COMMENT_SORTS: { value: CommentSort | "best"; label: string }[] = [
  { value: "best", label: "Best" },
  { value: "top", label: "Top" },
  { value: "new", label: "New" },
  { value: "controversial", label: "Controversial" },
  { value: "old", label: "Old" },
  { value: "qa", label: "Q&A" },
];

/**
 * Everything about a post beside its media, in the main viewer's order: its title, who and where,
 * its flair and text, the settings it shares, its figures, then its comments.
 */
export function PostDetails(props: {
  post: RedditPost;
  reddit: Reddit;
  /** The image shown, whose file may carry its settings. */
  image?: string;
  /** The video shown, by the key its length is noted under. */
  clip?: string;
  /** Brings the comments into view each time it changes from nothing. */
  comments?: number;
  /** Closes what shows the post, as a place it names opens. */
  onLeave: () => void;
  onOpen: (place: string) => void;
}) {
  let threadEl!: HTMLDivElement;
  createEffect(
    () => props.comments,
    (asked) => {
      if (asked) threadEl.scrollIntoView({ block: "start" });
    },
  );
  const detail = useRedditPost(() => props.post);
  const metadata = usePostMetadata(props);
  const [sort, setSort] = createSignal<CommentSort | "best">("best");
  // Best is the post's own read, which the rest of its details share; another order is its own.
  const thread = useRedditPost(
    () => props.post,
    () => true,
    () => (sort() === "best" ? undefined : (sort() as CommentSort)),
  );
  // The listing's copy shows at once; the post's own page fills in what it left out.
  const full = () => detail.data?.post;
  const text = () => props.post.text ?? full()?.text;
  return (
    <div class="flex flex-col gap-3 text-sm">
      <h2 class="text-base font-medium wrap-break-word">{props.post.title}</h2>
      <Byline post={props.post} onOpen={props.onOpen} />
      <div class="flex flex-wrap gap-2">
        <For each={followable(props.post)}>
          {(m) => (
            <ToggleChip pressed={props.reddit.follows(m)} onChange={() => props.reddit.follow(m)}>
              {`${props.reddit.follows(m) ? "Following" : "Follow"} ${memberLabel(m)}`}
            </ToggleChip>
          )}
        </For>
      </div>
      <Flags post={props.post} comfy={metadata()?.tool === "ComfyUI"} />
      <Show when={text()}>
        {(html) => (
          <LongText of={props.post.id}>
            <Rich html={html()} onOpen={follow(props.onLeave)} />
          </LongText>
        )}
      </Show>
      <Show when={props.post.link}>
        <a
          href={props.post.link}
          target="_blank"
          rel="noreferrer"
          class="truncate underline underline-offset-2"
        >
          {props.post.link}
        </a>
      </Show>
      <Show when={metadata()}>
        {(m) => (
          <section aria-label="Generation">
            <Embedded metadata={m()} />
          </section>
        )}
      </Show>
      <div class="flex items-center gap-3">
        <Counts
          post={{
            ...props.post,
            ...(full() && { comments: full()!.comments, score: full()!.score }),
          }}
        />
        <Show when={props.clip ? lengthOf(props.clip) : undefined}>
          {(seconds) => (
            <span class="flex items-center gap-1 text-muted tabular-nums" title="Length">
              <Icon of={Clock} />
              {duration(seconds())}
            </span>
          )}
        </Show>
      </div>
      <div ref={threadEl}>
        <DetailSection
          title="Comments"
          action={
            <SortMenu groups={[COMMENT_SORTS]} value={sort()} fallback="best" onChange={setSort} />
          }
        >
          <Show
            when={!thread.isPending}
            fallback={<LoadingState compact label="Loading Comments" />}
          >
            <Show
              when={thread.data?.comments?.length}
              fallback={
                <Empty
                  compact
                  action={
                    thread.isError && (
                      <Button variant="secondary" onClick={() => void thread.refetch()}>
                        Try Again
                      </Button>
                    )
                  }
                >
                  {thread.isError ? "Couldn't load comments." : "No Comments"}
                </Empty>
              }
            >
              <ul class="-ml-3">
                <For each={thread.data?.comments ?? []}>
                  {(c) => <Comment comment={c} reddit={props.reddit} onLeave={props.onLeave} />}
                </For>
              </ul>
            </Show>
          </Show>
        </DetailSection>
      </div>
    </div>
  );
}

/** A post without pictures of its own, in a sheet: its text or link, and its comments. */
export function PostSheet(props: {
  open: boolean;
  post: RedditPost;
  reddit: Reddit;
  /** Opens at the comments rather than the post's own text. */
  comments?: boolean;
  onClose: () => void;
}) {
  const saved = () => props.reddit.saved().has(props.post.id);
  const [busy, setBusy] = createSignal(false);
  const take = async () => {
    setBusy(true);
    await props.reddit.importAll(props.post);
    setBusy(false);
  };
  return (
    <Sheet
      open={props.open}
      tall
      placement="right"
      title="Post"
      onOpenChange={(o) => !o && props.onClose()}
      footer={<PostActions post={props.post} reddit={props.reddit} />}
      actions={
        <>
          <Show when={props.post.media?.length}>
            <Button
              variant="ghost"
              label={allImported(props.post) ? "Imported" : "Import"}
              disabled={allImported(props.post)}
              pending={busy()}
              onClick={() => void take()}
            >
              <Icon of={allImported(props.post) ? Check : Download} />
            </Button>
          </Show>
          <Button
            variant="ghost"
            label={saved() ? "Saved" : "Save"}
            aria-pressed={saved() ? "true" : "false"}
            data-mark
            onClick={() => props.reddit.toggleSaved(props.post)}
          >
            <Icon of={Bookmark} class={{ "fill-star text-star": saved() }} />
          </Button>
          <Button
            variant="ghost"
            label="Open on Reddit"
            onClick={() =>
              void window.open(props.reddit.link(props.post), "_blank", "noopener,noreferrer")
            }
          >
            <Icon of={ExternalLink} />
          </Button>
        </>
      }
    >
      <PostDetails
        post={props.post}
        reddit={props.reddit}
        comments={props.open && props.comments ? 1 : 0}
        onLeave={props.onClose}
        onOpen={(place) => {
          props.onClose();
          openText(`https://www.reddit.com${place}`);
        }}
      />
    </Sheet>
  );
}
