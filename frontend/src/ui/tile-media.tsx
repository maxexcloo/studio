import { ImageOff } from "lucide";
import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js";

import { playWhileSeen, releaseVideo } from "../lib/play";
import { attached } from "../lib/ref";
import { scrolling } from "../lib/scrolling";
import { reducedMotion } from "../theme/motion";
import { Icon } from "./icon";

const RETRIES = 3;

/** Asks for a picture that failed again after 1, 2 and 4 s, each time afresh, so none comes from the cache. */
export function usePictureRetry() {
  const [tries, setTries] = createSignal(0);
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  return {
    tries,
    /** The picture's address for the try under way. */
    src: (url?: string) =>
      url && tries() ? `${url}${url.includes("?") ? "&" : "?"}retry=${tries()}` : url,
    /** Asks again in a while, or says it has given up. */
    again: () => {
      if (asked >= RETRIES) return false;
      timer = setTimeout(() => setTries(tries() + 1), 1000 * 2 ** asked++);
      return true;
    },
    /** Starts over at a try, as for another picture. */
    restart: (at: number) => {
      clearTimeout(timer);
      asked = 0;
      setTries(at);
    },
  };
}

/**
 * A tile's picture, or a video's still, filling the positioned box that clips it: a sheen crosses
 * the box until it loads, then it fades in. One of Studio's that fails is asked for again after 1, 2
 * and 4 s, and a mark stands in for one that never comes, so no tile is a blank box.
 */
export function Poster(props: {
  src?: string;
  class?: string;
  onLoad?: (img: HTMLImageElement) => void;
}) {
  const [loaded, setLoaded] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const retry = usePictureRetry();
  let prev = untrack(() => props.src);
  createEffect(
    () => props.src,
    (next) => {
      if (next === prev) return;
      prev = next;
      setLoaded(false);
      setFailed(false);
      retry.restart(0);
    },
  );
  return (
    <>
      <Show when={!loaded()}>
        <Show
          when={failed()}
          fallback={<span class="absolute inset-0 animate-shimmer overflow-hidden" />}
        >
          <span class="absolute inset-0 grid place-items-center text-muted">
            <Icon of={ImageOff} class="size-5" />
          </span>
        </Show>
      </Show>
      <img
        src={retry.src(props.src)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={(e: Event) => {
          setLoaded(true);
          props.onLoad?.(e.currentTarget as HTMLImageElement);
        }}
        onError={() => {
          if (!props.src?.startsWith("/") || !retry.again()) setFailed(true);
        }}
        class={[
          "size-full object-cover transition-[opacity,scale] duration-(--duration-base) ease-(--ease-out) select-none",
          { "scale-[0.985] opacity-0": !loaded() },
          props.class,
        ]}
      />
    </>
  );
}

/** The one tile a mouse rests on, so a second video never plays beside the first. */
const [hovered, setHovered] = createSignal<object | undefined>(undefined, { ownedWrite: true });

// A click on the tile itself opens it in the viewer, which plays its own copy over the tile: the
// tile's stops, until the mouse comes to it again. Its buttons (Like, More) leave it playing.
document.addEventListener(
  "click",
  (e) => (e.target as Element).closest?.("button") || setHovered(undefined),
  true,
);

/** Whether the device asks for less data: Data Saver, or a reduced-data preference. */
const savesData = () =>
  !!(navigator as { connection?: { saveData?: boolean } }).connection?.saveData ||
  matchMedia("(prefers-reduced-data: reduce)").matches;

/** Delay before hover-playing a tile video so sweeping across tiles doesn't fire aborted MP4 fetches. */
const HOVER_DELAY_MS = 160;

/**
 * A video tile's play on hover, which `HoverClip` shows: with a mouse only, one tile at a time, not
 * while anything scrolls, and never with Reduce Motion or data saving on. Touch never starts it.
 */
export function useHoverPlay(video: () => boolean) {
  const tile = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const leave = () => {
    clearTimeout(timer);
    timer = undefined;
    if (untrack(hovered) === tile) setHovered(undefined);
  };
  onCleanup(leave);
  return {
    playing: () => hovered() === tile && !scrolling(),
    enter: (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || !video() || reducedMotion.matches || savesData()) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        setHovered(tile);
      }, HOVER_DELAY_MS);
    },
    leave,
  };
}

/**
 * A video playing muted from its start over its tile's still while `playing` and seen. It mounts
 * only then, so a wall of tiles holds one video at most, and it goes as the mouse leaves.
 */
export function HoverClip(props: { src: string; playing: boolean }) {
  return (
    <Show when={props.playing}>
      <video
        ref={attached((v: HTMLVideoElement) => {
          const stop = playWhileSeen(v);
          return () => {
            stop();
            releaseVideo(v);
          };
        })}
        src={props.src}
        autoplay
        muted
        loop
        playsinline
        class="pointer-events-none absolute inset-0 size-full object-cover"
      />
    </Show>
  );
}
