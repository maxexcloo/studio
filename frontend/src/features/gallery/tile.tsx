import { Check, Maximize2, MessageSquare, Pencil, Plug, WandSparkles } from "lucide";
import { createSignal, For, onCleanup, Show } from "solid-js";

import { displayUrl, fileUrl, mediaLabel, thumbUrl, warmedPlaceholderOf } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { dayLabel, duration, timeLabel } from "../../lib/format";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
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

/** A result: thumbnail on its ThumbHash, its time then its origin top right, and a caption (pinned, or on hover with a mouse) in its verdict's row. */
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
      class="group absolute cursor-pointer overflow-hidden rounded-tile outline-none transition-transform duration-(--duration-fast) [&:active:not(:has(button:active))]:scale-98 after:pointer-events-none after:absolute after:inset-0 after:rounded-tile after:ring-1 after:ring-white/10 after:ring-inset focus-visible:ring-2 focus-visible:ring-focus"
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
        class={`pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-black/50 to-transparent pt-6 pr-17 pb-0.5 pl-(--tile-inset) pointer-coarse:pr-19 pointer-coarse:pb-0 text-xs leading-4 text-white transition-opacity duration-(--duration-fast) ${
          // Unpinned, the caption shows only on hover or focus.
          props.captions
            ? ""
            : "opacity-0 group-focus-visible:opacity-100 [@media(hover:hover)]:group-hover:opacity-100"
        }`}
      >
        {/* Title and detail share the thumbs' row. */}
        <div class="flex h-9 flex-col justify-center pointer-coarse:h-11">
          <Show when={props.item.title}>
            <span class="truncate font-medium">{props.item.title}</span>
          </Show>
          <Show when={props.detail}>
            <span class="truncate opacity-80">{props.detail}</span>
          </Show>
        </div>
      </div>
      <Show when={(near() || props.item.verdict) && !props.selecting && !props.upscale}>
        <TileThumbs item={props.item} onStar={props.onStar} onHide={props.onHide} />
      </Show>
      <time
        datetime={new Date(props.item.createdAt).toISOString()}
        class={`absolute top-(--tile-inset) right-(--tile-inset) flex max-w-3/4 items-center gap-1 rounded-xl bg-scrim px-2 py-0.75 text-xs leading-4 font-medium text-white tabular-nums transition-opacity duration-(--duration-fast) ${
          // With a mouse, ⋯ takes its place on hover.
          props.selecting || props.upscale
            ? ""
            : "[@media(hover:hover)]:group-focus-within:opacity-0 [@media(hover:hover)]:group-hover:opacity-0"
        }`}
      >
        <span class="truncate">
          {props.item.kind === "video" ? `${duration(props.item.duration)} · ` : ""}
          {timeLabel(props.item.createdAt)}
          {props.byDay || props.box.width < DAY_MIN_WIDTH
            ? ""
            : `, ${dayLabel(props.item.createdAt)}`}
        </span>
        <Show when={mark()}>{(m) => <Icon of={m()} class="size-3.5 shrink-0" />}</Show>
      </time>
      <Show when={hovers && near() && !props.selecting && !props.upscale}>
        <TileActions />
      </Show>
      <Show when={props.upscale}>{(job) => <TileUpscale job={job()} />}</Show>
      <Show when={props.selecting}>
        <span
          class={`absolute top-(--tile-inset) left-(--tile-inset) grid size-6 place-items-center rounded-full border-2 ${
            props.selected
              ? "tick border-white bg-accent text-accent-foreground"
              : "border-white/80 bg-veil"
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

/** Bumped once the web fonts load, as lines measured before then used a fallback's widths. */
export const [fonts, setFonts] = createSignal(0);
void document.fonts.ready.then(() => setFonts(1));
let measure: CanvasRenderingContext2D | null | undefined;
const measured = new Map<string, number>();

/** How many rows a Differences line wraps to across a tile `width` wide, breaking as its text does. */
export function lineRows(line: string, width: number) {
  measure ??= document.createElement("canvas").getContext("2d");
  if (!measure) return 1;
  const key = `${fonts()} ${width} ${line}`;
  let rows = measured.get(key);
  if (rows) return rows;
  const root = getComputedStyle(document.documentElement);
  measure.font = `${parseFloat(root.getPropertyValue("--text-xs")) * parseFloat(root.fontSize)}px ${root.fontFamily}`;
  // Less the line's own padding (px-0.5).
  const room = width - 4,
    space = measure.measureText(" ").width;
  rows = 1;
  let used = 0;
  for (const word of line.split(" ")) {
    let w = measure.measureText(word).width;
    if (used && used + space + w <= room) {
      used += space + w;
      continue;
    }
    if (used) rows++;
    // A word wider than the line breaks anywhere.
    for (; w > room; w -= room) rows++;
    used = w;
  }
  measured.set(key, rows);
  return rows;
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
