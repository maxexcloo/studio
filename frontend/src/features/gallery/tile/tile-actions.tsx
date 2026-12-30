import { Check, Pause, Play } from "lucide";
import { createSignal, onCleanup, Show } from "solid-js";

import { fileUrl } from "../../../api/media";
import type { StoreJob, StoreMedia } from "../../../api/types.gen";
import { timeLeft, useNow } from "../../../app/items/job-time";
import { watchSeen } from "../../../lib/playback/seen";
import { ready } from "../../../queries/client/client";
import { useModelTimes } from "../../../queries/models/models";
import { DISLIKE, LIKE } from "../../../ui/marks/icon";
import { PILL, TileButton } from "../../../ui/media/tile-corners";

// One clip plays from the gallery at a time, with sound, as its Play was pressed for it.
const [playing, setPlaying] = createSignal(0, { ownedWrite: true });
let player: HTMLAudioElement | undefined;
let unwatch: (() => void) | undefined;
const stop = () => {
  unwatch?.();
  unwatch = undefined;
  if (player) {
    player.pause();
    player.removeAttribute("src");
    player.load();
    player = undefined;
  }
  setPlaying(0);
};

/** Play on an audio tile, before its caption: plays the clip in place, and Pause stops it. */
export function TilePlay(props: { item: StoreMedia }) {
  const on = () => playing() === props.item.id;
  onCleanup(() => on() && stop());
  const toggle = (el: Element) => {
    const again = !on();
    stop();
    if (!again) return;
    const p = (player = new Audio(fileUrl(props.item)));
    unwatch = watchSeen(el, (seen) => !seen && player === p && stop());
    p.addEventListener("ended", () => player === p && stop());
    void p.play().then(
      () => player === p && setPlaying(props.item.id),
      () => player === p && stop(),
    );
  };
  return (
    <TileButton
      label={on() ? "Pause" : "Play"}
      icon={on() ? Pause : Play}
      on="text-on-media"
      onClick={(e) => toggle(e.currentTarget as Element)}
    />
  );
}

/** Like and Dislike, as a tile's buttons; quiet, only the given one, as a mark. */
export function TileThumbs(props: {
  item: StoreMedia;
  onStar: (m: StoreMedia) => void;
  onHide: (m: StoreMedia) => void;
  /** Accept takes Dislike's place on an item held back from the gallery. */
  onAccept?: (m: StoreMedia) => void;
  quiet?: boolean;
}) {
  const liked = () => props.item.verdict === "star",
    disliked = () => !props.onAccept && props.item.verdict === "hide";
  return (
    <span class="flex gap-1">
      <Show when={!props.quiet || liked()}>
        <TileButton
          label={liked() ? "Undo Like" : "Like"}
          icon={LIKE}
          on={liked() ? "text-star" : undefined}
          quiet={props.quiet}
          onClick={() => props.onStar(props.item)}
        />
      </Show>
      <Show when={!props.quiet || disliked()}>
        <TileButton
          label={props.onAccept ? "Accept" : disliked() ? "Undo Dislike" : "Dislike"}
          icon={props.onAccept ? Check : DISLIKE}
          on={disliked() ? "text-danger" : undefined}
          quiet={props.quiet}
          onClick={() => (props.onAccept ?? props.onHide)(props.item)}
        />
      </Show>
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
  const now = useNow(() => props.job.status === "running"),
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
        <span class={PILL}>
          {(props.job.status !== "queued" && props.job.waiting) ||
            (PHASE[props.job.status] ?? "Upscaling") + percent()}
        </span>
      </div>
      <span
        class="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-brand transition-transform duration-(--duration-base)"
        style={{ transform: `scaleX(${props.job.progress / 100})` }}
      />
    </>
  );
}
