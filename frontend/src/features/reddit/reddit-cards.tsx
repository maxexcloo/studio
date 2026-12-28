import {
  ArrowBigUp,
  Check,
  Download,
  EyeOff,
  Images,
  Link as LinkIcon,
  MessageSquare,
  Play,
  Type,
  WandSparkles,
} from "lucide";
import { createMemo, createSignal, Show } from "solid-js";

import type { RedditPost, RedditPostMedia } from "../../data/plugins/reddit/queries";
import { compact, duration } from "../../lib/format";
import { BarDivider } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { DISLIKE, Icon, LIKE } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { Ring, Tick } from "../../ui/selection-bar";
import { PILL, TileFoot, TileHead, TileMore } from "../../ui/tile-corners";
import { HoverClip, useHoverPlay, Poster } from "../../ui/tile-media";
import { CardLink } from "../browse/card-link";
import { lengthOf } from "../browse/clip-length";
import { InlineGallery } from "../browse/inline-gallery";
import { hideItem } from "../browse/offer";
import { Posted } from "../browse/posted";
import { BrowseThumbs, ComfyMark, ImportedMark, PromptMark } from "../browse/tile-thumbs";
import type { Reddit } from "./reddit-actions";
import { Byline, Counts, Flags } from "./reddit-meta";
import {
  allImported,
  flush,
  listing,
  setReading,
  shown as tiles,
  spot,
  veil,
} from "./reddit-state";
import { memberOf } from "./redlib";

/** A picture's shape once seen, capped LRU so masonry keeps its places without unbounded memory growth. */
const MAX_SHAPES = 1000;
const shapes = new Map<string, number>();
const [shapeTick, setShapeTick] = createSignal(0);
let shapeFrame = 0;
export const rememberShape = (path: string, ratio: number) => {
  const prev = shapes.get(path);
  if (prev !== undefined) shapes.delete(path);
  else if (shapes.size >= MAX_SHAPES) shapes.delete(shapes.keys().next().value!);
  shapes.set(path, ratio);
  if (prev === undefined || Math.abs(prev - ratio) > 0.02) {
    shapeFrame ||= requestAnimationFrame(() => {
      shapeFrame = 0;
      setShapeTick((n) => n + 1);
    });
  }
};
export const shapeVersion = () => shapeTick();
export const shapeOf = (m?: RedditPostMedia) =>
  m ? (m.width && m.height ? m.width / m.height : (shapes.get(m.path) ?? m.shape)) : undefined;
const domain = (link: string) =>
  URL.canParse(link) ? new URL(link).hostname.replace(/^www\./, "") : link;

/**
 * Listing tiles read embedded metadata parsed from post text directly rather than firing an
 * individual PNG download per tile; full PNG chunk probing runs when opened in viewer or review.
 */
function madeWithOf(post: RedditPost) {
  return post.metadata?.tool;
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
      <Poster
        src={props.src}
        class={[
          props.contain ? "object-contain!" : "",
          props.blurred ? "scale-110! blur-2xl" : "",
        ].join(" ")}
        onLoad={(el) => {
          setLoaded(true);
          if (el.naturalHeight) props.onShape?.(el.naturalWidth / el.naturalHeight);
        }}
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
      <span class={PILL}>
        <Icon of={EyeOff} class="size-3.5" />
        {props.of}
      </span>
    </span>
  </Show>
);

/** A tile's pills, top left as the gallery's: what it holds, then whether it has a prompt (or ComfyUI's) and is imported. */
function Pills(props: { post: RedditPost; madeWith?: string }) {
  const media = () => props.post.media ?? [];
  return (
    <>
      <Show when={media().length > 1}>
        <span class={PILL}>
          <Icon of={Images} />
          {media().length}
        </span>
      </Show>
      <Show when={media().length === 1 && media()[0]!.kind === "video"}>
        <span class={PILL} role="img" aria-label="Video" title="Video">
          <Icon of={Play} />
          <Show when={lengthOf(`${props.post.id}:0`)}>{(seconds) => duration(seconds())}</Show>
        </span>
      </Show>
      <span class={`${PILL} min-w-0 max-md:hidden`}>
        <span class="truncate">
          <Posted created={props.post.created} />
        </span>
      </span>
      <Show when={props.post.score !== undefined}>
        <span class={PILL} title="Score">
          <Icon of={ArrowBigUp} />
          {compact(props.post.score!)}
        </span>
      </Show>
      <Show when={props.post.comments}>
        <span class={PILL} title="Comments">
          <Icon of={MessageSquare} />
          {compact(props.post.comments)}
        </span>
      </Show>
      <Show when={props.madeWith}>
        <Show when={props.madeWith === "ComfyUI"} fallback={<PromptMark />}>
          <ComfyMark />
        </Show>
      </Show>
      <Show when={allImported(props.post)}>
        <ImportedMark />
      </Show>
    </>
  );
}

/** What stands in for a picture: a link's small preview, or the start of a text post. */
function Words(props: { post: RedditPost }) {
  return (
    <div class="flex size-full flex-col gap-2 p-3">
      <Icon of={props.post.link ? LinkIcon : Type} class="size-4 shrink-0 text-muted" />
      <p class="line-clamp-5 text-sm font-medium wrap-break-word">{props.post.title}</p>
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
 * A post as a tile, in the one tile layout (`ui/tile-corners.tsx`): badges top left, `⋯` top right, and Like
 * and Dislike bottom right. `square` crops it to a grid's square; a masonry keeps the picture's
 * own shape. Its link covers the tile, and the corners keep their own press.
 */
export function PostTile(props: CardProps & { square: boolean; fill?: boolean }) {
  const first = () => props.post.media?.[0];
  const src = () => first()?.thumbnail || props.post.preview;
  const [shape, setShape] = createSignal<number>();
  const ratio = () =>
    props.square ? 1 : src() ? Math.max(0.5, Math.min(2, shape() ?? shapeOf(first()) ?? 0.8)) : 1.2;
  const madeWith = () => madeWithOf(props.post);
  const saved = () => props.reddit.saved().has(props.post.id);
  // A lone video plays on hover, unless it is veiled.
  const video = () =>
    props.post.media?.length === 1 && first()!.kind === "video" && !veil(props.post);
  const clip = useHoverPlay(video);
  return (
    <article
      data-post={props.post.id}
      class={[
        "group relative overflow-hidden bg-surface md:rounded-tile",
        { "size-full": props.fill },
      ]}
      onPointerEnter={clip.enter}
      onPointerLeave={clip.leave}
    >
      <div
        class={["relative overflow-hidden bg-default", { "size-full": props.fill }]}
        style={props.fill ? undefined : { "aspect-ratio": String(ratio()) }}
      >
        <Show when={src()} fallback={<Words post={props.post} />}>
          <Picture
            src={src()}
            blurred={!!veil(props.post)}
            onShape={(r) => {
              const m = first();
              if (m && !props.square) {
                rememberShape(m.path, r);
                if (!props.fill) setShape(r);
              }
            }}
          />
          <Veil of={veil(props.post)} />
          <Show when={video()}>
            <HoverClip src={first()!.file} playing={clip.playing()} />
          </Show>
        </Show>
      </div>
      <CardLink
        href={props.reddit.link(props.post)}
        label={props.post.title}
        selecting={props.selecting}
        selected={props.selected}
        stretch
        onPress={() => props.onOpen()}
        // Its focus ring sits over the picture, inside the tile.
        class="after:ring-inset focus-visible:after:status-focused-field md:after:rounded-tile"
      />
      <span class="pointer-events-none absolute inset-0 z-2">
        <Show when={!props.selecting}>
          <TileHead
            shown={tiles().badges}
            badges={<Pills post={props.post} madeWith={madeWith()} />}
            actions={tiles().actions}
            more={<TileMore />}
          />
        </Show>
        <TileFoot
          // A post without a picture shows its words instead.
          caption={src() ? tiles().captions : "never"}
          title={props.post.title}
          detail={
            memberOf(spot().place) && !listing().everywhere && props.post.author
              ? `u/${props.post.author}`
              : `r/${props.post.subreddit}`
          }
          buttons={
            <Show when={!props.selecting}>
              <BrowseThumbs
                saved={saved()}
                actions={tiles().actions}
                onLike={() => props.reddit.toggleLike([props.post])}
                onDislike={() => hideItem(props.reddit.offer(props.post))}
              />
            </Show>
          }
        />
      </span>
      <Show when={props.selected}>
        <Ring flat={flush()} />
      </Show>
      <Show when={props.selecting}>
        <Tick on={props.selected} />
      </Show>
    </article>
  );
}

/** Reddit's HTML as plain text without invoking DOMParser on every rendered card. */
const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
  nbsp: " ",
};
const textOf = (html: string) =>
  html
    .replaceAll("</p>", " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&([a-zA-Z0-9#]+);/g, (m, k: string) => {
      if (k in ENTITIES) return ENTITIES[k]!;
      if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16) || 32);
      if (k.startsWith("#")) return String.fromCodePoint(parseInt(k.slice(1), 10) || 32);
      return m;
    })
    .replace(/\s+/g, " ")
    .trim();

/** A post as a card in one column: a gallery pages sideways in place, and its actions sit under it. */
export function PostCard(props: CardProps & { onOpenAt: (index: number) => void }) {
  const media = () => props.post.media ?? [];
  const [at, setAt] = createSignal(0);
  const [shape, setShape] = createSignal<number>();
  const madeWith = () => madeWithOf(props.post);
  const ratio = () => Math.max(0.75, Math.min(2, shape() ?? shapeOf(media()[0]) ?? 1));
  const excerpt = createMemo(() => (props.post.text ? textOf(props.post.text) : ""));
  const saved = () => props.reddit.saved().has(props.post.id);
  // What keeps its own press over the card's link, but for while selecting.
  const above = () => ({ "relative z-2": !props.selecting });
  const [busy, setBusy] = createSignal(false);
  const take = async () => {
    setBusy(true);
    try {
      await props.reddit.importAll(props.post);
    } finally {
      setBusy(false);
    }
  };
  return (
    <article
      data-post={props.post.id}
      class={[
        "relative overflow-hidden md:rounded-lg",
        props.selected ? "bg-default" : "bg-surface",
      ]}
    >
      <div class="space-y-2 px-4 py-3">
        {/* As tall as the tick, so selecting moves nothing. */}
        <div
          class={["flex min-h-6 items-center justify-between gap-3", above()]}
          inert={props.selecting}
        >
          <Byline post={props.post} />
          <Show when={props.selecting}>
            <Tick on={props.selected} inline />
          </Show>
        </div>
        {/* The title, its flags in line after it; it covers the card, so a press anywhere on it opens
            it, or while selecting chooses it. */}
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <CardLink
            href={props.reddit.link(props.post)}
            selecting={props.selecting}
            selected={props.selected}
            stretch
            onPress={() => props.onOpen()}
            class="min-w-0 text-left text-base font-medium wrap-break-word focus-visible:status-focused"
          >
            {props.post.title}
          </CardLink>
          <Flags post={props.post} comfy={madeWith() === "ComfyUI"} />
        </div>
      </div>
      <Show when={media().length}>
        <div
          class={["relative bg-default", above()]}
          style={{ "aspect-ratio": String(ratio()) }}
          inert={props.selecting}
        >
          <InlineGallery
            slides={media().map((m, i) => ({
              key: `${props.post.id}:${i}`,
              kind: m.kind === "video" ? "video" : "image",
              video:
                m.kind === "video" && !veil(props.post)
                  ? { file: m.file, stream: m.stream, poster: m.thumbnail }
                  : undefined,
              ahead: [m.thumbnail],
            }))}
            onAt={setAt}
            onOpen={(i) => props.onOpenAt(i)}
          >
            {(i) => (
              <Picture
                src={media()[i()]?.thumbnail}
                contain
                blurred={!!veil(props.post)}
                onShape={(r) => {
                  const m = media()[0];
                  if (!m || i() > 0) return;
                  rememberShape(m.path, r);
                  setShape(r);
                }}
              />
            )}
          </InlineGallery>
          <Veil of={veil(props.post)} />
        </div>
      </Show>
      <Show when={!media().length && (props.post.link || excerpt())}>
        <div class="flex gap-3 px-4 pb-1 text-sm">
          <div class="min-w-0 flex-1 space-y-1">
            <Show when={excerpt()}>
              <p class="line-clamp-4 wrap-break-word text-muted">{excerpt()}</p>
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
      <div class={["flex min-h-12 items-center gap-1 py-1 pr-1 pl-4", above()]}>
        <Counts
          post={props.post}
          onComments={
            props.selecting ? undefined : () => setReading({ post: props.post, comments: true })
          }
        />
        <span class="ml-auto" />
        <Show when={!props.selecting}>
          <Show when={media().length}>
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
          <Show when={props.post.metadata?.prompt}>
            <Button
              variant="ghost"
              label="Use Prompt"
              onClick={() =>
                props.reddit.usePrompt(
                  props.post.metadata!,
                  media()[0]?.kind === "video" ? "video" : "image",
                  { post: props.post, index: 0 },
                )
              }
            >
              <Icon of={WandSparkles} />
            </Button>
          </Show>
          <Show when={media().length || props.post.metadata?.prompt}>
            <BarDivider />
          </Show>
          <Button
            variant="ghost"
            label={saved() ? "Undo Like" : "Like"}
            aria-pressed={saved() ? "true" : "false"}
            data-mark
            onClick={() => props.reddit.toggleLike([props.post])}
          >
            <Icon of={LIKE} class={{ "fill-star text-star": saved() }} />
          </Button>
          <Button
            variant="ghost"
            label="Dislike"
            onClick={() => hideItem(props.reddit.offer(props.post, at()))}
          >
            <Icon of={DISLIKE} />
          </Button>
          <Menu
            label="Post"
            items={() => props.reddit.menu(props.post, at())}
            trigger={(p) => <MoreButton {...p} />}
          />
        </Show>
      </div>
      <Show when={props.selected}>
        <Ring />
      </Show>
    </article>
  );
}
