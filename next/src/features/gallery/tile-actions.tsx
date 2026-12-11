import { Ellipsis, Square } from "lucide";
import { Show } from "solid-js";
import type { StoreJob, StoreMedia } from "studio-web/types";

import { DISLIKE, LIKE, Icon } from "../../ui/icon";

const BUTTON =
  "grid size-7 place-items-center rounded-full bg-black/55 text-white hover:bg-black/75 focus-visible:ring-2 focus-visible:ring-focus";

/** Like, Dislike and ⋯ over a tile for a pointer that hovers; ⋯ opens the grid's context menu at the button. */
export function TileActions(props: {
  item: StoreMedia;
  onStar: (m: StoreMedia) => void;
  onHide: (m: StoreMedia) => void;
}) {
  const hidden = () => props.item.verdict === "hide";
  return (
    <div class="absolute top-1.5 right-1.5 hidden gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:flex">
      <button
        type="button"
        tabindex="-1"
        title={props.item.verdict === "star" ? "Unlike" : "Like"}
        aria-label={props.item.verdict === "star" ? "Unlike" : "Like"}
        class={BUTTON}
        onClick={(e) => {
          e.stopPropagation();
          props.onStar(props.item);
        }}
      >
        <Icon
          of={LIKE}
          class={["size-4", { "fill-star text-star": props.item.verdict === "star" }]}
        />
      </button>
      <button
        type="button"
        tabindex="-1"
        title={hidden() ? "Undo Dislike" : "Dislike"}
        aria-label={hidden() ? "Undo Dislike" : "Dislike"}
        class={BUTTON}
        onClick={(e) => {
          e.stopPropagation();
          props.onHide(props.item);
        }}
      >
        <Icon of={DISLIKE} class={["size-4", { "fill-current": hidden() }]} />
      </button>
      <button
        type="button"
        tabindex="-1"
        title="Actions"
        aria-label="Actions"
        class={BUTTON}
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
        <Icon of={Ellipsis} class="size-4" />
      </button>
    </div>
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
      <div class="absolute inset-0 grid place-content-center justify-items-center gap-2 bg-black/35 text-xs text-white">
        <span class="rounded-full bg-black/60 px-2 py-0.5 font-medium tabular-nums">
          {(PHASE[props.job.status] ?? "Upscaling") + percent()}
        </span>
        <Show when={props.job.status !== "cancelling"}>
          <button
            type="button"
            aria-label={`Stop Upscale of ${props.title}`}
            class="flex items-center gap-1 rounded-full bg-black/60 px-2.5 py-1 hover:bg-black/80"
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
