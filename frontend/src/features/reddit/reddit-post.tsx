import type { JSX } from "@solidjs/web";
import { ArrowBigUp, WandSparkles } from "lucide";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { compact, dateTime, duration } from "../../lib/values/format";
import { Button } from "../../ui/buttons/button";
import { Chip } from "../../ui/buttons/chips";
import { TextLink } from "../../ui/buttons/text-link";
import { Sheet } from "../../ui/layers/sheet";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { type SortChoice, SortMenu } from "../../ui/menus/sort-menu";
import { DetailSection } from "../../ui/rows/detail-section";
import { LongText } from "../../ui/text/long-text";
import { Posted } from "../browse/feed-actions";
import { lengthOf } from "../browse/inline-video";
import { SheetBar } from "../browse/offer-bar";
import {
  FactSection,
  FileSection,
  PromptSection,
  TitleSection,
  type FactLink,
} from "../viewer/details/detail-parts";
import { LoraSection, useLoraFacts } from "../viewer/details/lora-section";
import type { CommentSort } from "./cache";
import { type RedditComment, type RedditPost, useRedditMetadata, useRedditPost } from "./queries";
import type { Reddit } from "./reddit-actions";
import { Flags } from "./reddit-meta";
import { openText } from "./reddit-state";
import { memberPath } from "./redlib";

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
          <TextLink
            href={href}
            target="_blank"
            rel="noreferrer"
            onClick={(e: MouseEvent) => {
              if (props.onOpen?.(href)) e.preventDefault();
            }}
          >
            {inside()}
          </TextLink>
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

/** Follows a Reddit link within Studio where it names a place or post to open. */
export const follow = (close: () => void, redlib?: string) => (url: string) => {
  const host = redlib && URL.canParse(redlib) ? new URL(redlib).host : undefined;
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  const redditHost =
    /^(?:www\.|old\.|np\.)?reddit\.com$/i.test(parsed.host) ||
    parsed.host === "redd.it" ||
    (host && parsed.host.toLowerCase() === host.toLowerCase());
  if (!redditHost) return false;
  if (
    !/^\/(?:(?:r|u|user)\/[\w+-]+(?:\/(?:comments\/[\w]+|s\/[\w-]+)?)?|(?:comments|gallery)\/[\w]+)/i.test(
      parsed.pathname,
    )
  )
    return false;
  close();
  openText(url, redlib);
  return true;
};

/** The settings a post shares: its shown image's own, else what the post, its page or OP's comment says. */
export function usePostMetadata(props: { post?: RedditPost; image?: string }) {
  const detail = useRedditPost(() => props.post);
  const embedded = useRedditMetadata(() => props.image);
  const file = () => (props.image ? embedded.data?.metadata : undefined);
  const opComment = () => detail.data?.comments?.find((c) => c.op && c.metadata?.prompt)?.metadata;
  return () => file() ?? props.post?.metadata ?? detail.data?.post?.metadata ?? opComment();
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
        <span>·</span>
        <Posted created={props.comment.created} />
        <Show when={props.comment.score !== undefined}>
          <span class="flex shrink-0 items-center" title="Score">
            <Icon of={ArrowBigUp} class="size-3.5" />
            {compact(props.comment.score!)}
          </span>
        </Show>
      </p>
      <Rich
        html={props.comment.body}
        onOpen={follow(() => props.onLeave(), props.reddit.redlib())}
      />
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

/** The orders a post's comments go in, each with its opposite or the one most like it. */
const COMMENT_SORTS: SortChoice<CommentSort | "best">[][] = [
  [
    { value: "best", label: "Best" },
    { value: "top", label: "Top" },
  ],
  [{ value: "controversial", label: "Controversial" }],
  [
    { value: "new", label: "New" },
    { value: "old", label: "Old" },
  ],
  [{ value: "qa", label: "Q&A" }],
];

/**
 * Everything about a post beside its media, in the gallery viewer's order: its title, flair and
 * text, the prompt and settings it shares, where it came from, its file, then its comments.
 */
export function PostDetails(props: {
  post: RedditPost;
  reddit: Reddit;
  /** The image shown, whose file may carry its settings. */
  image?: string;
  /** The video shown, by the key its length is noted under. */
  clip?: string;
  /** The image's or video's size, where Reddit gives it. */
  size?: { width?: number; height?: number };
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
  const loraFacts = useLoraFacts();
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
  const counts = () => ({
    score: full()?.score ?? props.post.score,
    comments: full()?.comments ?? props.post.comments,
  });
  const place = (name: string, at: string): FactLink => ({
    href: `/browse/reddit${at}`,
    open: () => props.onOpen(at),
    title: name,
  });
  const length = () => (props.clip ? lengthOf(props.clip) : undefined);
  return (
    <div class="space-y-3">
      <TitleSection title={props.post.title}>
        <div class="mt-2 empty:hidden">
          <Flags post={props.post} comfy={metadata()?.tool === "ComfyUI"} />
        </div>
        <Show when={text()}>
          {(html) => (
            <LongText of={props.post.id} class="mt-2">
              <Rich html={html()} onOpen={follow(props.onLeave, props.reddit.redlib())} />
            </LongText>
          )}
        </Show>
        <Show when={props.post.link}>
          <TextLink
            href={props.post.link}
            target="_blank"
            rel="noreferrer"
            class="mt-2 block wrap-anywhere"
          >
            {props.post.link}
          </TextLink>
        </Show>
      </TitleSection>
      <Show when={metadata()?.prompt}>
        {(prompt) => (
          <PromptSection prompt={prompt()} negative={metadata()?.negative} of={props.post.id} />
        )}
      </Show>
      <FactSection
        title="Generation"
        rows={[
          ["Guidance", metadata()?.guidance],
          ["Made With", metadata()?.tool],
          ["Model", metadata()?.model],
          ["Sampler", metadata()?.sampler],
          ["Scheduler", metadata()?.scheduler],
          ["Seed", metadata()?.seed],
          ["Steps", metadata()?.steps],
        ]}
      />
      <LoraSection
        items={(metadata()?.resources ?? []).map((r) => ({
          name: r.name,
          ...loraFacts(r.name),
          strength: r.weight || undefined,
        }))}
      />
      <FactSection
        title="Origin"
        rows={[
          [
            "Author",
            props.post.author && `u/${props.post.author}`,
            props.post.author
              ? place(
                  `u/${props.post.author}`,
                  memberPath({ kind: "user", name: props.post.author }),
                )
              : undefined,
          ],
          ["Comments", compact(counts().comments)],
          [
            "From",
            "Reddit",
            {
              href: props.reddit.link(props.post),
              title: "Open on Reddit",
              open: () =>
                void window.open(props.reddit.link(props.post), "_blank", "noopener,noreferrer"),
            },
          ],
          ["Posted", dateTime(props.post.created * 1000)],
          ["Score", counts().score === undefined ? undefined : compact(counts().score!)],
          [
            "Subreddit",
            `r/${props.post.subreddit}`,
            place(`r/${props.post.subreddit}`, `/r/${props.post.subreddit}`),
          ],
        ]}
      />
      <FileSection
        rows={[
          [
            "Dimensions",
            props.size?.width ? `${props.size.width} × ${props.size.height}` : undefined,
          ],
          ["Length", length() ? duration(length()!) : undefined],
        ]}
      />
      <div ref={threadEl}>
        <DetailSection
          title="Comments"
          action={
            <SortMenu groups={COMMENT_SORTS} value={sort()} fallback="best" onChange={setSort} />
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
  const metadata = usePostMetadata(props);
  return (
    <Sheet
      open={props.open}
      tall
      placement="right"
      title="Post"
      onOpenChange={(o) => !o && props.onClose()}
      footer={
        <SheetBar
          offer={props.reddit.offer({ ...props.post, metadata: metadata() }, 0, props.onClose)}
        />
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
