import {
  ArrowBigUp,
  Bookmark,
  Check,
  Download,
  Ellipsis,
  EyeOff,
  Images,
  Link as LinkIcon,
  Play,
  Sparkles,
  Type,
  WandSparkles,
} from "lucide";
import { createMemo, createSignal, Show } from "solid-js";

import type { RedditPost, RedditPostMedia } from "../../data/plugins/reddit/queries";
import { compact } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { useRedditMetadata } from "../../queries/browse";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Ring, Tick } from "../../ui/selection-bar";
import { PILL } from "../gallery/clip";
import { TileActions } from "../gallery/tile-actions";
import { CardLink } from "./card-link";
import { InlineGallery } from "./inline-gallery";
import type { Reddit } from "./reddit-actions";
import { Byline, Counts, Dot, Flags, Posted } from "./reddit-meta";
import { allImported, flush, listing, prefs, setReading, spot, veil } from "./reddit-state";
import { memberOf } from "./redlib";

/** A picture's shape once seen, so a masonry keeps its places when tiles come back. */
const shapes = new Map<string, number>();
export const shapeOf = (m?: RedditPostMedia) =>
  m ? (m.width && m.height ? m.width / m.height : shapes.get(m.path)) : undefined;
const domain = (link: string) =>
  URL.canParse(link) ? new URL(link).hostname.replace(/^www\./, "") : link;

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
    <span class="pointer-events-none absolute top-(--tile-inset) left-(--tile-inset) flex max-w-[calc(100%-2.75rem)] items-center gap-1 [&_svg]:size-3.5">
      <Show when={media().length > 1}>
        <span class={PILL}>
          <Icon of={Images} />
          {media().length}
        </span>
      </Show>
      <Show when={media().length === 1 && media()[0]!.kind === "video"}>
        <span class={PILL} role="img" aria-label="Video" title="Video">
          <Icon of={Play} />
        </span>
      </Show>
      <Show when={props.madeWith}>
        <Show
          when={props.madeWith === "ComfyUI"}
          fallback={
            <span class={PILL} role="img" aria-label="Has Prompt" title="Has Prompt">
              <Icon of={Sparkles} />
            </span>
          }
        >
          <span class={PILL} title="Has ComfyUI Metadata">
            Comfy
          </span>
        </Show>
      </Show>
      <Show when={allImported(props.post)}>
        <span class={PILL} role="img" aria-label="Imported" title="Imported">
          <Icon of={Check} />
        </span>
      </Show>
    </span>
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
 * A post as a tile, its corners as the gallery's: pills top left, `⋯` top right on desktop and Save
 * bottom right, where Like sits. `square` crops it to a grid's square; a masonry keeps the picture's
 * own shape. Its link covers the tile, and the corners keep their own press.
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
      <div class="relative overflow-hidden bg-default" style={{ "aspect-ratio": String(ratio()) }}>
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
        <Show when={!props.selecting}>
          <Pills post={props.post} madeWith={madeWith()} />
          <span class="pointer-events-none absolute inset-0 z-2 [&_button]:pointer-events-auto">
            <Show when={desktop()}>
              <TileActions />
            </Show>
            {/* A phone's tile stays quiet: only a saved post's mark shows. */}
            <Show when={desktop() || saved()}>
              <button
                type="button"
                aria-label={saved() ? "Saved" : "Save"}
                aria-pressed={saved() ? "true" : "false"}
                title={saved() ? "Saved" : "Save"}
                onClick={() => props.reddit.toggleSaved(props.post)}
                class="absolute right-0.5 bottom-0.5 grid h-9 w-8 cursor-pointer place-items-center rounded-full text-on-media outline-none pointer-coarse:size-11 [&>span]:focus-visible:ring-2 [&>span]:focus-visible:ring-focus"
              >
                <span
                  class={[
                    "grid size-7 place-items-center rounded-full",
                    saved() ? "bg-accent text-accent-foreground" : "bg-scrim hover:bg-shade/75",
                  ]}
                >
                  <Icon of={Bookmark} class={["size-3.5", { "fill-current": saved() }]} />
                </span>
              </button>
            </Show>
          </span>
        </Show>
      </div>
      <div class={prefs.titles ? "p-2" : undefined}>
        <CardLink
          href={props.reddit.link(props.post)}
          label={props.post.title}
          selecting={props.selecting}
          selected={props.selected}
          stretch
          onPress={() => props.onOpen()}
          // Its focus ring sits over the picture, inside the tile.
          class="text-left text-sm after:ring-inset focus-visible:after:ring-2 focus-visible:after:ring-focus md:after:rounded-tile"
        >
          <Show when={prefs.titles && src()}>
            <span class="line-clamp-2">{props.post.title}</span>
          </Show>
        </CardLink>
        <Show when={prefs.titles}>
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
        </Show>
      </div>
      <Show when={props.selected}>
        <Ring flat={flush()} />
      </Show>
      <Show when={props.selecting}>
        <Tick on={props.selected} />
      </Show>
    </article>
  );
}

/** Reddit's HTML as its text alone. */
const textOf = (html: string) =>
  new DOMParser().parseFromString(html.replaceAll("</p>", "</p> "), "text/html").body.textContent;

/** A post as a card in one column: a gallery pages sideways in place, and its actions sit under it. */
export function PostCard(props: CardProps & { onOpenAt: (index: number) => void }) {
  const media = () => props.post.media ?? [];
  const [at, setAt] = createSignal(0);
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
          <InlineGallery
            slides={media().map((m, i) => ({
              key: `${props.post.id}:${i}`,
              kind: m.kind === "video" ? "video" : "image",
              video:
                m.kind === "video" && !veil(props.post)
                  ? { file: m.file, stream: m.stream, poster: m.thumbnail }
                  : undefined,
            }))}
            onAt={setAt}
            onOpen={(i) => props.onOpenAt(i)}
          >
            {(i) => (
              <Picture
                src={media()[i()]?.thumbnail}
                full={media()[i()]?.kind === "image" ? media()[i()]!.file : undefined}
                contain
                blurred={!!veil(props.post)}
                onShape={(r) => {
                  if (i() > 0) return;
                  shapes.set(media()[0]!.path, r);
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
        <Counts
          post={props.post}
          onComments={
            props.selecting ? undefined : () => setReading({ post: props.post, comments: true })
          }
        />
        <span class="ml-auto" />
        <Show when={!props.selecting}>
          <Show when={props.post.metadata?.prompt}>
            <Button
              variant="ghost"
              label="Use Prompt"
              onClick={() => props.reddit.usePrompt(props.post.metadata!)}
            >
              <Icon of={WandSparkles} />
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
