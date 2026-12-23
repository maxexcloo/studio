import { Check, Ellipsis, Pause, Play } from "lucide";
import { createSignal, onCleanup } from "solid-js";

import { fileUrl } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { ready } from "../../queries/client";
import { useModelTimes } from "../../queries/models";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { timeLeft, useNow } from "../activity/model";

// One clip plays from the gallery at a time, with sound, as its Play was pressed for it.
const [playing, setPlaying] = createSignal(0, { ownedWrite: true });
let player: HTMLAudioElement | undefined;
const stop = () => {
  player?.pause();
  player = undefined;
  setPlaying(0);
};
document.addEventListener("visibilitychange", () => document.hidden && stop());

/** Play over an audio tile, above Like and Dislike and their size: plays the clip in place, and Pause stops it. */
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
      class="absolute right-0.5 bottom-9.5 grid h-9 w-8 place-items-center rounded-full text-on-media focus-visible:ring-2 focus-visible:ring-focus pointer-coarse:right-0 pointer-coarse:bottom-11 pointer-coarse:size-11 [&>span]:bg-scrim hover:[&>span]:bg-shade/75"
      onClick={(e) => {
        e.stopPropagation();
        toggle();
      }}
    >
      <span class="grid size-7 place-items-center rounded-full">
        <Icon of={on() ? Pause : Play} class="size-3.5 fill-current" />
      </span>
    </button>
  );
}

/** ⋯ in a desktop tile's top-right corner; it opens the grid's context menu at the button. */
export function TileActions() {
  return (
    <div class="absolute top-(--tile-inset) right-(--tile-inset) flex">
      <button
        type="button"
        tabindex="-1"
        title="More"
        aria-label="More"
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

/** Like and Dislike in the bottom-right corner; quiet, only the given one. */
export function TileThumbs(props: {
  item: StoreMedia;
  onStar: (m: StoreMedia) => void;
  onHide: (m: StoreMedia) => void;
  /** Accept takes Dislike's place on an item held back from the gallery. */
  onAccept?: (m: StoreMedia) => void;
  /** Only the given one, as a mark a tap passes through to the tile. */
  quiet?: boolean;
}) {
  // One string, set at once, rather than a list the renderer adds token by token.
  const thumb = (on: boolean, color: string) =>
    `${props.quiet ? (on ? "pointer-events-none" : "hidden") : "pointer-events-auto"} grid h-9 w-8 pointer-coarse:size-11 place-items-center rounded-full transition-opacity duration-(--duration-fast) starting:opacity-0 focus-visible:ring-2 focus-visible:ring-focus ${
      on
        ? `${color} [&_svg]:fill-current`
        : "text-on-media [&>span]:bg-scrim hover:[&>span]:bg-shade/75"
    }`;
  const liked = () => props.item.verdict === "star",
    disliked = () => props.item.verdict === "hide";
  const second = () => (props.onAccept ? "Accept" : disliked() ? "Undo Dislike" : "Dislike");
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
        title={second()}
        aria-label={second()}
        class={thumb(!props.onAccept && disliked(), "text-danger-foreground [&>span]:bg-danger")}
        onClick={(e) => {
          e.stopPropagation();
          (props.onAccept ?? props.onHide)(props.item);
        }}
      >
        <span class="grid size-7 place-items-center rounded-full">
          <Icon of={props.onAccept ? Check : DISLIKE} class="size-3.5" />
        </span>
      </button>
    </span>
  );
}

const PHASE: Record<string, string> = {
  cancelling: "Stopping Upscale",
  queued: "Upscale Waiting",
  running: "Upscaling",
};

/**
 * A running upscale of this tile's image: its time left, by its upscaler's usual run where it
 * reports no steps, and its progress along the foot; the queue stops it.
 */
export function TileUpscale(props: { job: StoreJob }) {
  const now = useNow(),
    times = useModelTimes();
  const percent = () => {
    if (props.job.status !== "running") return "";
    const left = timeLeft(props.job, now(), ready(times)?.[props.job.model]);
    if (left) return ` · ${left}`;
    return props.job.progress > 0 ? ` · ${Math.round(props.job.progress)}%` : "";
  };
  return (
    <>
      <div class="absolute inset-0 grid place-content-center justify-items-center gap-2 bg-veil text-xs text-on-media">
        <span class="rounded-full bg-scrim px-2 py-0.5 font-medium tabular-nums">
          {props.job.waiting || (PHASE[props.job.status] ?? "Upscaling") + percent()}
        </span>
      </div>
      <span
        class="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-brand transition-transform duration-(--duration-base)"
        style={{ transform: `scaleX(${props.job.progress / 100})` }}
      />
    </>
  );
}
