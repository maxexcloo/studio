import type { JSX } from "@solidjs/web";
import { ChevronLeft, ChevronRight } from "lucide";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";

import { reducedMotion } from "../../lib/screen/motion";
import { Icon } from "../../ui/marks/icon";
import { PILL } from "../../ui/media/tile-corners";
import { InlineVideo } from "./inline-video";

/** What a card shows of one image or video: `video` plays it in place, unless it is veiled. */
export type Slide = {
  key: string;
  kind: "image" | "video";
  video?: { file: string; stream?: string; poster?: string };
  /** The pictures it shows (a video's poster alone), fetched while its neighbour shows. */
  ahead?: (string | undefined)[];
};

/** Steps a gallery on or back in place, at its side's middle. */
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
      "absolute inset-y-0 my-auto grid size-11 cursor-pointer place-items-center text-on-media outline-none [&>span]:focus-visible:status-focused-field",
      props.class,
    ]}
    onClick={() => props.onClick()}
  >
    <span class="grid size-8 place-items-center rounded-full bg-scrim">
      <Icon of={props.of} class="size-4" />
    </span>
  </button>
);

/**
 * A card's images and videos, one at a time in the box its card holds for them: a swipe, Previous
 * and Next or the arrow keys page through them, a press opens the one showing, and a video plays in
 * place, its corner opening it instead.
 */
export function InlineGallery(props: {
  slides: Slide[];
  /** Each slide's picture, filling it. */
  children: (index: () => number) => JSX.Element;
  onOpen: (index: number, e: MouseEvent) => void;
  onAt?: (index: number) => void;
}) {
  const [at, setAt] = createSignal(0);
  const count = () => props.slides.length;
  // The slides either side of the one showing are fetched ahead, so a swipe shows them at once; a
  // swipe past them or unmount drops what was still on its way.
  let fetching: HTMLImageElement[] = [];
  const abortPrefetch = () => {
    for (const img of fetching) if (!img.complete) img.src = "";
    fetching = [];
  };
  createEffect(
    () => [at() - 1, at() + 1].flatMap((i) => props.slides[i]?.ahead ?? []),
    (urls) => {
      abortPrefetch();
      fetching = urls.flatMap((src) => (src ? [Object.assign(new Image(), { src })] : []));
    },
  );
  onCleanup(abortPrefetch);
  let strip!: HTMLDivElement;
  const step = (by: number) =>
    strip.scrollTo({
      left: Math.max(0, Math.min(count() - 1, at() + by)) * strip.clientWidth,
      behavior: reducedMotion.matches ? "auto" : "smooth",
    });
  const name = (s: Slide, i: number) =>
    count() > 1 ? `Open ${i + 1} of ${count()}` : `Open ${s.kind === "video" ? "Video" : "Image"}`;
  return (
    <div
      class="relative size-full"
      onKeyDown={(e: KeyboardEvent) => {
        const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (!by || count() < 2 || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        e.stopPropagation();
        step(by);
      }}
    >
      <div
        data-paging
        ref={strip}
        class="flex size-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain no-scrollbar"
        onScroll={(e: Event) => {
          const el = e.currentTarget as HTMLElement;
          if (!el.clientWidth) return;
          const now = Math.round(el.scrollLeft / el.clientWidth);
          if (now === at()) return;
          setAt(now);
          props.onAt?.(now);
        }}
      >
        <For each={props.slides} keyed={(s) => s.key}>
          {(s, i) => {
            const near = () => Math.abs(i() - at()) <= 1;
            return (
              <Show
                when={s().video}
                fallback={
                  <button
                    type="button"
                    aria-label={name(s(), i())}
                    class="relative size-full shrink-0 cursor-pointer snap-center overflow-hidden outline-none focus-visible:status-focused-inset"
                    onClick={(e: MouseEvent) => props.onOpen(i(), e)}
                  >
                    <Show when={near()}>{props.children(i)}</Show>
                  </button>
                }
              >
                {(v) => (
                  <div class="relative size-full shrink-0 snap-center overflow-hidden">
                    <Show when={near()}>
                      {props.children(i)}
                      <InlineVideo
                        key={s().key}
                        file={v().file}
                        stream={v().stream}
                        poster={v().poster}
                        onExpand={(e) => props.onOpen(i(), e)}
                      />
                    </Show>
                  </div>
                )}
              </Show>
            );
          }}
        </For>
      </div>
      <Show when={count() > 1}>
        <span class={`${PILL} pointer-events-none absolute top-3 left-3`}>
          {at() + 1} of {count()}
        </span>
        <Show when={at() > 0}>
          <Step label="Previous" of={ChevronLeft} class="left-0" onClick={() => step(-1)} />
        </Show>
        <Show when={at() < count() - 1}>
          <Step label="Next" of={ChevronRight} class="right-0" onClick={() => step(1)} />
        </Show>
      </Show>
    </div>
  );
}
