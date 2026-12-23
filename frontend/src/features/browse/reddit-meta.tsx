// A Reddit post's meta: its flags, byline, age and counts, on cards and in the viewer.
import { ArrowBigUp, MessageSquare } from "lucide";
import { Show } from "solid-js";

import type { RedditPost } from "../../data/plugins/reddit/queries";
import { ago, compact, dateTime } from "../../lib/format";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Icon } from "../../ui/icon";
import { open } from "./reddit-state";
import { memberPath } from "./redlib";

/** Flags beside a post's title: NSFW, Spoiler, its flair and, given `comfy`, ComfyUI metadata. */
export const Flags = (props: { post: RedditPost; comfy?: boolean }) => (
  <Show when={props.post.nsfw || props.post.spoiler || props.post.flair || props.comfy}>
    <span class="flex flex-wrap gap-1">
      <Show when={props.post.nsfw}>
        <Chip tone="danger">NSFW</Chip>
      </Show>
      <Show when={props.post.spoiler}>
        <Chip tone="warning">Spoiler</Chip>
      </Show>
      <Show when={props.post.flair}>
        <Chip>{props.post.flair}</Chip>
      </Show>
      <Show when={props.comfy}>
        <Chip title="Has ComfyUI Metadata">Comfy</Chip>
      </Show>
    </span>
  </Show>
);

/** What a post holds, where it says more than a picture: a gallery's count, a video or a GIF. */
const holds = (p: RedditPost) => {
  const media = p.media ?? [];
  if (media.length > 1) return `Gallery of ${media.length}`;
  if (media[0]?.kind === "video") return "Video";
  if (media[0] && /\.gif(?:\?|$)/i.test(media[0].path)) return "GIF";
};

/** The separator between a meta line's parts, kept in its text. */
export const Dot = () => <span class="shrink-0 whitespace-pre"> · </span>;

/** When a post was made, as its age, with the date and time on hover. */
export const Posted = (props: { created: number }) => (
  <time
    class="shrink-0"
    datetime={new Date(props.created * 1000).toISOString()}
    title={dateTime(props.created * 1000)}
  >
    {ago(props.created * 1000)}
  </time>
);

/** A subreddit or user, opening its place here, or in a new tab from its address. */
const Place = (props: { name: string; place: string; onOpen: (place: string) => void }) => (
  <a
    href={`/browse/reddit${props.place}`}
    class="min-w-0 touch-target outline-none hover:text-foreground focus-visible:status-focused"
    onClick={(e: MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      props.onOpen(props.place);
    }}
  >
    {/* Cut here, as clipping the link would clip its touch target too. */}
    <span class="block truncate">{props.name}</span>
  </a>
);
/** One line, split: where and by whom a post was made on the left, what it holds and its age on the right. */
export const Byline = (props: { post: RedditPost; onOpen?: (place: string) => void }) => {
  const to = (place: string) => (props.onOpen ?? open)(place);
  return (
    <p class="flex w-full min-w-0 items-center text-xs text-muted tabular-nums">
      <Place name={`r/${props.post.subreddit}`} place={`/r/${props.post.subreddit}`} onOpen={to} />
      <Show when={props.post.author}>
        <Dot />
        <Place
          name={`u/${props.post.author}`}
          place={memberPath({ kind: "user", name: props.post.author })}
          onOpen={to}
        />
      </Show>
      <span class="ml-auto flex shrink-0 pl-3">
        <Show when={holds(props.post)}>
          {(what) => (
            <>
              {what()}
              <Dot />
            </>
          )}
        </Show>
        <Posted created={props.post.created} />
      </span>
    </p>
  );
};

/** A post's score and comments; given `onComments`, the comments open at a press. */
export const Counts = (props: { post: RedditPost; onComments?: () => void }) => (
  <span class="flex items-center gap-3 text-sm text-muted tabular-nums">
    <Show when={props.post.score !== undefined}>
      <span class="flex items-center gap-1" title="Score">
        <Icon of={ArrowBigUp} />
        {compact(props.post.score!)}
      </span>
    </Show>
    <Show
      when={props.onComments}
      fallback={
        <span class="flex items-center gap-1" title="Comments">
          <Icon of={MessageSquare} />
          {compact(props.post.comments)}
        </span>
      }
    >
      <Button
        variant="ghost"
        size="sm"
        aria-label="Comments"
        title="Comments"
        class="-mx-2 px-2 font-normal text-muted"
        onClick={() => props.onComments!()}
      >
        <Icon of={MessageSquare} />
        {compact(props.post.comments)}
      </Button>
    </Show>
  </span>
);
