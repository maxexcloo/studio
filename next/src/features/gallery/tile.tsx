import { Check, EyeOff, Maximize2, MessageSquare, Pencil, Plug, Star, WandSparkles } from "lucide";
import { createSignal, For, Show } from "solid-js";
import type { StoreJob, StoreMedia } from "studio-web/types";

import { fileUrl, placeholderOf, thumbUrl } from "../../api/media";
import { dayLabel, duration, timeLabel } from "../../lib/format";
import { Icon } from "../../ui/icon";
import { LINE, type Box, type Cell } from "./layout";
import { TileActions, TileUpscale } from "./tile-actions";

type MediaCell = Extract<Cell, { type: "media" }>;

const ORIGIN_MARKS: Record<string, typeof Star> = {
  chat: MessageSquare,
  mcp: Plug,
  dream: WandSparkles,
};
const ACTION_MARKS: Record<string, typeof Star> = {
  edit: Pencil,
  upscale: Maximize2,
};
export const place = (box: Box) => ({
  left: `${box.left}px`,
  top: `${box.top}px`,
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
  /** Its upscale while queued or running. */
  upscale?: StoreJob;
  onStar: (m: StoreMedia) => void;
  onHide: (m: StoreMedia) => void;
  onStop: (job: number) => void;
}) {
  const [hover, setHover] = createSignal(false);
  const [broken, setBroken] = createSignal(false);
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
      class="group absolute cursor-pointer overflow-hidden rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-focus"
      style={{ ...place(props.box), background: placeholderOf(props.item) }}
      // Hovering a video tile plays it muted with a mouse; touch never autoplays.
      onPointerEnter={(e) =>
        props.item.kind === "video" && e.pointerType === "mouse" && setHover(true)
      }
      onPointerLeave={() => setHover(false)}
    >
      <Show when={!broken()} fallback={<div class="size-full bg-default" />}>
        <img
          src={thumbUrl(props.item)}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setBroken(true)}
          class={[
            "size-full object-cover select-none",
            { "opacity-40": props.item.verdict === "hide" },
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
          "pointer-events-none absolute inset-x-0 bottom-0 flex items-end gap-1 px-1.5 pb-1 text-xs text-white",
          {
            "bg-linear-to-t from-black/50 to-transparent pt-4": props.captions,
          },
        ]}
      >
        <span class="min-w-0 flex-1 truncate font-medium">
          <Show when={props.captions}>
            {[props.item.title, props.detail].filter(Boolean).join(" · ")}
          </Show>
        </span>
        <Show when={starred()}>
          <Icon of={Star} class="pop size-3.5 shrink-0 fill-star text-star drop-shadow" />
        </Show>
        <time
          datetime={new Date(props.item.createdAt).toISOString()}
          class={[
            "shrink-0 tabular-nums transition-opacity group-focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0",
            { "rounded-sm bg-black/60 px-1 leading-5": !props.captions },
          ]}
        >
          {timeLabel(props.item.createdAt)}
          {props.byDay ? "" : `, ${dayLabel(props.item.createdAt)}`}
        </time>
      </div>
      <Show when={props.item.kind === "video"}>
        <span class="absolute top-1.5 right-1.5 rounded-sm transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 [@media(hover:none)]:opacity-100 bg-black/60 px-1.5 text-xs leading-5 font-medium text-white tabular-nums">
          {duration(props.item.duration)}
        </span>
      </Show>
      <div class="absolute top-1.5 left-1.5 flex gap-1 text-white drop-shadow-[0_1px_2px_rgb(0_0_0/0.8)] [&_svg]:size-3.5">
        <Show when={props.item.verdict === "hide"}>
          <Icon of={EyeOff} />
        </Show>
        <Show when={!props.selecting && mark()}>{(m) => <Icon of={m()} />}</Show>
      </div>
      <Show when={!props.selecting && !props.upscale}>
        <TileActions item={props.item} onStar={props.onStar} onHide={props.onHide} />
      </Show>
      <Show when={props.upscale}>
        {(job) => (
          <TileUpscale job={job()} title={props.item.title} onStop={() => props.onStop(job().id)} />
        )}
      </Show>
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
        <span class="pointer-events-none absolute inset-0 rounded-[4px] ring-3 ring-accent ring-inset" />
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
