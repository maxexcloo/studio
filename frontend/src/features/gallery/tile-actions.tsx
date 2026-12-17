import { Ellipsis, Pause, Play } from "lucide";
import { createSignal, onCleanup } from "solid-js";

import { fileUrl } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";

// One clip plays from the gallery at a time, with sound, as its Play was pressed for it.
const [playing, setPlaying] = createSignal(0, { ownedWrite: true });
let player: HTMLAudioElement | undefined;
const stop = () => {
  player?.pause();
  player = undefined;
  setPlaying(0);
};
document.addEventListener("visibilitychange", () => document.hidden && stop());

/** Play over an audio tile, top left: plays the clip in place, and Pause stops it. */
export function TilePlay(props: { item: StoreMedia }) {
  const on = () => playing() === props.item.id;
  onCleanup(() => on() && stop());
  const toggle = () => {
    const again = !on();
    stop();
    if (!again) return;
    const p = (player = new Audio(fileUrl(props.item)));
    p.addEventListener("ended", () => player === p && stop());
    void p.play().then(
      () => player === p && setPlaying(props.item.id),
      () => player === p && stop(),
    );
  };
  return (
    <button
      type="button"
      tabindex="-1"
      title={on() ? "Pause" : "Play"}
      aria-label={on() ? "Pause" : "Play"}
      class="absolute top-(--tile-inset) left-(--tile-inset) grid size-9 place-items-center rounded-full bg-scrim text-on-media hover:bg-shade/75 focus-visible:ring-2 focus-visible:ring-focus pointer-coarse:size-11"
      onClick={(e) => {
        e.stopPropagation();
        toggle();
      }}
    >
      <Icon of={on() ? Pause : Play} class="size-4 fill-current" />
    </button>
  );
}

/** ⋯ over a tile for a pointer that hovers; it opens the grid's context menu at the button. */
export function TileActions() {
  return (
    <div class="absolute top-(--tile-inset) right-(--tile-inset) hidden opacity-0 transition-opacity duration-(--duration-fast) group-focus-visible:opacity-100 group-hover:opacity-100 starting:opacity-0 [@media(hover:hover)]:flex">
      <button
        type="button"
        tabindex="-1"
        title="Actions"
        aria-label="Actions"
        class="grid size-7 place-items-center rounded-full bg-scrim text-on-media hover:bg-shade/75 focus-visible:ring-2 focus-visible:ring-focus"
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

/** Like and Dislike in the bottom-right corner: with a mouse on hover, and the one given stays; quiet, only the given one. */
export function TileThumbs(props: {
  item: StoreMedia;
  onStar: (m: StoreMedia) => void;
  onHide: (m: StoreMedia) => void;
  /** Only the given one, as a mark a tap passes through to the tile. */
  quiet?: boolean;
}) {
  // One string, set at once, rather than a list the renderer adds token by token.
  const thumb = (on: boolean, color: string) =>
    `${props.quiet ? (on ? "pointer-events-none" : "hidden") : "pointer-events-auto"} grid h-9 w-8 pointer-coarse:h-11 pointer-coarse:w-9 place-items-center rounded-full transition-opacity duration-(--duration-fast) starting:opacity-0 focus-visible:ring-2 focus-visible:ring-focus ${
      on
        ? `${color} [&_svg]:fill-current`
        : "text-on-media [&>span]:bg-scrim [@media(hover:hover)]:hidden [@media(hover:hover)]:group-focus-visible:grid [@media(hover:hover)]:group-hover:grid"
    }`;
  const liked = () => props.item.verdict === "star",
    disliked = () => props.item.verdict === "hide";
  return (
    <span class="absolute right-0.5 bottom-0.5 flex pointer-coarse:-mr-0.5 pointer-coarse:-mb-0.5">
      <button
        type="button"
        tabindex="-1"
        title={liked() ? "Undo Like" : "Like"}
        aria-label={liked() ? "Undo Like" : "Like"}
        class={thumb(liked(), "text-brand-foreground [&>span]:bg-brand")}
        onClick={(e) => {
          e.stopPropagation();
          props.onStar(props.item);
        }}
      >
        <span class="grid size-7 place-items-center rounded-full">
          <Icon of={LIKE} class="size-3.5" />
        </span>
      </button>
      <button
        type="button"
        tabindex="-1"
        title={disliked() ? "Undo Dislike" : "Dislike"}
        aria-label={disliked() ? "Undo Dislike" : "Dislike"}
        class={thumb(disliked(), "text-danger-foreground [&>span]:bg-danger")}
        onClick={(e) => {
          e.stopPropagation();
          props.onHide(props.item);
        }}
      >
        <span class="grid size-7 place-items-center rounded-full">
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

/** A running upscale of this tile's image: its progress along the foot; the queue stops it. */
export function TileUpscale(props: { job: StoreJob }) {
  const percent = () =>
    props.job.status === "running" && props.job.progress > 0
      ? ` · ${Math.round(props.job.progress)}%`
      : "";
  return (
    <>
      <div class="absolute inset-0 grid place-content-center justify-items-center gap-2 bg-veil text-xs text-on-media">
        <span class="rounded-full bg-scrim px-2 py-0.5 font-medium tabular-nums">
          {props.job.waiting || (PHASE[props.job.status] ?? "Upscaling") + percent()}
        </span>
      </div>
      <span
        class="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-brand transition-transform duration-300"
        style={{ transform: `scaleX(${props.job.progress / 100})` }}
      />
    </>
  );
}
