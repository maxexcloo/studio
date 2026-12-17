import { Check, Maximize2, MessageSquare, Pencil, Plug, WandSparkles } from "lucide";
import { createSignal, For, onCleanup, Show } from "solid-js";

import { displayUrl, mediaLabel, thumbUrl, warmedPlaceholderOf } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { modelName as readable } from "../../data/core";
import { dayLabel, duration, timeLabel } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import type { Model } from "../../queries/models";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { CORNER, HoverClip } from "./clip";
import { LINE, LINE_MIN_WIDTH, type Box, type Cell } from "./layout";
import { TileActions, TilePlay, TileThumbs, TileUpscale } from "./tile-actions";

type MediaCell = Extract<Cell, { type: "media" }>;

const ORIGIN_MARKS: Record<string, typeof Check> = {
  chat: MessageSquare,
  mcp: Plug,
  dream: WandSparkles,
};
const ACTION_MARKS: Record<string, typeof Check> = {
  edit: Pencil,
  upscale: Maximize2,
};
/** The widest, in device pixels, a tile shows the 512 px thumbnail before it is soft. */
const THUMB_REACH = 640;
const RETRIES = 3;
/** Tiles narrower than this show only the time, not the day. */
const DAY_MIN_WIDTH = 240;
/** With a pointer that hovers, a tile's buttons show on hover or focus, so they mount the first time either happens. */
const hovers = matchMedia("(hover: hover)").matches;
/** With a fine pointer a tile drags onto the composer. */
const drags = matchMedia("(pointer: fine)").matches;
/** A tile caption's second line: a clip's kind and length, else its model's name; none until the models load. */
export function tileDetail(m: StoreMedia, models?: ReadonlyMap<string, Model>) {
  if (!models) return "";
  const model = models.get(m.model);
  if (m.kind !== "audio") return model?.name || readable(m.model);
  const kind = { music: "Music", speech: "Speech" }[model?.capabilities.audioKind ?? ""];
  return [kind, m.duration ? duration(m.duration) : ""].filter(Boolean).join(" · ");
}
export const place = (box: Box) => ({
  left: `${box.left}px`,
  top: `${box.top}px`,
  width: `${box.width}px`,
  height: `${box.height}px`,
});

/**
 * A result: thumbnail on its ThumbHash, its time then its origin top right, and a caption (pinned,
 * or on hover with a mouse) in its verdict's row. A phone tile keeps only a given verdict and its
 * badge; its menu's Details holds the rest.
 */
export function Tile(props: {
  item: StoreMedia;
  box: Box;
  captions: boolean;
  /** The caption's second line, such as the model's name. */
  detail: string;
  /** Under a day's heading a tile shows only its time. */
  byDay: boolean;
  selecting: boolean;
  selected: boolean;
  /** On screen at first: it loads first. */
  eager: boolean;
  /** Its upscale while queued or running. */
  upscale?: StoreJob;
  /** On a phone, what sets it apart from its run (`badgeOf`). */
  badge?: string;
  onStar: (m: StoreMedia) => void;
  onHide: (m: StoreMedia) => void;
}) {
  const [hover, setHover] = createSignal(false);
  const [near, setNear] = createSignal(!hovers);
  const [broken, setBroken] = createSignal(false);
  const [loaded, setLoaded] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  // Every reload asks afresh, so none is answered from the cache.
  const [tries, setTries] = createSignal(0);
  const [fallback, setFallback] = createSignal(false);
  let retry: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(retry));
  const image = () => props.item.kind === "image";
  // A clip has no picture to tell it by, so its caption always shows.
  const audio = () => props.item.kind === "audio";
  // A tile wider than the thumbnail covers shows the display copy.
  const large = () => image() && props.box.width * devicePixelRatio > THUMB_REACH;
  const src = () => {
    const base = (large() || fallback() ? displayUrl : thumbUrl)(props.item);
    return tries() ? `${base}${base.includes("?") ? "&" : "?"}retry=${tries()}` : base;
  };
  // A thumbnail that fails is retried after 1, 2 and 4 s, then the display copy is tried the same way.
  const failed = () => {
    if (attempt() < RETRIES)
      retry = setTimeout(
        () => {
          setAttempt(attempt() + 1);
          setTries(tries() + 1);
        },
        1000 * 2 ** attempt(),
      );
    else if (image() && !large() && !fallback()) {
      setFallback(true);
      setAttempt(0);
    } else setBroken(true);
  };
  // Retry Preview starts over from the thumbnail.
  const retryPreview = () => {
    setFallback(false);
    setAttempt(0);
    setTries(tries() + 1);
    setBroken(false);
  };
  const mark = () =>
    ORIGIN_MARKS[props.item.origin] ??
    (props.item.action ? ACTION_MARKS[props.item.action] : undefined);
  return (
    <div
      data-id={props.item.id}
      tabindex="0"
      role="button"
      aria-label={mediaLabel(props.item)}
      aria-pressed={props.selecting ? (props.selected ? "true" : "false") : undefined}
      draggable={drags ? "true" : "false"}
      onDragStart={(e) =>
        e.dataTransfer?.setData("application/x-studio-media", String(props.item.id))
      }
      class="group absolute cursor-pointer overflow-hidden rounded-tile outline-none transition-transform duration-(--duration-fast) [&:active:not(:has(button:active))]:scale-98 after:pointer-events-none after:absolute after:inset-0 after:rounded-tile after:ring-1 after:ring-on-media/10 after:ring-inset focus-visible:ring-2 focus-visible:ring-focus"
      style={{ ...place(props.box), background: warmedPlaceholderOf(props.item) }}
      // Hovering a video tile plays it muted with a mouse; touch never autoplays.
      onPointerEnter={(e) => {
        setNear(true);
        if (props.item.kind === "video" && e.pointerType === "mouse") setHover(true);
      }}
      onPointerLeave={() => setHover(false)}
      onFocusIn={() => setNear(true)}
    >
      <Show
        when={!broken()}
        fallback={
          <div class="grid size-full place-items-center bg-default">
            <Show when={!props.selecting}>
              <Button
                variant="secondary"
                size="sm"
                onClick={(e: MouseEvent) => {
                  e.stopPropagation();
                  retryPreview();
                }}
              >
                Retry Preview
              </Button>
            </Show>
          </div>
        }
      >
        <img
          src={src()}
          alt=""
          loading={props.eager ? "eager" : "lazy"}
          fetchpriority={props.eager ? "high" : "auto"}
          decoding="async"
          draggable="false"
          onLoad={() => setLoaded(true)}
          onError={failed}
          class={`size-full object-cover select-none transition-opacity duration-(--duration-fast) ${loaded() ? (props.item.verdict === "hide" ? "opacity-40" : "") : "opacity-0"}`}
        />
      </Show>
      <HoverClip item={props.item} playing={hover()} />
      <div
        class={`pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-shade/50 to-transparent pt-6 pr-17 pb-0.5 pl-(--tile-inset) pointer-coarse:pr-19 pointer-coarse:pb-0 text-xs leading-4 text-on-media transition-opacity duration-(--duration-fast) ${
          // Unpinned, the caption shows only on hover or focus.
          props.captions || audio()
            ? ""
            : "opacity-0 group-focus-visible:opacity-100 [@media(hover:hover)]:group-hover:opacity-100"
        }`}
      >
        {/* Title and detail share the thumbs' row. */}
        <div class="flex h-9 flex-col justify-center pointer-coarse:h-11">
          <Show when={props.item.title || (audio() && mediaLabel(props.item))}>
            {(title) => <span class="truncate font-medium">{title()}</span>}
          </Show>
          <Show when={props.detail}>
            <span class="truncate opacity-80">{props.detail}</span>
          </Show>
        </div>
      </div>
      <Show
        when={
          !props.selecting &&
          !props.upscale &&
          // A phone shows only a given verdict.
          (desktop() ? near() || props.item.verdict : props.item.verdict !== "neutral")
        }
      >
        <TileThumbs
          item={props.item}
          onStar={props.onStar}
          onHide={props.onHide}
          quiet={!desktop()}
        />
      </Show>
      <Show when={!desktop() && !props.captions && !audio() && props.badge}>
        {(badge) => (
          <span class="pointer-events-none absolute right-11 bottom-(--tile-inset) left-(--tile-inset) flex">
            <span class="truncate rounded-xl bg-scrim px-2 py-0.75 text-xs leading-4 text-on-media">
              {badge()}
            </span>
          </span>
        )}
      </Show>
      <Show when={desktop()}>
        <time
          datetime={new Date(props.item.createdAt).toISOString()}
          class={`${CORNER} transition-opacity duration-(--duration-fast) ${
            // With a mouse, ⋯ takes its place on hover.
            props.selecting || props.upscale
              ? ""
              : "[@media(hover:hover)]:group-focus-visible:opacity-0 [@media(hover:hover)]:group-hover:opacity-0"
          }`}
        >
          <span class="truncate">
            {props.item.kind !== "image" ? `${duration(props.item.duration)} · ` : ""}
            {timeLabel(props.item.createdAt)}
            {props.byDay || props.box.width < DAY_MIN_WIDTH
              ? ""
              : `, ${dayLabel(props.item.createdAt)}`}
          </span>
          <Show when={mark()}>{(m) => <Icon of={m()} class="size-3.5 shrink-0" />}</Show>
        </time>
      </Show>
      <Show when={hovers && near() && !props.selecting && !props.upscale}>
        <TileActions />
      </Show>
      <Show when={audio() && !props.selecting}>
        <TilePlay item={props.item} />
      </Show>
      <Show when={props.upscale}>{(job) => <TileUpscale job={job()} />}</Show>
      <Show when={props.selecting}>
        <span
          class={`absolute top-(--tile-inset) left-(--tile-inset) grid size-6 place-items-center rounded-full border-2 ${
            props.selected
              ? "tick border-on-media bg-accent text-accent-foreground"
              : "border-on-media/80 bg-veil"
          }`}
        >
          <Show when={props.selected}>
            <Icon of={Check} class="size-3.5" />
          </Show>
        </span>
      </Show>
      <Show when={props.selected}>
        <span class="pointer-events-none absolute inset-0 rounded-tile ring-3 ring-accent ring-inset" />
      </Show>
    </div>
  );
}

/** The Differences line under each tile of a row that has one, wrapped in full. */
export function Lines(props: {
  tiles: { cell: Cell; box: Box }[];
  lines: ReadonlyMap<number, string>;
}) {
  return (
    <For each={props.tiles}>
      {(t) => (
        <Show
          when={
            t.box.width >= LINE_MIN_WIDTH &&
            t.cell.type === "media" &&
            props.lines.get((t.cell as MediaCell).item.id)
          }
        >
          {(line) => (
            <span
              class="pointer-events-none absolute px-0.5 text-xs wrap-anywhere text-muted"
              style={{
                left: `${t.box.left}px`,
                width: `${t.box.width}px`,
                top: `${t.box.top + t.box.height}px`,
                "line-height": `${LINE}px`,
              }}
            >
              {line()}
            </span>
          )}
        </Show>
      )}
    </For>
  );
}
