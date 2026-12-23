import type { JSX } from "@solidjs/web";
import { Check, Maximize2, MessageSquare, Pencil, Plug, WandSparkles } from "lucide";
import { createSignal, onCleanup, Show } from "solid-js";

import { displayUrl, mediaLabel, thumbUrl, warmedPlaceholderOf } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { named } from "../../data/core";
import { dayLabel, duration, elapsed, timeLabel } from "../../lib/format";
import { ownControls } from "../../lib/link";
import { desktop } from "../../lib/viewport";
import type { Model } from "../../queries/models";
import { Button } from "../../ui/button";
import { CaptionLine } from "../../ui/caption";
import { Icon } from "../../ui/icon";
import { PILL } from "../../ui/pill";
import { Ring, Tick } from "../../ui/selection-bar";
import { NameOrId } from "../../ui/stored-id";
import { HoverClip, useHoverPlay } from "../../ui/tile-media";
import { viewerPath } from "../viewer/link";
import type { Box } from "./layout";
import { highlighted } from "./reveal";
import { comparisonOf, PILE, Skim, StackCount, stacked, useSkim } from "./stack";
import { TileActions, TilePlay, TileThumbs, TileUpscale } from "./tile-actions";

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
/** With a fine pointer a tile drags onto the composer. */
const drags = matchMedia("(pointer: fine)").matches;
/** A tile caption's second line: a sound's kind, else its model's name; none until the models load. */
export function tileDetail(m: StoreMedia, models?: ReadonlyMap<string, Model>): JSX.Element {
  if (!models) return "";
  const model = models.get(m.model);
  if (m.kind !== "audio")
    return <NameOrId name={model ? model.name : named(m.model, m.modelName)} id={m.model} />;
  return { music: "Music", speech: "Speech" }[model?.capabilities.audioKind ?? ""] ?? "";
}
/** That line's end on desktop: how long the item's run took. */
export const tileTime = (m: StoreMedia) =>
  desktop() && m.kind !== "audio" && m.runTime ? elapsed(m.runTime) : undefined;
/** A stack's tile stops short of its box, which leaves room below for the pile's edges (`PILE`). */
const place = (box: Box, pile: boolean) => ({
  left: `${box.left}px`,
  top: `${box.top}px`,
  width: `${box.width}px`,
  height: `${box.height - (pile ? 14 : 0)}px`,
});

/**
 * A result of any kind, laid out one way (DESIGN.md): info pills top left, ⋯ top right, Like and
 * Dislike bottom right with a sound's Play above them, and the caption (pinned, or on hover with a
 * mouse) bottom left. A phone tile keeps only a given verdict, its badge and a clip's length; its
 * menu's Details holds the rest.
 */
export function Tile(props: {
  item: StoreMedia;
  box: Box;
  captions: boolean;
  /** The caption's first line in place of the item's title, such as its run's. */
  title?: string;
  /** The caption's second line, such as the model's name, and what ends it, such as a time. */
  detail: JSX.Element;
  end?: JSX.Element;
  /** Under a day's heading a tile shows only its time. */
  byDay: boolean;
  selecting: boolean;
  selected: boolean;
  /** On screen at first: it loads first. */
  eager: boolean;
  /** Its upscale while queued or running. */
  upscale?: StoreJob;
  /** An edit is making a new version of it, so its ratings wait. */
  held: boolean;
  /** On a phone, what sets it apart from its run (`badgeOf`). */
  badge?: string;
  onStar: (m: StoreMedia) => void;
  onHide: (m: StoreMedia) => void;
  onAccept?: (m: StoreMedia) => void;
}) {
  const clip = useHoverPlay(() => props.item.kind === "video");
  const [broken, setBroken] = createSignal(false);
  const [loaded, setLoaded] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  // Every reload asks afresh, so none is answered from the cache.
  const [tries, setTries] = createSignal(0);
  const [fallback, setFallback] = createSignal(false);
  let retry: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(retry));
  const image = () => props.item.kind === "image";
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
  // Try Again starts over from the thumbnail.
  const retryPreview = () => {
    setFallback(false);
    setAttempt(0);
    setTries(tries() + 1);
    setBroken(false);
  };
  const skim = useSkim(() => props.item);
  // An upscale listed as an item is told from its original by its mark, wherever it came from.
  const mark = () =>
    (props.item.action === "upscale" ? ACTION_MARKS.upscale : undefined) ??
    ORIGIN_MARKS[props.item.origin] ??
    (props.item.action ? ACTION_MARKS[props.item.action] : undefined);
  return (
    // A link to its viewer, which the grid follows itself (`grid-input.ts`).
    <a
      href={comparisonOf(props.item) ?? viewerPath(props.item)}
      ref={ownControls}
      data-id={props.item.id}
      role={props.selecting ? "button" : undefined}
      aria-label={mediaLabel(props.item)}
      aria-pressed={props.selecting ? (props.selected ? "true" : "false") : undefined}
      draggable={drags ? "true" : "false"}
      onDragStart={(e) =>
        e.dataTransfer?.setData("application/x-studio-media", String(props.item.id))
      }
      class={[
        "group absolute cursor-pointer overflow-hidden outline-none after:pointer-events-none after:absolute after:inset-0 after:ring-inset md:rounded-tile md:after:rounded-tile",
        // A phone's tiles meet edge to edge, so its focus ring sits inside the tile, and a picture
        // has no corners or hairline.
        "md:[@media(hover:hover)]:focus-visible:ring-2 md:[@media(hover:hover)]:focus-visible:ring-focus max-md:[@media(hover:hover)]:focus-visible:after:ring-2 max-md:[@media(hover:hover)]:focus-visible:after:ring-focus",
        // Just arrived (`reveal.ts`), it stands out for a moment.
        highlighted(props.item.id)
          ? "after:ring-2 after:ring-focus"
          : audio()
            ? "after:ring-1 after:ring-border"
            : "md:after:ring-1 md:after:ring-on-media/10",
        // Its own fill, so a sound or a clip without a poster stands off the page and backs its pills.
        "bg-default",
        { [PILE]: stacked(props.item) },
      ]}
      style={{
        ...place(props.box, stacked(props.item)),
        background: audio() ? undefined : warmedPlaceholderOf(props.item),
      }}
      onPointerEnter={clip.enter}
      onPointerMove={skim.move}
      onPointerLeave={() => {
        clip.leave();
        skim.leave();
      }}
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
                Try Again
              </Button>
            </Show>
          </div>
        }
      >
        {/* Without a placeholder to hold its place, a sheen crosses it until its picture comes. */}
        <Show when={!loaded() && !audio() && !warmedPlaceholderOf(props.item)}>
          <span class="absolute inset-0 animate-shimmer overflow-hidden" />
        </Show>
        <img
          src={src()}
          alt=""
          loading={props.eager ? "eager" : "lazy"}
          fetchpriority={props.eager ? "high" : "auto"}
          decoding="async"
          draggable="false"
          onLoad={() => setLoaded(true)}
          onError={failed}
          class={`size-full object-cover select-none transition-[opacity,scale] duration-(--duration-base) ease-(--ease-out) ${loaded() ? `[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.015] ${props.item.verdict === "hide" && !props.onAccept ? "opacity-40" : ""}` : "scale-[0.985] opacity-0"}`}
        />
      </Show>
      <HoverClip src={displayUrl(props.item)} playing={clip.playing()} />
      <Show when={skim.at() !== undefined}>
        <Skim item={props.item} at={skim.at() ?? 0} />
      </Show>
      <div
        class={`pointer-events-none absolute inset-x-0 bottom-0 pt-6 pr-17 pb-0.5 pl-(--tile-inset) pointer-coarse:pr-19 pointer-coarse:pb-0 text-xs leading-4 transition-opacity duration-(--duration-fast) ${
          audio()
            ? "bg-linear-to-t from-default via-default/90 to-transparent text-foreground"
            : "bg-linear-to-t from-shade/50 to-transparent text-on-media"
        } ${
          // Unpinned, the caption shows only on hover or focus, and never stays after a touch;
          // without a hover, a sound keeps its caption, having no picture to tell it by.
          props.captions
            ? ""
            : `opacity-0 [@media(hover:hover)]:group-focus-visible:opacity-100 [@media(hover:hover)]:group-hover:opacity-100 ${audio() ? "[@media(hover:none)]:opacity-100" : ""}`
        }`}
      >
        {/* Title and detail share the thumbs' row. */}
        <div class="flex h-9 flex-col justify-center pointer-coarse:h-11">
          <Show when={props.title || props.item.title || (audio() && mediaLabel(props.item))}>
            {(title) => <CaptionLine class="font-medium" left={title()} />}
          </Show>
          <Show when={props.detail}>
            <CaptionLine
              class={audio() ? "text-muted" : "opacity-80"}
              left={props.detail}
              right={props.end}
            />
          </Show>
        </div>
      </div>
      <Show
        when={
          !props.selecting &&
          !props.upscale &&
          !props.held &&
          // A phone shows only a given verdict.
          (desktop() || props.item.verdict !== "neutral")
        }
      >
        <TileThumbs
          item={props.item}
          onStar={props.onStar}
          onHide={props.onHide}
          onAccept={props.onAccept}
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
      <Show when={!props.selecting && (desktop() || props.item.duration || stacked(props.item))}>
        {/* It leaves room for ⋯ top right. */}
        <span class="absolute top-(--tile-inset) left-(--tile-inset) flex max-w-[calc(100%-2.75rem)] items-center gap-1">
          <Show when={props.item.duration}>
            <span class={PILL}>{duration(props.item.duration)}</span>
          </Show>
          <Show when={desktop()}>
            <time datetime={new Date(props.item.createdAt).toISOString()} class={`${PILL} min-w-0`}>
              <span class="truncate">
                {timeLabel(props.item.createdAt)}
                {props.byDay || props.box.width < DAY_MIN_WIDTH
                  ? ""
                  : `, ${dayLabel(props.item.createdAt)}`}
              </span>
            </time>
            <Show when={mark()}>
              {(m) => (
                <span class={`${PILL} px-1.5`}>
                  <Icon of={m()} class="size-3.5 shrink-0" />
                </span>
              )}
            </Show>
          </Show>
          <Show when={stacked(props.item)}>
            <StackCount item={props.item} />
          </Show>
        </span>
      </Show>
      <Show when={desktop() && !props.selecting && !props.upscale}>
        <TileActions />
      </Show>
      <Show when={audio() && !props.selecting}>
        <TilePlay item={props.item} />
      </Show>
      <Show when={props.upscale}>{(job) => <TileUpscale job={job()} />}</Show>
      <Show when={props.selected}>
        <Ring flat />
      </Show>
      <Show when={props.selecting}>
        <Tick on={props.selected} />
      </Show>
    </a>
  );
}
