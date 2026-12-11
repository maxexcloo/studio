import type { JSX } from "@solidjs/web";
import { Check, Play, Star, Volume2, VolumeX } from "lucide";
import { createEffect, createSignal, For, Show } from "solid-js";
import type { DreamCard, StoreMedia } from "studio-web/types";

import { fileUrl, posterUrl, thumbUrl } from "../../api/media";
import { duration } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { Icon } from "../../ui/icon";
import { prefs, savePrefs } from "./state";
import type { Mark } from "./verdict";

const SOURCES: Record<string, string> = {
  animate: "Animates an image",
  comparison: "Comparison",
  explore: "New ground",
  extend: "Continues a kept clip",
  love: "From a Like",
  project: "Project",
  remaster: "Remasters a kept clip",
  revisit: "Revisits a liked image",
  series: "Series from a liked image",
  steer: "More like this",
  taste: "Familiar ground",
};
export const sourceLabel = (card: DreamCard) => SOURCES[card.source] ?? "Dream";
export const modelOf = (card: DreamCard) => card.jobs?.[0]?.model;
/** The caption under a card's prompt: its model and why it is here. */
export const captionOf = (card: DreamCard, project?: string) =>
  [modelOf(card), whyLine(card, project)].filter(Boolean).join(" · ");
/** Dream's own review of the card's results against its project brief: their mean score out of 10. */
export const aiScore = (card: DreamCard) => {
  const scores = (card.choices ?? []).flatMap((c) => c.aiScore ?? []);
  return scores.length ? (scores.reduce((a, b) => a + b) / scores.length).toFixed(1) : undefined;
};
/** The one-line Why: source, project and Dream's own score. */
export const whyLine = (card: DreamCard, project?: string) =>
  [sourceLabel(card), project, aiScore(card)].filter(Boolean).join(" · ");

type FaceProps = {
  prompt: string;
  /** Beside the prompt; the row opens Details. */
  caption: string;
  media: StoreMedia[];
  /** The shown take's width over height. */
  ratio: number;
  /** The top card: it plays, takes are interactive and chrome can hide. */
  front?: boolean;
  focus?: number;
  marks?: Record<number, Mark>;
  bare?: boolean;
  onTake?: (i: number) => void;
  onScrub?: (i: number) => void;
  onImageTap?: (e: MouseEvent) => void;
  onWhy?: () => void;
  children?: JSX.Element;
};

/** A card: one row above the media with the prompt and Why, the shown take unobstructed below it and the takes over its bottom edge. */
export function CardFace(props: FaceProps) {
  const shown = () => props.media[Math.min(props.focus ?? 0, props.media.length - 1)];
  const mark = (m: StoreMedia): Mark => props.marks?.[m.id] ?? {};
  const scrub = (e: PointerEvent) => {
    if (!e.buttons) return;
    const take = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>("[data-take]");
    if (take) props.onScrub?.(Number(take.dataset.take));
  };
  return (
    <div class="flex size-full flex-col gap-1">
      <button
        type="button"
        aria-label="Details"
        onClick={() => props.onWhy?.()}
        class={[
          "flex h-8 w-full shrink-0 items-center gap-2 rounded-sm text-left text-sm transition-opacity duration-(--duration-base) focus-visible:status-focused",
          { "pointer-events-none opacity-0": props.bare },
        ]}
      >
        <span class="min-w-0 flex-1 truncate">{props.prompt}</span>
        <span class="max-w-[45%] shrink-0 truncate text-xs text-muted">{props.caption}</span>
      </button>
      <div class="grid min-h-0 flex-1 justify-center" style={{ "container-type": "size" }}>
        <div
          class="relative max-h-full overflow-hidden rounded-lg bg-surface shadow-[0_12px_40px_rgb(0_0_0/0.35)]"
          style={
            desktop()
              ? {
                  width: `min(100cqw, 100cqh * ${props.ratio})`,
                  "aspect-ratio": String(props.ratio),
                }
              : { width: "100cqw", height: `min(100cqh, 100cqw / ${props.ratio})` }
          }
        >
          <Show when={shown()}>
            {(m) => (
              <div class="absolute inset-0" onClick={(e) => props.onImageTap?.(e)}>
                <Show when={m().kind === "video" && props.front} fallback={<Still media={m()} />}>
                  <Clip media={m()} raised={props.media.length > 1} />
                </Show>
              </div>
            )}
          </Show>
          {props.children}
          <Show when={props.media.length > 1}>
            <div
              onPointerMove={scrub}
              class={[
                "absolute inset-x-0 bottom-0 flex touch-none items-end justify-center gap-1.5 bg-linear-to-t from-black/60 to-transparent px-2 pt-10 pb-3 transition-opacity duration-(--duration-base)",
                { "pointer-events-none opacity-0": props.bare },
              ]}
            >
              <For each={props.media}>
                {(m, i) => (
                  <button
                    type="button"
                    data-take={i()}
                    aria-label={`Take ${i() + 1}`}
                    aria-pressed={mark(m).selected ? "true" : "false"}
                    onClick={() => props.onTake?.(i())}
                    class={[
                      "relative h-14 overflow-hidden rounded-sm bg-black/40 outline-none focus-visible:status-focused md:h-16",
                      {
                        "ring-2 ring-white": !!mark(m).selected,
                        "outline-2 outline-offset-2 outline-white/60":
                          props.front && i() === props.focus,
                      },
                    ]}
                    style={{ "aspect-ratio": `${m.width} / ${m.height}` }}
                  >
                    <img
                      src={thumbUrl(m)}
                      alt=""
                      draggable={false}
                      class="size-full object-cover"
                    />
                    <Show when={mark(m).selected}>
                      <Icon
                        of={Check}
                        class="tick absolute top-0.5 right-0.5 rounded-full bg-white p-0.5 text-black"
                      />
                    </Show>
                    <Show when={mark(m).liked}>
                      <Icon
                        of={Star}
                        class="pop absolute bottom-0.5 left-0.5 size-3.5 fill-white text-white"
                      />
                    </Show>
                    <Show when={m.kind === "video"}>
                      <span class="absolute right-0.5 bottom-0.5 rounded-xs bg-black/60 px-1 text-xs text-white tabular-nums">
                        {duration(m.duration)}
                      </span>
                    </Show>
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
      </div>
    </div>
  );
}

const Still = (props: { media: StoreMedia }) => (
  <img
    src={props.media.kind === "video" ? posterUrl(props.media) : fileUrl(props.media)}
    alt={props.media.title}
    draggable={false}
    decoding="async"
    class="size-full object-cover select-none"
  />
);

/** The shown take's video. Switching takes keeps the playhead, so takes play in step; sound follows the remembered mute. */
function Clip(props: { media: StoreMedia; raised: boolean }) {
  let video!: HTMLVideoElement;
  const [blocked, setBlocked] = createSignal(false);
  const play = () =>
    video
      .play()
      .then(() => setBlocked(false))
      .catch(() => {
        video.muted = true;
        return video.play().then(() => setBlocked(false));
      })
      .catch(() => setBlocked(true));
  createEffect(
    () => fileUrl(props.media),
    (src) => {
      const at = video.currentTime;
      video.src = src;
      video.currentTime = at;
      void play();
    },
  );
  return (
    <>
      <video
        ref={video}
        poster={posterUrl(props.media)}
        muted={prefs.muted}
        loop
        playsinline
        class="size-full bg-black object-cover"
      />
      <div class={["absolute right-3 flex gap-2", props.raised ? "bottom-24" : "bottom-3"]}>
        <Show when={blocked()}>
          <button
            type="button"
            aria-label="Play"
            onClick={(e) => {
              e.stopPropagation();
              void play();
            }}
            class="grid size-11 place-items-center rounded-full bg-black/60 text-white"
          >
            <Icon of={Play} class="size-5 fill-current" />
          </button>
        </Show>
        <button
          type="button"
          aria-label={prefs.muted ? "Unmute" : "Mute"}
          onClick={(e) => {
            e.stopPropagation();
            const muted = !prefs.muted;
            savePrefs({ muted });
            video.muted = muted;
          }}
          class="grid size-11 place-items-center rounded-full bg-black/60 text-white"
        >
          <Icon of={prefs.muted ? VolumeX : Volume2} class="size-5" />
        </button>
      </div>
    </>
  );
}
