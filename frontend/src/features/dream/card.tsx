import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

import { displayUrl, posterUrl } from "../../api/media";
import type { DreamCard, StoreMedia } from "../../api/types.gen";
import { mediaOf } from "../../queries/dream";
import { modelName, type Model } from "../../queries/models";
import { plainPrompt } from "./caption";
import { Clip } from "./clip";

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
/** The model behind `media`, or the card's first. */
export const modelOf = (card: DreamCard, models: Model[] | undefined, media?: number) => {
  const id = (card.jobs?.find((j) => j.media?.some((m) => m.id === media)) ?? card.jobs?.[0])
    ?.model;
  return id && modelName(models, id);
};
type Inputs = { sides?: { label?: string }[] } | null;
/** One result of a card with several: its place among them and what sets it apart, its side's setting or model. */
const resultOf = (card: DreamCard, media: StoreMedia, models: Model[] | undefined) => {
  const all = mediaOf(card);
  const side = (card.jobs ?? []).findIndex((j) => j.media?.some((m) => m.id === media.id));
  const job = card.jobs?.[side];
  return [
    `${all.findIndex((m) => m.id === media.id) + 1} of ${all.length}`,
    (card.inputs as Inputs)?.sides?.[side]?.label ||
      job?.label ||
      (job && modelName(models, job.model)),
  ];
};
/**
 * The caption under a card's prompt: its model, or for one result of a card with several, where it
 * comes and what sets it apart, and why it is here.
 */
export const captionOf = (
  card: DreamCard,
  models: Model[] | undefined,
  project?: string,
  media?: StoreMedia,
) =>
  [...(media ? resultOf(card, media, models) : [modelOf(card, models)]), whyLine(card, project)]
    .filter(Boolean)
    .join(" · ");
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
  media?: StoreMedia;
  /** The top card: its clip plays and its chrome can hide. */
  front?: boolean;
  /** Its clip loads: the top card, one flying off and the next once the last has gone. */
  loaded?: boolean;
  bare?: boolean;
  onImageTap?: (e: MouseEvent) => void;
  onWhy?: () => void;
  children?: JSX.Element;
};

/** A card: the prompt, plainly, and its caption on a line each above the result, which fits inside the rest. */
export function CardFace(props: FaceProps) {
  return (
    <div class="flex size-full flex-col gap-1">
      <button
        type="button"
        aria-label="Details"
        onClick={() => props.onWhy?.()}
        class={[
          "flex h-10 w-full shrink-0 flex-col justify-center rounded-sm text-left transition-opacity duration-(--duration-base) focus-visible:status-focused",
          { "pointer-events-none opacity-0": props.bare },
        ]}
      >
        <span class="w-full truncate text-sm">{plainPrompt(props.prompt)}</span>
        <span class="w-full truncate text-xs text-muted">{props.caption}</span>
      </button>
      <div class="relative min-h-0 flex-1 overflow-hidden rounded-lg bg-surface shadow-md">
        <Show when={props.media}>
          {(m) => (
            <div class="absolute inset-0" onClick={(e) => props.onImageTap?.(e)}>
              <Show when={m().kind === "video" && props.loaded} fallback={<Still media={m()} />}>
                <Clip media={m()} active={!!props.front} />
              </Show>
            </div>
          )}
        </Show>
        {props.children}
      </div>
    </div>
  );
}

// Decoded once loaded, even behind the top card, so it shows at once when its turn comes.
export const Still = (props: { media: StoreMedia }) => (
  <img
    onLoad={(e) => void e.currentTarget.decode().catch(() => {})}
    src={props.media.kind === "video" ? posterUrl(props.media) : displayUrl(props.media)}
    alt={props.media.title}
    draggable="false"
    decoding="async"
    class="size-full object-contain select-none"
  />
);
