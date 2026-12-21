import {
  ArrowBigUp,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Ellipsis,
  EyeOff,
  Images,
  Link as LinkIcon,
  MessageSquare,
  Play,
  Sparkles,
  Type,
} from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { RedditPost, RedditPostMedia } from "../../data/plugins/reddit/queries";
import { ago, compact, dateTime } from "../../lib/format";
import { useRedditMetadata } from "../../queries/browse";
import { reducedMotion } from "../../theme/motion";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Ring, Tick } from "../../ui/selection-bar";
import { CardLink } from "./card-link";
import { InlineVideo } from "./inline-video";
import type { Reddit } from "./reddit-actions";
import { allImported, flush, listing, open, prefs, spot, veil } from "./reddit-state";
import { memberOf, memberPath } from "./redlib";

/** A picture's shape once seen, so a masonry keeps its places when tiles come back. */
const shapes = new Map<string, number>();
export const shapeOf = (m?: RedditPostMedia) =>
  m ? (m.width && m.height ? m.width / m.height : shapes.get(m.path)) : undefined;
const domain = (link: string) =>
  URL.canParse(link) ? new URL(link).hostname.replace(/^www\./, "") : link;

const BADGE =
  "flex h-6 items-center gap-1 rounded-full bg-scrim px-2 text-xs text-on-media tabular-nums [&_svg]:size-3";

/** The tool whose settings a post lists or its image's file carries, asked once its picture shows; only PNGs can. */
function useMadeWith(post: () => RedditPost, ready: () => boolean) {
  const png = () => {
    const first = post().media?.[0];
    return ready() && first?.kind === "image" && /\.png(?:\?|$)/.test(first.path)
      ? first.path
      : undefined;
  };
  const embedded = useRedditMetadata(png);
  return () => post().metadata?.tool ?? (png() ? embedded.data?.metadata?.tool : undefined);
}

/** A post's picture, fading in over the space it holds, blurred while it is veiled; `full` sharpens it. */
function Picture(props: {
  src?: string;
  full?: string;
  contain?: boolean;
  blurred?: boolean;
  onShape?: (ratio: number) => void;
}) {
  const [loaded, setLoaded] = createSignal(false);
  return (
    <>
      <img
        src={props.src}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={(e: Event) => {
          const el = e.currentTarget as HTMLImageElement;
          setLoaded(true);
          if (el.naturalHeight) props.onShape?.(el.naturalWidth / el.naturalHeight);
        }}
        class={[
          "size-full transition-[opacity,scale] duration-(--duration-base) ease-(--ease-out)",
          props.contain ? "object-contain" : "object-cover",
          {
            "opacity-0": !loaded(),
            "scale-[0.985]": !loaded() && !props.blurred,
            "scale-110 blur-2xl": !!props.blurred,
          },
        ]}
      />
      <Show when={loaded() && !props.blurred && props.full}>
        <img
          src={props.full}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          class="absolute inset-0 size-full object-contain"
        />
      </Show>
    </>
  );
}

const Veil = (props: { of?: string }) => (
  <Show when={props.of}>
    <span class="pointer-events-none absolute inset-0 grid place-items-center">
      <span class={BADGE}>
        <Icon of={EyeOff} />
        {props.of}
      </span>
    </span>
  </Show>
);

/** What a tile says over its picture's foot: what it holds, then whether it has a prompt (or ComfyUI's) and is imported. */
function Badges(props: { post: RedditPost; madeWith?: string }) {
  const media = () => props.post.media ?? [];
  return (
    <div class="pointer-events-none absolute inset-x-(--tile-inset) bottom-(--tile-inset) flex items-center gap-1">
      <Show when={media().length > 1}>
        <span class={BADGE}>
          <Icon of={Images} />
          {media().length}
        </span>
      </Show>
      <Show when={media().length === 1 && media()[0]!.kind === "video"}>
        <span class={BADGE}>
          <Icon of={Play} />
        </span>
      </Show>
      <span class="ml-auto" />
      <Show when={props.madeWith}>
        <Show
          when={props.madeWith === "ComfyUI"}
          fallback={
            <span class={BADGE} role="img" aria-label="Has a Prompt" title="Has a Prompt">
              <Icon of={Sparkles} />
            </span>
          }
        >
          <span class={BADGE} title="Has ComfyUI Metadata">
            Comfy
          </span>
        </Show>
      </Show>
      <Show when={allImported(props.post)}>
        <span class={BADGE} role="img" aria-label="Imported" title="Imported">
          <Icon of={Check} />
        </span>
      </Show>
    </div>
  );
}

/** What stands in for a picture: a link's small preview, or the start of a text post. */
function Words(props: { post: RedditPost }) {
  return (
    <div class="flex size-full flex-col gap-2 p-3">
      <Icon of={props.post.link ? LinkIcon : Type} class="size-4 shrink-0 text-muted" />
      <p class="line-clamp-5 text-sm font-medium">{props.post.title}</p>
      <Show when={props.post.link}>
        <p class="truncate text-xs text-muted">{domain(props.post.link!)}</p>
      </Show>
    </div>
  );
}

export type CardProps = {
  post: RedditPost;
  reddit: Reddit;
  selecting: boolean;
  selected: boolean;
  onOpen: () => void;
};

/**
 * A post as a tile: its first picture, badges over its foot and Save in its corner. `square` crops
 * it to a grid's square; a masonry keeps the picture's own shape.
 */
export function PostTile(props: CardProps & { square: boolean }) {
  const first = () => props.post.media?.[0];
  const src = () => first()?.thumbnail || props.post.preview;
  const [shape, setShape] = createSignal<number>();
  const ratio = () =>
    props.square ? 1 : src() ? Math.max(0.5, Math.min(2, shape() ?? shapeOf(first()) ?? 0.8)) : 1.2;
  const [shown, setShown] = createSignal(false);
  const madeWith = useMadeWith(() => props.post, shown);
  const saved = () => props.reddit.saved().has(props.post.id);
  return (
    <article
      data-post={props.post.id}
      class="group relative overflow-hidden bg-surface md:rounded-tile"
    >
      <CardLink
        href={props.reddit.link(props.post)}
        label={props.post.title}
        selecting={props.selecting}
        selected={props.selected}
        onPress={() => props.onOpen()}
        class={[
          "w-full text-left",
          // Edge to edge, its focus ring sits over the picture.
          flush()
            ? "after:pointer-events-none after:absolute after:inset-0 after:ring-inset focus-visible:after:ring-2 focus-visible:after:ring-focus"
            : "focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset md:rounded-tile",
        ].join(" ")}
      >
        <div
          class="relative overflow-hidden bg-default"
          style={{ "aspect-ratio": String(ratio()) }}
        >
          <Show when={src()} fallback={<Words post={props.post} />}>
            <Picture
              src={src()}
              blurred={!!veil(props.post)}
              onShape={(r) => {
                setShown(true);
                const m = first();
                if (m && !props.square) {
                  shapes.set(m.path, r);
                  setShape(r);
                }
              }}
            />
            <Veil of={veil(props.post)} />
          </Show>
          <Badges post={props.post} madeWith={madeWith()} />
        </div>
        <Show when={prefs.titles}>
          <div class="p-2">
            <Show when={src()}>
              <p class="line-clamp-2 text-sm">{props.post.title}</p>
            </Show>
            <p class="flex items-center text-xs text-muted tabular-nums">
              <span class="min-w-0 truncate">
                {memberOf(spot().place) && !listing().everywhere && props.post.author
                  ? `u/${props.post.author}`
                  : `r/${props.post.subreddit}`}
              </span>
              <Dot />
              <Posted created={props.post.created} />
              <Show when={props.post.score !== undefined}>
                <span class="ml-auto flex shrink-0 items-center pl-1">
                  <Icon of={ArrowBigUp} class="size-3.5" />
                  {compact(props.post.score!)}
                </span>
              </Show>
            </p>
          </div>
        </Show>
      </CardLink>
      <Show when={props.selected}>
        <Ring flat={flush()} />
      </Show>
      <Show when={!props.selecting} fallback={<Tick on={props.selected} />}>
        <button
          type="button"
          aria-label={saved() ? "Saved" : "Save"}
          aria-pressed={saved() ? "true" : "false"}
          title={saved() ? "Saved" : "Save"}
          onClick={() => props.reddit.toggleSaved(props.post)}
          class={[
            "absolute top-0 right-0 grid size-11 cursor-pointer place-items-center text-on-media outline-none transition-opacity duration-(--duration-fast) focus-visible:opacity-100",
            { "[@media(hover:hover)]:opacity-0 group-hover:opacity-100!": !saved() },
          ]}
        >
          <span
            class={[
              "grid size-8 place-items-center rounded-full",
              saved() ? "bg-accent text-accent-foreground" : "bg-scrim",
            ]}
          >
            <Icon of={Bookmark} class={["size-4", { "fill-current": saved() }]} />
          </span>
        </button>
      </Show>
    </article>
  );
}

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
const Dot = () => <span class="shrink-0 whitespace-pre"> · </span>;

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
    href={`?reddit=${props.name}`}
    class="min-w-0 content-center truncate outline-none hover:text-foreground focus-visible:status-focused pointer-coarse:min-h-11"
    onClick={(e: MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      props.onOpen(props.place);
    }}
  >
    {props.name}
  </a>
);
/** Where, by whom, what and when a post was made, on one line: `r/sub · u/author · Video · 3h`. */
export const Byline = (props: { post: RedditPost; onOpen?: (place: string) => void }) => {
  const to = (place: string) => (props.onOpen ?? open)(place);
  return (
    <p class="flex min-w-0 items-center text-xs text-muted tabular-nums">
      <Place name={`r/${props.post.subreddit}`} place={`/r/${props.post.subreddit}`} onOpen={to} />
      <Show when={props.post.author}>
        <Dot />
        <Place
          name={`u/${props.post.author}`}
          place={memberPath({ kind: "user", name: props.post.author })}
          onOpen={to}
        />
      </Show>
      <Show when={holds(props.post)}>
        {(what) => (
          <>
            <Dot />
            <span class="shrink-0">{what()}</span>
          </>
        )}
      </Show>
      <Dot />
      <Posted created={props.post.created} />
    </p>
  );
};

/** A post's score and comments. */
export const Counts = (props: { post: RedditPost }) => (
  <span class="flex items-center gap-3 text-sm text-muted tabular-nums">
    <Show when={props.post.score !== undefined}>
      <span class="flex items-center gap-1" title="Score">
        <Icon of={ArrowBigUp} />
        {compact(props.post.score!)}
      </span>
    </Show>
    <span class="flex items-center gap-1" title="Comments">
      <Icon of={MessageSquare} />
      {compact(props.post.comments)}
    </span>
  </span>
);

/** Steps a post's gallery on or back in place, at its side's middle. */
const Step = (props: {
  label: string;
  of: typeof ChevronLeft;
  class: string;
  onClick: () => void;
}) => (
  <button
    type="button"
    aria-label={props.label}
    title={props.label}
    class={[
      "absolute inset-y-0 my-auto grid size-11 cursor-pointer place-items-center text-on-media outline-none [&>span]:focus-visible:ring-2 [&>span]:focus-visible:ring-focus",
      props.class,
    ]}
    onClick={() => props.onClick()}
  >
    <span class="grid size-8 place-items-center rounded-full bg-scrim">
      <Icon of={props.of} class="size-4" />
    </span>
  </button>
);

/** Reddit's HTML as its text alone. */
const textOf = (html: string) =>
  new DOMParser().parseFromString(html.replaceAll("</p>", "</p> "), "text/html").body.textContent;

/** A post as a card in one column: a gallery pages sideways in place, and its actions sit under it. */
export function PostCard(props: CardProps & { onOpenAt: (index: number) => void }) {
  const media = () => props.post.media ?? [];
  const [at, setAt] = createSignal(0);
  let strip!: HTMLDivElement;
  // A gallery steps on in place; the viewer opens on the one showing.
  const step = (by: number) =>
    strip.scrollTo({
      left: (at() + by) * strip.clientWidth,
      behavior: reducedMotion.matches ? "auto" : "smooth",
    });
  const [shape, setShape] = createSignal<number>();
  const madeWith = useMadeWith(
    () => props.post,
    () => shape() !== undefined,
  );
  const ratio = () => Math.max(0.75, Math.min(2, shape() ?? shapeOf(media()[0]) ?? 1));
  const excerpt = createMemo(() => (props.post.text ? textOf(props.post.text) : ""));
  const saved = () => props.reddit.saved().has(props.post.id);
  // What keeps its own press over the card's link, but for while selecting.
  const above = () => ({ "relative z-2": !props.selecting });
  const [busy, setBusy] = createSignal(false);
  const take = async () => {
    setBusy(true);
    await props.reddit.importAll(props.post);
    setBusy(false);
  };
  return (
    <article
      data-post={props.post.id}
      class={[
        "relative overflow-hidden md:rounded-lg",
        props.selected ? "bg-default" : "bg-surface",
      ]}
    >
      <div class="space-y-1.5 px-4 pt-3 pb-3">
        <div class={["flex items-center justify-between gap-3", above()]} inert={props.selecting}>
          <Byline post={props.post} />
          <Show when={props.selecting}>
            <Tick on={props.selected} inline />
          </Show>
        </div>
        {/* It covers the card, so a press anywhere on it opens it, or while selecting chooses it. */}
        <CardLink
          href={props.reddit.link(props.post)}
          selecting={props.selecting}
          selected={props.selected}
          stretch
          onPress={() => props.onOpen()}
          class="w-full text-left text-base font-medium wrap-break-word focus-visible:status-focused"
        >
          {props.post.title}
        </CardLink>
        <Flags post={props.post} comfy={madeWith() === "ComfyUI"} />
      </div>
      <Show when={media().length}>
        <div
          class={["relative bg-default", above()]}
          style={{ "aspect-ratio": String(ratio()) }}
          inert={props.selecting}
        >
          <div
            data-paging
            ref={strip}
            class="flex size-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain no-scrollbar"
            onScroll={(e: Event) => {
              const el = e.currentTarget as HTMLElement;
              setAt(Math.round(el.scrollLeft / el.clientWidth));
            }}
          >
            <For each={media()} keyed={(m) => m.path}>
              {(m, i) => {
                const picture = () => (
                  <Picture
                    src={m().thumbnail}
                    full={m().kind === "image" ? m().file : undefined}
                    contain
                    blurred={!!veil(props.post)}
                    onShape={(r) => {
                      if (i() > 0) return;
                      shapes.set(m().path, r);
                      setShape(r);
                    }}
                  />
                );
                return (
                  <Show
                    when={m().kind === "video" && !veil(props.post)}
                    fallback={
                      <button
                        type="button"
                        aria-label={
                          media().length > 1
                            ? `Open ${i() + 1} of ${media().length}`
                            : `Open ${m().kind === "video" ? "Video" : "Image"}`
                        }
                        class="relative size-full shrink-0 cursor-pointer snap-center overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
                        onClick={() => props.onOpenAt(i())}
                      >
                        {picture()}
                      </button>
                    }
                  >
                    {/* A video plays where it is; its corner opens the viewer. */}
                    <div class="relative size-full shrink-0 snap-center overflow-hidden">
                      {picture()}
                      <InlineVideo
                        key={`${props.post.id}:${i()}`}
                        file={m().file}
                        stream={m().stream}
                        poster={m().thumbnail}
                        onExpand={() => props.onOpenAt(i())}
                      />
                    </div>
                  </Show>
                );
              }}
            </For>
          </div>
          <Veil of={veil(props.post)} />
          <Show when={media().length > 1}>
            <span class={`${BADGE} pointer-events-none absolute right-3 bottom-3`}>
              {at() + 1} / {media().length}
            </span>
            <Show when={at() > 0}>
              <Step label="Previous" of={ChevronLeft} class="left-0" onClick={() => step(-1)} />
            </Show>
            <Show when={at() < media().length - 1}>
              <Step label="Next" of={ChevronRight} class="right-0" onClick={() => step(1)} />
            </Show>
          </Show>
        </div>
      </Show>
      <Show when={!media().length && (props.post.link || excerpt())}>
        <div class="flex gap-3 px-4 pb-1 text-sm">
          <div class="min-w-0 flex-1 space-y-1">
            <Show when={excerpt()}>
              <p class="line-clamp-4 text-muted">{excerpt()}</p>
            </Show>
            <Show when={props.post.link}>
              <a
                href={props.post.link}
                target="_blank"
                rel="noreferrer"
                class={["flex items-center gap-1 text-muted hover:text-foreground", above()]}
              >
                <Icon of={LinkIcon} class="size-3.5" />
                <span class="truncate">{domain(props.post.link!)}</span>
              </a>
            </Show>
          </div>
          <Show when={props.post.preview}>
            <div class="size-16 shrink-0 overflow-hidden rounded-sm bg-default">
              <Picture src={props.post.preview} blurred={!!veil(props.post)} />
            </div>
          </Show>
        </div>
      </Show>
      <div class={["flex min-h-12 items-center gap-1 pr-1 pl-4", above()]}>
        <Counts post={props.post} />
        <span class="ml-auto" />
        <Show when={!props.selecting}>
          <Show when={props.post.metadata?.prompt}>
            <Button
              variant="ghost"
              label="Use Prompt"
              onClick={() => props.reddit.usePrompt(props.post.metadata!)}
            >
              <Icon of={Sparkles} />
            </Button>
          </Show>
          <Show when={media().length}>
            <Button
              variant="ghost"
              label={allImported(props.post) ? "Imported" : "Import"}
              disabled={busy() || allImported(props.post)}
              onClick={() => void take()}
            >
              <Show when={!busy()} fallback={<Spinner />}>
                <Icon of={allImported(props.post) ? Check : Download} />
              </Show>
            </Button>
          </Show>
          <Button
            variant="ghost"
            label={saved() ? "Saved" : "Save"}
            aria-pressed={saved() ? "true" : "false"}
            onClick={() => props.reddit.toggleSaved(props.post)}
          >
            <Icon of={Bookmark} class={{ "fill-current": saved() }} />
          </Button>
          <Menu
            label="Post"
            items={props.reddit.menu(props.post, at())}
            trigger={(p) => (
              <Button {...p} variant="ghost" label="More">
                <Icon of={Ellipsis} />
              </Button>
            )}
          />
        </Show>
      </div>
      <Show when={props.selected}>
        <Ring />
      </Show>
    </article>
  );
}
