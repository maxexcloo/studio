import type { JSX } from "@solidjs/web";
import { Check } from "lucide";
import { For, Show } from "solid-js";

import { displayUrl, posterUrl, thumbUrl } from "../../api/media";
import type { DreamCard, StoreMedia } from "../../api/types.gen";
import { duration } from "../../lib/format";
import { modelName, type Model } from "../../queries/models";
import { LIKE, Icon } from "../../ui/icon";
import { Clip } from "./clip";
import type { Mark } from "./verdict";

const SOURCES: Record<string, string> = {
  animate: "Animates an image",
  change: "Changes a kept image",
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
export const modelOf = (card: DreamCard, models: Model[] | undefined) => {
  const id = card.jobs?.[0]?.model;
  return id && modelName(models, id);
};
/** The caption under a card's prompt: its model and why it is here. */
export const captionOf = (card: DreamCard, models: Model[] | undefined, project?: string) =>
  [modelOf(card, models), whyLine(card, project)].filter(Boolean).join(" · ");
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
          "flex h-10 w-full shrink-0 items-center gap-2 rounded-sm text-left text-sm transition-opacity duration-(--duration-base) focus-visible:status-focused",
          { "pointer-events-none opacity-0": props.bare },
        ]}
      >
        <span class="line-clamp-2 min-w-0 flex-1">{props.prompt}</span>
        <span class="line-clamp-2 max-w-[45%] shrink-0 text-xs text-muted">{props.caption}</span>
      </button>
      <div
        class="grid min-h-0 flex-1 content-center justify-center"
        style={{ "container-type": "size" }}
      >
        <div
          class="relative max-h-full overflow-hidden rounded-lg bg-surface shadow-overlay"
          style={{
            width: `min(100cqw, 100cqh * ${props.ratio})`,
            "aspect-ratio": String(props.ratio),
          }}
        >
          <Show when={shown()}>
            {(m) => (
              <div class="absolute inset-0" onClick={(e) => props.onImageTap?.(e)}>
                <Show when={m().kind === "video" && props.front} fallback={<Still media={m()} />}>
                  <Clip media={m()} />
                </Show>
              </div>
            )}
          </Show>
          {props.children}
          <Show when={props.media.length > 1}>
            <div
              onPointerMove={scrub}
              class={[
                "absolute inset-x-0 bottom-0 flex touch-none items-end justify-center gap-1.5 bg-linear-to-t from-black/60 to-transparent pt-10 pb-3 pl-2 transition-opacity duration-(--duration-base)",
                // A playing clip's controls hold the bottom-right corner.
                props.front && shown()?.kind === "video" ? "pr-28" : "pr-2",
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
                      draggable="false"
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
                        of={LIKE}
                        class="pop absolute bottom-0.5 left-0.5 size-3.5 fill-white text-white"
                      />
                    </Show>
                    <Show when={m.kind === "video"}>
                      <span class="absolute right-0.5 bottom-0.5 rounded-xs bg-scrim px-1 text-xs text-white tabular-nums">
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

// Decoded once loaded, even behind the top card, so it shows at once when its turn comes.
const Still = (props: { media: StoreMedia }) => (
  <img
    onLoad={(e) => void e.currentTarget.decode().catch(() => {})}
    src={props.media.kind === "video" ? posterUrl(props.media) : displayUrl(props.media)}
    alt={props.media.title}
    draggable="false"
    decoding="async"
    class="size-full object-contain select-none"
  />
);
