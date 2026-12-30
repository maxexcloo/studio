import type { JSX } from "@solidjs/web";
import { Play } from "lucide";
import { createEffect, For, onCleanup, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { follow } from "../../lib/history/link";
import { reducedMotion } from "../../lib/screen/motion";
import { attached } from "../../lib/screen/ref";
import { Icon } from "../../ui/marks/icon";
import { Poster } from "../../ui/media/tile-media";
import { useOpenViewer } from "./viewer-link";

export const THUMB = "3.25rem";
/** The strip's height with the space the viewer leaves around it, which the media's own controls keep clear of. */
export const STRIP_HEIGHT = `calc(${THUMB} + var(--spacing) * 5)`;

/** Clamped thumbnail aspect ratio so narrow or panoramic items stay readable in the strip. */
export const thumbRatio = (width?: number, height?: number) =>
  `${Math.min(1.8, Math.max(0.55, width && height ? width / height : 1))}`;

/**
 * The horizontal thumbnail scroller shared by Studio's viewer strip and Browse's preview strip:
 * centres the active thumbnail on change and fades either end that has more items past it.
 */
export function StripRow(props: {
  /** Child index of the active thumbnail to scroll into view (negative skips). */
  at: number;
  hidden?: boolean;
  class?: string;
  children: JSX.Element;
}) {
  let el!: HTMLDivElement;
  let frame = 0;
  onCleanup(() => cancelAnimationFrame(frame));
  // Only an end with more past it fades; read once a frame while the strip scrolls.
  const edges = (d: HTMLElement) => {
    d.style.setProperty("--fade-start", d.scrollLeft > 1 ? "" : "0px");
    d.style.setProperty(
      "--fade-end",
      d.scrollLeft + d.clientWidth < d.scrollWidth - 1 ? "" : "0px",
    );
  };
  createEffect(
    () => props.at,
    (at) => {
      if (at < 0) return;
      const thumb = el.children[at] as HTMLElement | undefined;
      thumb?.scrollIntoView({
        inline: "center",
        block: "nearest",
        behavior: reducedMotion.matches ? "instant" : "smooth",
      });
      // Focus left on the thumbnail paged from would ring it beside the current one.
      if (el.contains(document.activeElement)) thumb?.focus({ preventScroll: true });
    },
  );
  return (
    <div
      ref={attached((d: HTMLDivElement) => {
        el = d;
        const observer = new ResizeObserver(() => edges(d));
        observer.observe(d);
        return () => observer.disconnect();
      })}
      onScroll={() => {
        frame ||= requestAnimationFrame(() => {
          frame = 0;
          edges(el);
        });
      }}
      data-strip
      class={[
        "fade-x flex gap-1 no-scrollbar overflow-x-auto overscroll-x-contain px-1 py-0.5",
        { hidden: props.hidden },
        props.class,
      ]}
      style={{ "--thumb": THUMB }}
    >
      {props.children}
    </div>
  );
}

const THUMB_BASE =
  "relative h-(--thumb) shrink-0 overflow-hidden rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-on-media";
// The gallery's selection ring, inside the thumbnail's edge.
const THUMB_ACTIVE =
  "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-2 after:ring-focus after:ring-inset";

/** One thumbnail inside `StripRow`: a link (`href`) or a button, with active ring and video badge. */
export function StripThumb(props: {
  src: string;
  label: string;
  active: boolean;
  video?: boolean;
  duration?: string;
  width?: number;
  height?: number;
  background?: string;
  href?: string;
  onPick: () => void;
  style?: JSX.CSSProperties;
}) {
  const cls = () => [THUMB_BASE, !props.background && "bg-default", props.active && THUMB_ACTIVE];
  const style = (): JSX.CSSProperties => ({
    background: props.background,
    "aspect-ratio": thumbRatio(props.width, props.height),
    ...props.style,
  });
  const body = () => (
    <>
      <span class={["absolute inset-0", { "opacity-60": !props.active }]}>
        <Poster src={props.src} />
      </span>
      <Show when={props.video}>
        <span class="absolute bottom-0.5 left-0.5 flex items-center gap-0.5 rounded-xl bg-scrim px-1.5 py-0.5 text-xs leading-4 font-medium text-on-media tabular-nums">
          <Icon of={Play} class="size-3 fill-current" />
          <Show when={props.duration}>{props.duration}</Show>
        </span>
      </Show>
    </>
  );
  return (
    <Show
      when={props.href}
      fallback={
        <button
          type="button"
          aria-label={props.label}
          aria-current={props.active ? "true" : undefined}
          onClick={() => props.onPick()}
          class={cls()}
          style={style()}
        >
          {body()}
        </button>
      }
    >
      {(href) => (
        <a
          href={href()}
          onClick={(e) => follow(e, () => props.onPick())}
          draggable="false"
          aria-label={props.label}
          aria-current={props.active ? "true" : undefined}
          class={cls()}
          style={style()}
        >
          {body()}
        </a>
      )}
    </Show>
  );
}

/** A row of small image thumbnails, each opening the viewer over the page and paging through the rest. It scrolls within its own width, so many never widen what holds it. */
export function ThumbStrip(props: { ids: number[]; size?: "sm" }) {
  const openViewer = useOpenViewer();
  return (
    <div class="flex max-w-full min-w-0 gap-1 overflow-x-auto overscroll-x-contain no-scrollbar">
      <For each={props.ids}>
        {(id) => (
          <a
            href={openViewer.href({ id, kind: "image" }, props.ids)}
            onClick={(e) => follow(e, () => openViewer({ id, kind: "image" }, props.ids))}
            draggable="false"
            aria-label="Open Result"
            class={[
              // Its focus ring sits inside its edge, over the picture, as the scroller would clip one around it.
              "relative shrink-0 overflow-hidden rounded-sm bg-default outline-none focus-visible:after:absolute focus-visible:after:inset-0 focus-visible:after:rounded-[inherit] focus-visible:after:status-focused-inset",
              props.size === "sm" ? "size-10" : "size-14",
            ]}
          >
            <img src={thumbUrl({ id })} alt="" loading="lazy" class="size-full object-cover" />
          </a>
        )}
      </For>
    </div>
  );
}
