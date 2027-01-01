import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  Check,
  Columns2,
  EyeOff,
  Maximize2,
  MessageSquare,
  Pencil,
  Plug,
  Timer,
  WandSparkles,
  X,
} from "lucide";
import { createMemo, createSignal, Show, untrack } from "solid-js";

import { displayUrl, mediaLabel, thumbUrl, warmedPlaceholderOf } from "../../../api/media";
import type { StoreJob, StoreMedia } from "../../../api/types.gen";
import { viewerPath } from "../../../app/viewer/viewer-link";
import { named } from "../../../data/models/models";
import { ownControls } from "../../../lib/history/link";
import { desktop } from "../../../lib/screen/viewport";
import { dayLabel, duration, elapsed, timeLabel } from "../../../lib/values/format";
import type { Model } from "../../../queries/models/models";
import { scaled } from "../../../theme/presets";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { Ring, Tick } from "../../../ui/marks/selection-marks";
import { NameOrId } from "../../../ui/marks/stored-id";
import {
  ICON_PILL,
  PILL,
  TileButton,
  TileFoot,
  TileHead,
  TileMore,
} from "../../../ui/media/tile-corners";
import {
  HoverClip,
  pictureSeen,
  sawPicture,
  useHoverPlay,
  usePictureRetry,
} from "../../../ui/media/tile-media";
import { reveal, type TileShow } from "../../../ui/media/tile-view";
import { comparisonOf, stacked } from "../../items/facts/stands-for";
import { LINE, type Box } from "../layout/layout";
import { captionLoras, type Part, saysModel } from "./differences";
import { highlighted } from "./reveal";
import { useSkim } from "./skim";
import { PILE, Skim, StackCount, togglePile } from "./stack";
import { TilePlay, TileThumbs, TileUpscale } from "./tile-actions";

const ORIGIN_MARKS: Record<string, typeof Check> = {
  chat: MessageSquare,
  mcp: Plug,
  dream: WandSparkles,
};
const ACTION_MARKS: Record<string, typeof Check> = {
  edit: Pencil,
  upscale: Maximize2,
};
/** The widest, in effective pixels (DPR capped at 2), a tile shows the 512 px thumbnail before switching to display. */
const THUMB_REACH = 768;
/** Tiles narrower than this show only the time, not the day. */
const DAY_MIN_WIDTH = 240;
// Narrower, the run time leaves the time room to show whole.
const RUN_TIME_MIN_WIDTH = 180;
/** With a fine pointer a tile drags onto the composer. */
const drags = matchMedia("(pointer: fine)").matches;
/**
 * A caption's second line in plain values, so one worked out again to the same words draws nothing:
 * the name, or the ID of what nothing names, and the LoRAs, on lines of their own if `under`. Without
 * an ID it is the LoRAs alone.
 */
type Detail = { name?: string; id?: string; loras: string; under: boolean };
export const sameDetail = (a?: Detail | string, b?: Detail | string) =>
  a === b ||
  (typeof a === "object" &&
    typeof b === "object" &&
    a.name === b.name &&
    a.id === b.id &&
    a.loras === b.loras &&
    a.under === b.under);
/**
 * What a tile's caption says under its title: a sound's kind, blank until the models load so the
 * line keeps its place, else its model and LoRAs, which a tile too narrow for both on one line, as
 * a phone's are, puts under the model on up to two of their own. A model and LoRAs its differences
 * name (`said`) are left to them.
 */
export function tileDetail(
  m: StoreMedia,
  models: ReadonlyMap<string, Model> | undefined,
  width: number,
  said?: Part[],
): Detail | string {
  const model = models?.get(m.model);
  if (m.kind !== "audio") {
    const loras = captionLoras(m, said).join(" · "),
      under = width < DAY_MIN_WIDTH;
    if (saysModel(said)) return loras && { loras, under };
    return {
      name: model ? model.name : named(m.model, m.modelName),
      id: m.model,
      loras,
      under,
    };
  }
  if (!models) return "\u00a0";
  return { music: "Music", speech: "Speech" }[model?.capabilities.audioKind ?? ""] ?? "";
}
function DetailLine(props: Detail) {
  const name = () => (
    <Show when={props.id}>{(id) => <NameOrId name={props.name} id={id()} />}</Show>
  );
  return (
    <Show when={props.loras} fallback={name()}>
      <Show
        when={props.under}
        fallback={
          <>
            {name()}
            {props.id ? ` · ${props.loras}` : props.loras}
          </>
        }
      >
        <Show when={props.id}>
          <span class="block truncate">{name()}</span>
        </Show>
        <span class="line-clamp-2 wrap-anywhere whitespace-normal">{props.loras}</span>
      </Show>
    </Show>
  );
}
/** How long the item's run took, on desktop. */
export const tileTime = (m: StoreMedia) =>
  desktop() && m.kind !== "audio" && m.runTime ? elapsed(m.runTime) : undefined;
/** A stack's tile stops short of its box, which leaves room below for the pile's edges (`PILE`). */
const place = (box: Box, pile: boolean, below: number) => ({
  left: `${box.left}px`,
  top: `${box.top}px`,
  width: `${box.width}px`,
  height: `${box.height + below - (pile ? 14 : 0)}px`,
});

/**
 * A result of any kind, in the one tile layout (`ui/media/tile-corners.tsx`): badges top left, ⋯ top
 * right, the caption bottom left, a sound's Play before it, and Like and Dislike bottom right, each
 * shown as the View menu's Show says. Without actions a given verdict stays as a mark.
 */
export function Tile(props: {
  item: StoreMedia;
  box: Box;
  /** One of a Grid's even squares. */
  square: boolean;
  /** What the tile shows of its badges, actions and caption. */
  show: TileShow;
  /** The caption's first line in place of the item's title, such as its run's. */
  title?: string;
  /** The caption's second line, such as the model's name. */
  detail: Detail | string;
  /** How long its run took, a badge after its time. */
  runTime?: string;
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
  /** Why Dream set it aside by itself, above the caption. */
  reason?: string;
  /** What sets it apart from its run (`badgeOf`), above its caption on a phone or where that shows on hover. */
  badge?: string;
  /** On desktop, what sets it apart from its run, under its picture inside its border, and that line's height. */
  line?: { text: string; height: number };
  onStar: (m: StoreMedia) => void;
  onHide: (m: StoreMedia) => void;
  onAccept?: (m: StoreMedia) => void;
  /** A folded run or chat dealt out in place: Close folds it again. */
  open?: boolean;
}) {
  const clip = useHoverPlay(() => props.item.kind === "video");
  const [broken, setBroken] = createSignal(false);
  const [fallback, setFallback] = createSignal(false);
  const retry = usePictureRetry();
  const detail = createMemo<JSX.Element>(() => {
    const d = props.detail;
    return typeof d === "string" ? d : <DetailLine {...d} />;
  });
  // Without a picture to tell it by, a sound always has its caption, and with it what sets it apart.
  const captions = () => (audio() ? "always" : props.show.captions);
  const badge = () =>
    props.reason ??
    (captions() !== "never" && !(desktop() && captions() === "always") ? props.badge : undefined);
  const image = () => props.item.kind === "image";
  const audio = () => props.item.kind === "audio";
  // Cap DPR at 2 so 3x phones keep gallery grid tiles on 512 px thumbnails instead of 2560 px display copies.
  const large = () => image() && props.box.width * Math.min(devicePixelRatio, 2) > THUMB_REACH;
  const picture = () => (large() || fallback() ? displayUrl : thumbUrl)(props.item);
  const src = () => retry.src(picture());
  const [loaded, setLoaded] = createSignal(untrack(() => pictureSeen(picture())));
  // A thumbnail that fails is retried after 1, 2 and 4 s, then the display copy is tried the same way.
  const failed = () => {
    if (retry.again()) return;
    if (image() && !large() && !fallback()) {
      setFallback(true);
      retry.restart(retry.tries());
    } else setBroken(true);
  };
  // Try Again starts over from the thumbnail.
  const retryPreview = () => {
    setFallback(false);
    retry.restart(retry.tries() + 1);
    setBroken(false);
  };
  const navigate = useNavigate();
  // Dealt out, a pile lies flat: its tile is one of its items.
  const piled = () => stacked(props.item) && !props.open;
  const skim = useSkim(piled);
  // An upscale listed as an item is told from its original by its mark, wherever it came from.
  const mark = () =>
    (props.item.action === "upscale" ? ACTION_MARKS.upscale : undefined) ??
    ORIGIN_MARKS[props.item.origin] ??
    (props.item.action ? ACTION_MARKS[props.item.action] : undefined);
  return (
    // A link to its viewer, which the grid follows itself (`grid/grid-input.ts`).
    <a
      href={viewerPath(props.item)}
      ref={ownControls}
      data-id={props.item.id}
      role={props.selecting ? "button" : undefined}
      aria-label={mediaLabel(props.item)}
      aria-pressed={props.selecting ? (props.selected ? "true" : "false") : undefined}
      aria-expanded={stacked(props.item) ? (props.open ? "true" : "false") : undefined}
      draggable={drags ? "true" : "false"}
      onDragStart={(e) =>
        e.dataTransfer?.setData("application/x-studio-media", String(props.item.id))
      }
      class={[
        // Nothing in it moves or sizes anything outside it, so neither do its hover and its loads.
        "group absolute contain-layout contain-style cursor-pointer overflow-hidden outline-none after:pointer-events-none after:absolute after:inset-0 after:ring-inset md:rounded-tile md:after:rounded-tile",
        // A phone's tiles meet edge to edge, so its focus ring sits inside the tile, and a picture
        // has no corners or hairline.
        "md:[@media(hover:hover)]:focus-visible:status-focused-field max-md:[@media(hover:hover)]:focus-visible:after:status-focused-field",
        // Just arrived (`reveal.ts`), it stands out for a moment.
        highlighted(props.item.id)
          ? "after:ring-2 after:ring-focus"
          : audio() || props.line
            ? "after:ring-1 after:ring-border"
            : "md:after:ring-1 md:after:ring-on-media/10",
        // Its own fill, so a sound or a clip without a poster stands off the page and backs its pills.
        "bg-default",
        // A pile's edges show past its tile.
        piled() ? PILE : "contain-paint",
      ]}
      style={{
        ...place(props.box, piled(), props.line?.height ?? 0),
      }}
      onPointerEnter={(e) => {
        clip.enter(e);
        skim.enter(e);
      }}
      onPointerMove={skim.move}
      onPointerLeave={() => {
        clip.leave();
        skim.leave();
      }}
    >
      <div
        class="relative overflow-hidden"
        style={{
          height: `${props.box.height - (piled() ? 14 : 0)}px`,
          background: audio() ? undefined : warmedPlaceholderOf(props.item),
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
            onLoad={() => {
              setLoaded(true);
              sawPicture(picture());
            }}
            onError={failed}
            class={`size-full object-cover select-none transition-[opacity,scale] duration-(--duration-base) ease-(--ease-out) ${loaded() ? `[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.015] ${props.item.verdict === "hide" && !props.onAccept ? "opacity-40" : ""}` : "scale-[0.985] opacity-0"}`}
          />
        </Show>
        <HoverClip src={displayUrl(props.item)} playing={clip.playing()} />
        <Show when={skim.at() !== undefined}>
          <Skim item={props.item} at={skim.at() ?? 0} />
        </Show>
        <Show when={!props.selecting}>
          <TileHead
            shown={props.show.badges}
            badges={
              <>
                <Show when={props.item.duration}>
                  <span class={PILL}>{duration(props.item.duration)}</span>
                </Show>
                <time
                  datetime={new Date(props.item.createdAt).toISOString()}
                  class={`${PILL} min-w-0`}
                >
                  <span class="truncate">
                    {timeLabel(props.item.createdAt)}
                    {props.byDay || props.box.width < DAY_MIN_WIDTH
                      ? ""
                      : `, ${dayLabel(props.item.createdAt)}`}
                  </span>
                </time>
                <Show when={props.box.width >= RUN_TIME_MIN_WIDTH && props.runTime}>
                  {(t) => (
                    <span class={PILL} title="Generation Time">
                      <Icon of={Timer} />
                      {t()}
                    </span>
                  )}
                </Show>
                <Show when={stacked(props.item) && !props.open}>
                  <StackCount item={props.item} />
                </Show>
                <Show when={mark()}>
                  {(m) => (
                    <span class={ICON_PILL}>
                      <Icon of={m()} />
                    </span>
                  )}
                </Show>
                <Show when={!props.item.viewedAt}>
                  <span class={ICON_PILL} title="Unviewed" aria-label="Unviewed">
                    <Icon of={EyeOff} />
                  </span>
                </Show>
              </>
            }
            actions={props.open ? "always" : props.show.actions}
            more={
              props.open ? (
                <>
                  <Show when={comparisonOf(props.item)}>
                    {(to) => (
                      <TileButton
                        label="Open Comparison"
                        icon={Columns2}
                        onClick={() => navigate(to())}
                      />
                    )}
                  </Show>
                  <TileButton label="Close" icon={X} onClick={() => togglePile(props.item)} />
                </>
              ) : (
                !props.upscale && <TileMore />
              )
            }
          />
        </Show>
        <TileFoot
          caption={captions()}
          plain={audio()}
          title={props.title || props.item.title || (audio() && mediaLabel(props.item))}
          detail={detail()}
          lead={
            badge() && (
              <span class={[PILL, "max-w-full self-start", !props.reason && reveal(captions())]}>
                <span class="truncate">{badge()}</span>
              </span>
            )
          }
          control={
            <Show when={audio() && !props.selecting}>
              <TilePlay item={props.item} />
            </Show>
          }
          buttons={
            <Show when={!props.selecting}>
              <Show when={!props.upscale && !props.held && props.show.actions !== "never"}>
                <span class={reveal(props.show.actions)}>
                  <TileThumbs
                    item={props.item}
                    onStar={props.onStar}
                    onHide={props.onHide}
                    onAccept={props.onAccept}
                  />
                </span>
              </Show>
              {/* Without actions, a given verdict stays as a mark. */}
              <Show when={!props.upscale && !props.held && props.show.actions === "never"}>
                <TileThumbs
                  item={props.item}
                  onStar={props.onStar}
                  onHide={props.onHide}
                  onAccept={props.onAccept}
                  quiet
                />
              </Show>
            </Show>
          }
        />
        <Show when={props.upscale}>{(job) => <TileUpscale job={job()} />}</Show>
      </div>
      <Show when={props.line}>
        {(line) => (
          <span
            class="block px-1.5 text-xs wrap-anywhere text-muted"
            style={{ height: `${line().height}px`, "line-height": `${scaled(LINE)}px` }}
          >
            {line().text}
          </span>
        )}
      </Show>
      <Show when={props.selected}>
        <Ring flat />
      </Show>
      <Show when={props.selecting}>
        <Tick square={props.square} on={props.selected} />
      </Show>
    </a>
  );
}
