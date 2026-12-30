import type { JSX } from "@solidjs/web";
import { Expand, Info, Shrink } from "lucide";
import { createSignal, For, onCleanup, Show } from "solid-js";

import { SHORTCUTS } from "../../lib/keys/shortcut-keys";
import { withKeys } from "../../lib/keys/shortcuts";
import { Icon } from "../marks/icon";
import { LoadingSign, useLoading } from "../marks/loading-sign";
import { MEDIA_CONTROL } from "../media/video-controls";
import { Clip, revealed, type ClipSource } from "./deck-clip";

/** What a deck's card shows: a picture, or a video over its still. */
export type DeckMedia = ClipSource & {
  kind: string;
  title: string;
  width?: number;
  height?: number;
  /** The picture, or a video's still. */
  still: string;
  /** Shows only until the still has loaded. */
  placeholder?: string;
  /** Stays under the still, showing also where that never loads. */
  thumbnail?: string;
};

type FaceProps = {
  title: string;
  /** Under the title; the row opens Details. */
  caption: string;
  /** Its LoRAs, on a third line. Given, even empty, the header keeps three lines' height. */
  loras?: string;
  media?: DeckMedia;
  /** Its clip plays, as the top card's does. */
  playing?: boolean;
  /** Its clip loads: the top card's and the next one's, once no card moves. */
  loaded?: boolean;
  /** Fetch priority for the card's image: high on top, low behind it. */
  priority?: "high" | "low";
  bare?: boolean;
  /** What lies over the media shows. */
  controls?: boolean;
  /** Full Screen: the media fills the screen with no header. */
  alone?: boolean;
  onImageTap?: (e: MouseEvent) => void;
  onWhy?: () => void;
  children?: JSX.Element;
};

/**
 * The most of a result cropping may hide, centred, for it to fill the card's box; a result whose
 * shape is further from the box's fits whole.
 */
const FILL_CROP = 0.15;

/** Whether media of this shape fills a box of that shape (width over height), within FILL_CROP. */
const fills = (media: Pick<DeckMedia, "width" | "height">, box: number) => {
  const ratio = media.width && media.height ? media.width / media.height : 0;
  return box > 0 && ratio > 0 && 1 - Math.min(ratio / box, box / ratio) <= FILL_CROP;
};

/**
 * A card: its title, its caption and its LoRAs on a line each above the result, which fills the
 * rest when its shape is close and otherwise fits inside it.
 */
export function CardFace(props: FaceProps) {
  const [box, setBox] = createSignal(0);
  let sizes: ResizeObserver | undefined;
  const measure = (el: HTMLDivElement) => {
    if (el.clientHeight) setBox(el.clientWidth / el.clientHeight);
    sizes = new ResizeObserver(([e]) => {
      const { inlineSize, blockSize } = e!.contentBoxSize[0]!;
      setBox(blockSize ? inlineSize / blockSize : 0);
    });
    sizes.observe(el);
  };
  onCleanup(() => sizes?.disconnect());
  return (
    <div class="flex size-full flex-col gap-1">
      <button
        type="button"
        aria-label="Details"
        data-page-swipe
        onClick={() => props.onWhy?.()}
        class={[
          "flex min-h-10 w-full shrink-0 items-center gap-2 rounded-sm py-1 pointer-coarse:min-h-11 px-(--media-text-inset) text-left text-sm transition-opacity duration-(--duration-base) focus-visible:status-focused",
          { "pointer-events-none opacity-0": props.bare, hidden: props.alone },
        ]}
      >
        <span
          class={[
            "flex min-w-0 flex-1 flex-col justify-center leading-snug",
            { "min-h-three-lines": props.loras !== undefined },
          ]}
        >
          <span class="block truncate font-semibold">{props.title}</span>
          <For each={[props.caption, props.loras].filter(Boolean)}>
            {(line) => (
              <span class="block truncate text-xs leading-snug text-muted tabular-nums">
                {line}
              </span>
            )}
          </For>
        </span>
        <Icon of={Info} class="size-5 shrink-0 text-muted" />
      </button>
      <div
        ref={measure}
        class={[
          "group/media relative min-h-0 flex-1 overflow-hidden",
          props.alone
            ? "bg-media"
            : // It runs to a phone's edges, so it keeps no corners there.
              "bg-surface shadow-raised md:rounded-lg",
        ]}
      >
        <Show when={props.media}>
          {(m) => (
            <div class="absolute inset-0" onClick={(e) => props.onImageTap?.(e)}>
              {/* A video plays over its still, which stays mounted: a new image can paint blank for a frame on WebKit. */}
              <Still
                media={m()}
                fill={fills(m(), box())}
                priority={props.priority}
                sign
                alone={props.alone}
              />
              <Show when={m().kind !== "image" && props.loaded}>
                <Clip
                  media={m()}
                  active={!!props.playing}
                  controls={!!props.controls}
                  fill={fills(m(), box())}
                  alone={props.alone}
                />
              </Show>
            </div>
          )}
        </Show>
        {props.children}
      </div>
    </div>
  );
}

// Decoded once loaded, even behind the top card, so it shows at once when its turn comes. Shows
// its thumbnail or placeholder while loading so there is never a blank flash, and says quietly while
// still loading (`sign`), a video's clip saying so itself.
export const Still = (props: {
  media: DeckMedia;
  fill?: boolean;
  sign?: boolean;
  alone?: boolean;
  priority?: "high" | "low";
}) => {
  const load = useLoading();
  const under = () => props.media.thumbnail || (load.loading() && props.media.placeholder);
  return (
    <>
      <Show when={under()}>
        {(src) => (
          <img
            src={src()}
            alt=""
            aria-hidden="true"
            draggable="false"
            class={[
              "pointer-events-none absolute inset-0 size-full select-none",
              props.fill ? "object-cover" : "object-contain",
            ]}
          />
        )}
      </Show>
      <img
        ref={(img) => {
          if (img.complete && img.naturalWidth > 0) load.image.onLoad();
        }}
        onLoad={(e) => {
          load.image.onLoad();
          void e.currentTarget.decode().catch(() => {});
        }}
        onError={(e) => {
          load.image.onError();
          e.currentTarget.hidden = true;
        }}
        src={props.media.still}
        alt={props.media.title}
        draggable="false"
        decoding="async"
        fetchpriority={props.priority}
        class={["relative size-full select-none", props.fill ? "object-cover" : "object-contain"]}
      />
      <Show when={props.sign && props.media.kind === "image" && load.loading()}>
        <LoadingSign class={props.alone ? "top-3 right-3" : "top-3 right-16"} />
      </Show>
    </>
  );
};

/** The media's top right corner: opens and leaves Full Screen. */
export const FullScreen = (props: { alone: boolean; controls: boolean; onToggle: () => void }) => (
  <button
    type="button"
    data-no-swipe
    aria-label={props.alone ? "Leave Full Screen" : "Full Screen"}
    title={withKeys(props.alone ? "Leave Full Screen" : "Full Screen", SHORTCUTS.Deck.alone.keys)}
    onClick={() => props.onToggle()}
    class={[MEDIA_CONTROL, "absolute top-3 right-3 z-(--layer-raised)", revealed(props.controls)]}
  >
    <Icon of={props.alone ? Shrink : Expand} class="size-5" />
  </button>
);
