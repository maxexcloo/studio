import { Check, Maximize2, MessageSquare, Pencil, Plug, WandSparkles } from "lucide";
import { createSignal, For, onCleanup, Show } from "solid-js";

import { displayUrl, fileUrl, thumbUrl, warmedPlaceholderOf } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { dayLabel, duration, timeLabel } from "../../lib/format";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { LINE, LINE_MIN_WIDTH, type Box, type Cell } from "./layout";
import { TileActions, TileThumbs, TileUpscale } from "./tile-actions";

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
/** A corner mark's circle, matching Like and Dislike's. */
const MARK = "grid size-6 place-items-center rounded-full bg-scrim";
/** Tiles narrower than this show only the time, not the day. */
const DAY_MIN_WIDTH = 240;
/** With a pointer that hovers, a tile's buttons show on hover or focus, so they mount the first time either happens. */
const hovers = matchMedia("(hover: hover)").matches;
/** With a fine pointer a tile drags onto the composer. */
const drags = matchMedia("(pointer: fine)").matches;
export const place = (box: Box) => ({
  left: `${box.left}px`,
  top: `${box.top}px`,
  width: `${box.width}px`,
  height: `${box.height}px`,
});

/** A result: thumbnail on its ThumbHash, a caption (pinned, or on hover with a mouse) with its title and star, and small corner marks. */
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
  onStar: (m: StoreMedia) => void;
  onHide: (m: StoreMedia) => void;
  onStop: (job: number) => void;
}) {
  const [hover, setHover] = createSignal(false);
  const [near, setNear] = createSignal(!hovers);
  const [broken, setBroken] = createSignal(false);
  const [loaded, setLoaded] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const [fallback, setFallback] = createSignal(false);
  let retry: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(retry));
  const image = () => props.item.kind === "image";
  // A tile wider than the thumbnail covers shows the display copy.
  const large = () => image() && props.box.width * devicePixelRatio > THUMB_REACH;
  const src = () => {
    const base = (large() || fallback() ? displayUrl : thumbUrl)(props.item);
    return attempt() ? `${base}${base.includes("?") ? "&" : "?"}retry=${attempt()}` : base;
  };
  // A thumbnail that fails is retried after 1, 2 and 4 s, then the display copy is tried the same way.
  const failed = () => {
    if (attempt() < RETRIES)
      retry = setTimeout(() => setAttempt(attempt() + 1), 1000 * 2 ** attempt());
    else if (image() && !large() && !fallback()) {
      setFallback(true);
      setAttempt(0);
    } else setBroken(true);
  };
  const starred = () => props.item.verdict === "star";
  const mark = () =>
    ORIGIN_MARKS[props.item.origin] ??
    (props.item.action ? ACTION_MARKS[props.item.action] : undefined);
  return (
    <div
      data-id={props.item.id}
      tabindex="0"
      role="button"
      aria-label={props.item.title || (props.item.kind === "video" ? "Video" : "Image")}
      aria-pressed={props.selecting ? (props.selected ? "true" : "false") : undefined}
      draggable={drags ? "true" : "false"}
      onDragStart={(e) =>
        e.dataTransfer?.setData("application/x-studio-media", String(props.item.id))
      }
      class="group absolute cursor-pointer overflow-hidden rounded-tile outline-none after:pointer-events-none after:absolute after:inset-0 after:rounded-tile after:ring-1 after:ring-white/10 after:ring-inset focus-visible:ring-2 focus-visible:ring-focus"
      style={{ ...place(props.box), background: warmedPlaceholderOf(props.item) }}
      // Hovering a video tile plays it muted with a mouse; touch never autoplays.
      onPointerEnter={(e) => {
        setNear(true);
        if (props.item.kind === "video" && e.pointerType === "mouse") setHover(true);
      }}
      onPointerLeave={() => setHover(false)}
      onFocusIn={() => setNear(true)}
    >
      <Show when={!broken()} fallback={<div class="size-full bg-default" />}>
        <img
          src={src()}
          alt=""
          loading={props.eager ? "eager" : "lazy"}
          fetchpriority={props.eager ? "high" : "auto"}
          decoding="async"
          draggable="false"
          onLoad={() => setLoaded(true)}
          onError={failed}
          class={[
            "size-full object-cover select-none transition-opacity duration-(--duration-fast)",
            loaded() ? { "opacity-40": props.item.verdict === "hide" } : "opacity-0",
          ]}
        />
      </Show>
      <Show when={hover()}>
        <video
          src={fileUrl(props.item)}
          autoplay
          muted
          loop
          playsinline
          class="absolute inset-0 size-full object-cover"
        />
      </Show>
      <div
        class={[
          "pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-1 bg-linear-to-t from-black/50 to-transparent p-(--tile-inset) pt-4 pr-18 pointer-coarse:pr-22 text-xs text-white transition-opacity duration-(--duration-fast)",
          // Unpinned, the caption shows only on hover or focus.
          {
            "opacity-0 group-focus-visible:opacity-100 [@media(hover:hover)]:group-hover:opacity-100":
              !props.captions,
          },
        ]}
      >
        <span class="truncate font-medium">
          {[props.item.title, props.detail].filter(Boolean).join(" · ")}
        </span>
        <time
          datetime={new Date(props.item.createdAt).toISOString()}
          class="w-fit max-w-full truncate rounded-sm bg-scrim px-1.5 leading-6 tabular-nums opacity-0 transition-opacity duration-(--duration-fast) group-focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:hidden"
        >
          {timeLabel(props.item.createdAt)}
          {props.byDay || props.box.width < DAY_MIN_WIDTH
            ? ""
            : `, ${dayLabel(props.item.createdAt)}`}
        </time>
      </div>
      <Show when={near() && !props.selecting && !props.upscale}>
        <TileThumbs item={props.item} onStar={props.onStar} onHide={props.onHide} />
      </Show>
      <Show when={props.item.kind === "video"}>
        <span class="absolute top-(--tile-inset) right-(--tile-inset) rounded-sm bg-scrim px-1.5 text-xs leading-6 font-medium text-white tabular-nums transition-opacity duration-(--duration-fast) group-hover:opacity-0 group-focus-within:opacity-0 [@media(hover:none)]:opacity-100">
          {duration(props.item.duration)}
        </span>
      </Show>
      <div class="absolute top-(--tile-inset) left-(--tile-inset) flex gap-1 text-white [&_svg]:size-3.5">
        <Show when={starred() && !props.selecting}>
          <span class={`${MARK} [@media(hover:none)]:hidden`}>
            <Icon of={LIKE} class="pop fill-star text-star" />
          </span>
        </Show>
        <Show when={props.item.verdict === "hide"}>
          <span class={MARK}>
            <Icon of={DISLIKE} />
          </span>
        </Show>
        <Show when={!props.selecting && mark()}>
          {(m) => (
            <span class={MARK}>
              <Icon of={m()} />
            </span>
          )}
        </Show>
      </div>
      <Show when={hovers && near() && !props.selecting && !props.upscale}>
        <TileActions />
      </Show>
      <Show when={props.upscale}>
        {(job) => (
          <TileUpscale job={job()} title={props.item.title} onStop={() => props.onStop(job().id)} />
        )}
      </Show>
      <Show when={props.selecting}>
        <span
          class={[
            "absolute top-(--tile-inset) left-(--tile-inset) grid size-6 place-items-center rounded-full border-2",
            props.selected
              ? "tick border-white bg-accent text-accent-foreground"
              : "border-white/80 bg-veil",
          ]}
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

/** The Differences line under each tile of a row that has one. */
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
              class="pointer-events-none absolute truncate px-0.5 text-xs text-muted"
              style={{
                left: `${t.box.left}px`,
                width: `${t.box.width}px`,
                top: `${t.box.top + t.box.height}px`,
                "line-height": `${LINE}px`,
              }}
              title={line()}
            >
              {line()}
            </span>
          )}
        </Show>
      )}
    </For>
  );
}
