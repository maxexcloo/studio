import { Ellipsis, Square } from "lucide";
import { Show } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";

/** ⋯ over a tile for a pointer that hovers; it opens the grid's context menu at the button. */
export function TileActions() {
  return (
    <div class="absolute top-(--tile-inset) right-(--tile-inset) hidden opacity-0 transition-opacity duration-(--duration-fast) group-focus-within:opacity-100 group-hover:opacity-100 starting:opacity-0 [@media(hover:hover)]:flex">
      <button
        type="button"
        tabindex="-1"
        title="Actions"
        aria-label="Actions"
        class="grid size-6 place-items-center rounded-sm bg-scrim text-white hover:bg-black/75 focus-visible:ring-2 focus-visible:ring-focus"
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          e.currentTarget.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              clientX: r.left,
              clientY: r.bottom,
            }),
          );
        }}
      >
        <Icon of={Ellipsis} class="size-3.5" />
      </button>
    </div>
  );
}

/** Like and Dislike in the bottom-right corner: always there on touch, on hover with a mouse. */
export function TileThumbs(props: {
  item: StoreMedia;
  onStar: (m: StoreMedia) => void;
  onHide: (m: StoreMedia) => void;
}) {
  const thumb = (on: boolean, color: string) => [
    "pointer-events-auto grid size-9 pointer-coarse:size-11 place-items-center rounded-full focus-visible:ring-2 focus-visible:ring-focus",
    on ? `${color} [&_svg]:fill-current [&>span]:bg-white` : "text-white [&>span]:bg-scrim",
  ];
  const liked = () => props.item.verdict === "star",
    disliked = () => props.item.verdict === "hide";
  return (
    <span class="absolute right-0 bottom-0 flex opacity-100 pointer-coarse:-mr-1 pointer-coarse:-mb-1 transition-opacity duration-(--duration-fast) group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:starting:opacity-0">
      <button
        type="button"
        tabindex="-1"
        title={liked() ? "Unlike" : "Like"}
        aria-label={liked() ? "Unlike" : "Like"}
        class={thumb(liked(), "text-star")}
        onClick={(e) => {
          e.stopPropagation();
          props.onStar(props.item);
        }}
      >
        <span class="grid size-6 place-items-center rounded-full">
          <Icon of={LIKE} class="size-3.5" />
        </span>
      </button>
      <button
        type="button"
        tabindex="-1"
        title={disliked() ? "Undo Dislike" : "Dislike"}
        aria-label={disliked() ? "Undo Dislike" : "Dislike"}
        class={thumb(disliked(), "text-danger")}
        onClick={(e) => {
          e.stopPropagation();
          props.onHide(props.item);
        }}
      >
        <span class="grid size-6 place-items-center rounded-full">
          <Icon of={DISLIKE} class="size-3.5" />
        </span>
      </button>
    </span>
  );
}

const PHASE: Record<string, string> = {
  cancelling: "Stopping Upscale",
  queued: "Upscale Queued",
  running: "Upscaling",
};

/** A running upscale of this tile's image: its progress along the foot and a Stop. */
export function TileUpscale(props: { job: StoreJob; title: string; onStop: () => void }) {
  const percent = () =>
    props.job.status === "running" && props.job.progress > 0
      ? ` · ${Math.round(props.job.progress)}%`
      : "";
  return (
    <>
      <div class="absolute inset-0 grid place-content-center justify-items-center gap-2 bg-veil text-xs text-white">
        <span class="rounded-full bg-scrim px-2 py-0.5 font-medium tabular-nums">
          {props.job.waiting || (PHASE[props.job.status] ?? "Upscaling") + percent()}
        </span>
        <Show when={props.job.status !== "cancelling"}>
          <button
            type="button"
            aria-label={`Stop Upscale of ${props.title}`}
            class="flex items-center gap-1 rounded-full bg-scrim px-2.5 py-1 hover:bg-black/80"
            onClick={(e) => {
              e.stopPropagation();
              props.onStop();
            }}
          >
            <Icon of={Square} class="size-3 fill-current" />
            Stop Upscale
          </button>
        </Show>
      </div>
      <span
        class="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-brand transition-transform duration-300"
        style={{ transform: `scaleX(${props.job.progress / 100})` }}
      />
    </>
  );
}
