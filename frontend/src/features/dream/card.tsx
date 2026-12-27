import type { JSX } from "@solidjs/web";
import { Info } from "lucide";
import { createSignal, onCleanup, Show } from "solid-js";

import { displayUrl, placeholderUrl, posterUrl } from "../../api/media";
import type { DreamCard, StoreMedia } from "../../api/types.gen";
import { named } from "../../data/core";
import { dateTime, duration } from "../../lib/format";
import { mediaOf } from "../../queries/dream";
import { Icon } from "../../ui/icon";
import { LoadingSign, useLoading } from "../../ui/loading-sign";
import { mediaLoraNames } from "../viewer/facts";
import { mediaCaption, ownLabel, plainPrompt, sideLabel, titleOf } from "./caption";
import { Clip } from "./clip";

const SOURCES: Record<string, string> = {
  animate: "Animates an image",
  change: "Changes a liked image",
  comparison: "Comparison",
  explore: "New ground",
  extend: "Continues a clip",
  love: "From a Like",
  project: "Project",
  remaster: "Remasters a liked clip",
  revisit: "Revisits a liked image",
  series: "Series from a liked image",
  steer: "Steered by you",
  taste: "Familiar ground",
};
export const sourceLabel = (card: DreamCard) => SOURCES[card.source] ?? "Dream";
/** Names a model: `useModelName()`. */
type Named = (id: string) => string;
/** Resolves a model's display name from the live catalogue, job metadata, or media record. */
const resolvedModelName = (modelName: Named, id?: string, jobName?: string, mediaName?: string) =>
  (id && modelName(id)) || jobName || (id && named(id, mediaName)) || "";

/** The model behind `media`, or the card's first. */
export const modelOf = (card: DreamCard, modelName: Named, media?: number) => {
  const job = card.jobs?.find((j) => j.media?.some((m) => m.id === media)) ?? card.jobs?.[0];
  const item = job?.media?.find((m) => m.id === media) ?? job?.media?.[0];
  return resolvedModelName(modelName, job?.model ?? item?.model, job?.modelName, item?.modelName);
};
type Inputs = { sides?: { label?: string; model?: string }[] } | null;
/** A LoRA's Library name by its ID: `useLoraTitles()`. */
type Titled = (id: string) => string | undefined;
/**
 * What sets one result of a card with several apart: its job's label, as Dream named its side, with
 * each LoRA by its Library name, or on a comparison of models the model's name.
 */
export const sideOf = (card: DreamCard, media: StoreMedia, modelName: Named, loraTitle: Titled) => {
  const side = (card.jobs ?? []).findIndex((j) => j.media?.some((m) => m.id === media.id));
  const job = card.jobs?.[side];
  const model = resolvedModelName(
    modelName,
    job?.model ?? media.model,
    job?.modelName,
    media.modelName,
  );
  if (job && card.axis === "model") return model;
  const sides = (card.inputs as Inputs)?.sides;
  const label = ownLabel(job?.label || sides?.[side]?.label, sides);
  if (!label) return job && model;
  const name = (id: string) =>
    loraTitle(id) ?? mediaOf(card).find((m) => m.loraNames?.[id])?.loraNames?.[id] ?? id;
  return sideLabel(card.axis, label, name);
};
/**
 * The rest of what matters about a comparison's side, beyond what its label says sets it apart: its
 * model, the LoRAs it loads that the label doesn't name, with their strengths, and on a comparison of
 * wording how its prompt opens.
 */
export const sideDetail = (
  card: DreamCard,
  media: StoreMedia,
  label: string,
  modelName: Named,
  loraTitle: Titled,
) => {
  const job = card.jobs?.find((j) => j.media?.some((m) => m.id === media.id));
  const model = resolvedModelName(
    modelName,
    media.model || job?.model,
    job?.modelName,
    media.modelName,
  );
  const loras = (media.settings.loras ?? [])
    .map((l) => ({ ...l, title: loraTitle(l.name) ?? media.loraNames?.[l.name] ?? l.name }))
    .filter((l) => !label.includes(l.title))
    .map((l) => `${l.title} ${l.strength}`);
  const opening = plainPrompt(media.prompt).split(/\s+/).slice(0, 8).join(" ");
  return [card.axis !== "model" && model, ...loras, card.axis === "wording" && `${opening}…`]
    .filter(Boolean)
    .join(" · ");
};
/** The settings a comparison varies, as its card names them. */
const AXES: Record<string, string> = {
  cfg: "Guidance",
  lora: "LoRA",
  model: "Model",
  strength: "Strength",
  wording: "Wording",
};
export const axisOf = (card: DreamCard) => card.axis && (AXES[card.axis] ?? card.axis);
/**
 * What a card shows, in a few words: its result's title (as Dream's writer or its source titled it,
 * else as the gallery described it), the writer's title while nothing is made, else its prompt's first words.
 */
export const titleOfCard = (card: DreamCard, media?: StoreMedia) =>
  media?.title ||
  mediaOf(card).find((m) => m.title)?.title ||
  (card.inputs as { title?: string } | null)?.title ||
  titleOf(card.prompt);
/** A card's heading: the side a comparison shows, else its title. */
export const headingOf = (
  card: DreamCard,
  modelName: Named,
  loraTitle: Titled,
  media?: StoreMedia,
) => (card.axis && media && sideOf(card, media, modelName, loraTitle)) || titleOfCard(card, media);
/**
 * The line under a card's title: a comparison side's model and LoRAs, a set's place and what sets
 * the result apart, or the card's model, active LoRAs, clip length and time.
 */
export const captionOf = (
  card: DreamCard,
  modelName: Named,
  loraTitle: Titled,
  media?: StoreMedia,
  several = false,
) => {
  if (card.axis) {
    const shown = media ?? mediaOf(card)[0];
    if (!shown) return "";
    const heading = sideOf(card, shown, modelName, loraTitle) || "";
    return sideDetail(card, shown, heading, modelName, loraTitle);
  }
  if (!several || !media) {
    const shown = media ?? mediaOf(card)[0];
    return mediaCaption(shown, modelOf(card, modelName, shown?.id), loraTitle, card.createdAt);
  }
  const all = mediaOf(card);
  const place = `${all.findIndex((m) => m.id === media.id) + 1} of ${all.length}`;
  const side = sideOf(card, media, modelName, loraTitle);
  const loras = mediaLoraNames(media, loraTitle).filter(
    (entry) => !side?.includes(entry.replace(/ \([^)]+\)$/, "")),
  );
  const time = media.createdAt || card.createdAt;
  return [
    place,
    side,
    ...loras,
    media.duration ? duration(media.duration) : "",
    time > 0 ? dateTime(time) : "",
  ]
    .filter(Boolean)
    .join(" · ");
};

type FaceProps = {
  title: string;
  /** Under the title; the row opens Details. */
  caption: string;
  media?: StoreMedia;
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
const fills = (media: Pick<StoreMedia, "width" | "height">, box: number) => {
  const ratio = media.width / media.height;
  return box > 0 && ratio > 0 && 1 - Math.min(ratio / box, box / ratio) <= FILL_CROP;
};

/**
 * A card: its title and its caption on a line each above the result, which fills the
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
        <span class="min-w-0 flex-1">
          <span class="block truncate font-semibold">{props.title}</span>
          <Show when={props.caption}>
            <span class="line-clamp-2 text-xs leading-snug wrap-break-word text-muted tabular-nums">
              {props.caption}
            </span>
          </Show>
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
              <Still media={m()} fill={fills(m(), box())} priority={props.priority} sign />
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
// its ThumbHash while loading so there is never a blank flash; the top card's says quietly while
// still loading (`sign`).
export const Still = (props: {
  media: StoreMedia;
  fill?: boolean;
  sign?: boolean;
  priority?: "high" | "low";
}) => {
  const load = useLoading();
  const placeholder = () => placeholderUrl(props.media);
  return (
    <>
      <Show when={load.loading() && placeholder()}>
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
        src={props.media.kind === "image" ? displayUrl(props.media) : posterUrl(props.media)}
        alt={props.media.title}
        draggable="false"
        decoding="async"
        fetchpriority={props.priority}
        class={["relative size-full select-none", props.fill ? "object-cover" : "object-contain"]}
      />
      <Show when={props.sign && load.loading()}>
        <LoadingSign class="top-3 right-16" />
      </Show>
    </>
  );
};
