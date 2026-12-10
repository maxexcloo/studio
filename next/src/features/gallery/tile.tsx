import {
  Check,
  EyeOff,
  Maximize2,
  MessageSquare,
  Pencil,
  Plug,
  RotateCcw,
  Star,
  WandSparkles,
  X,
} from "lucide";
import { createSignal, For, Show } from "solid-js";
import type { StoreJob, StoreMedia } from "studio-web/types";

import { fileUrl, placeholderOf, thumbUrl } from "../../api/media";
import { dayLabel, duration, timeLabel } from "../../lib/format";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { LINE, type Box, type Cell } from "./layout";

type MediaCell = Extract<Cell, { type: "media" }>;

const ORIGIN_MARKS: Record<string, typeof Star> = {
  chat: MessageSquare,
  mcp: Plug,
  dream: WandSparkles,
};
const ACTION_MARKS: Record<string, typeof Star> = { edit: Pencil, upscale: Maximize2 };
const place = (box: Box) => ({
  left: `${box.left}px`,
  width: `${box.width}px`,
  height: `${box.height}px`,
});

/** A result: thumbnail on its ThumbHash, a light caption (title and star) and small corner marks. */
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
}) {
  const [hover, setHover] = createSignal(false);
  const starred = () => props.item.verdict === "star";
  const mark = () =>
    ORIGIN_MARKS[props.item.origin] ??
    (props.item.action ? ACTION_MARKS[props.item.action] : undefined);
  return (
    <div
      data-id={props.item.id}
      tabindex="0"
      role="button"
      aria-label={props.item.title}
      aria-pressed={props.selecting ? (props.selected ? "true" : "false") : undefined}
      draggable={matchMedia("(pointer: fine)").matches ? "true" : "false"}
      onDragStart={(e) =>
        e.dataTransfer?.setData("application/x-studio-media", String(props.item.id))
      }
      class="group absolute top-0 cursor-pointer overflow-hidden rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-focus"
      style={{ ...place(props.box), background: placeholderOf(props.item) }}
      // Hovering a video tile plays it muted with a mouse; touch never autoplays.
      onPointerEnter={(e) =>
        props.item.kind === "video" && e.pointerType === "mouse" && setHover(true)
      }
      onPointerLeave={() => setHover(false)}
    >
      <img
        src={thumbUrl(props.item)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        class={[
          "size-full object-cover select-none",
          { "opacity-40": props.item.verdict === "hide" },
        ]}
      />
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
      <Show
        when={props.captions}
        fallback={
          <Show when={starred()}>
            <Icon
              of={Star}
              class="pop absolute right-1.5 bottom-1.5 size-3.5 fill-star text-star drop-shadow"
            />
          </Show>
        }
      >
        <div class="pointer-events-none absolute inset-x-0 bottom-0 flex items-end gap-1 bg-linear-to-t from-black/70 to-transparent px-2 pt-6 pb-1.5 text-xs text-white">
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="truncate font-medium">{props.item.title}</span>
            <Show when={props.detail}>
              <span class="truncate opacity-80">{props.detail}</span>
            </Show>
          </span>
          <Show when={starred()}>
            <Icon of={Star} class="pop size-3.5 shrink-0 fill-star text-star" />
          </Show>
        </div>
      </Show>
      <time
        datetime={new Date(props.item.createdAt).toISOString()}
        class="pointer-events-none absolute right-1.5 bottom-1.5 rounded-sm bg-black/60 px-1 text-xs leading-5 text-white tabular-nums transition-opacity group-focus-visible:opacity-100 group-hover:opacity-100 md:px-1.5 [@media(hover:hover)]:opacity-0"
      >
        {timeLabel(props.item.createdAt)}
        {props.byDay ? "" : `, ${dayLabel(props.item.createdAt)}`}
      </time>
      <Show when={props.item.kind === "video"}>
        <span class="absolute top-1.5 right-1.5 rounded-sm bg-black/60 px-1.5 text-xs leading-5 font-medium text-white tabular-nums">
          {duration(props.item.duration)}
        </span>
      </Show>
      <div class="absolute top-1.5 left-1.5 flex gap-1 text-white drop-shadow-[0_1px_2px_rgb(0_0_0/0.8)] [&_svg]:size-3.5">
        <Show when={props.item.verdict === "hide"}>
          <Icon of={EyeOff} />
        </Show>
        <Show when={!props.selecting && mark()}>{(m) => <Icon of={m()} />}</Show>
      </div>
      <Show when={props.selecting}>
        <span
          class={[
            "absolute top-1.5 left-1.5 grid size-6 place-items-center rounded-full border-2",
            props.selected
              ? "tick border-white bg-accent text-accent-foreground"
              : "border-white/80 bg-black/30",
          ]}
        >
          <Show when={props.selected}>
            <Icon of={Check} class="size-3.5" />
          </Show>
        </span>
      </Show>
      <Show when={props.selected}>
        <span class="pointer-events-none absolute inset-0 rounded-sm ring-3 ring-accent ring-inset" />
      </Show>
    </div>
  );
}

/** One result of a job still in the queue: its partial preview or a blank, progress, and Stop or Retry. */
export function WorkTile(props: {
  job: StoreJob;
  index: number;
  box: Box;
  preview?: string;
  onStop: () => void;
  onRetry: () => void;
  onClear: () => void;
}) {
  const failed = () => props.job.status === "failed";
  const label = () =>
    failed()
      ? "Failed"
      : props.job.status === "running"
        ? `${Math.round(props.job.progress)}%`
        : props.job.queuePosition
          ? `Waiting · ${props.job.queuePosition} in Line`
          : "Waiting";
  return (
    <div
      data-job={props.job.id}
      class="absolute top-0 overflow-hidden rounded-sm bg-default"
      style={place(props.box)}
    >
      <Show when={props.preview}>
        {(src) => (
          <img src={src()} alt="" class="size-full scale-110 object-cover opacity-80 blur-md" />
        )}
      </Show>
      <div class="absolute inset-0 flex flex-col justify-between p-2 text-xs">
        <div class="flex items-start justify-between gap-1">
          <span class="flex items-center gap-1.5 rounded-full bg-background/70 px-2 py-0.5 font-medium tabular-nums">
            <Show when={!failed()}>
              <Spinner class="size-3!" />
            </Show>
            {label()}
          </span>
          <Show when={!failed()}>
            <button
              type="button"
              aria-label="Stop"
              title="Stop"
              onClick={(e) => {
                e.stopPropagation();
                props.onStop();
              }}
              class="grid size-8 place-items-center rounded-full bg-background/70 hover:bg-background"
            >
              <Icon of={X} class="size-4" />
            </button>
          </Show>
        </div>
        <Show when={failed()} fallback={<p class="line-clamp-2 text-muted">{props.job.prompt}</p>}>
          <div class="space-y-2">
            <p class="line-clamp-3 text-foreground">{props.job.error}</p>
            <div class="flex gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onRetry();
                }}
                class="button button--secondary button--sm"
              >
                <Icon of={RotateCcw} class="size-3.5" />
                Retry
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onClear();
                }}
                class="button button--ghost button--sm"
              >
                Clear
              </button>
            </div>
          </div>
        </Show>
      </div>
      <Show when={!failed()}>
        <span
          class="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-brand transition-transform duration-300"
          style={{ transform: `scaleX(${props.job.progress / 100})` }}
        />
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
        <Show when={t.cell.type === "media" && props.lines.get((t.cell as MediaCell).item.id)}>
          {(line) => (
            <span
              class="pointer-events-none absolute truncate px-0.5 text-xs text-muted"
              style={{
                left: `${t.box.left}px`,
                width: `${t.box.width}px`,
                top: `${t.box.height}px`,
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
