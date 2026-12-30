import { useQuery } from "@tanstack/solid-query";
import { Music, Pause, Play } from "lucide";
import { createEffect, For, onCleanup, Show } from "solid-js";

import { thumbUrl } from "../../../api/media";
import type { StoreMedia } from "../../../api/types.gen";
import { queries } from "../../../data/cache/queries";
import { desktop } from "../../../lib/screen/viewport";
import { duration } from "../../../lib/values/format";
import { ready } from "../../../queries/client/client";
import type { Model } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { usePlayback } from "../../../ui/media/video-controls";

/**
 * A clip's stage between the viewer's bars: its artwork, the words it was made from (the text spoken
 * or the lyrics), its style or instructions and voice, then its waveform and Play; the bar above
 * holds its title, model and length. Only the words, waveform and Play take touches; the rest pass through to the viewer.
 */
export function AudioPanel(props: {
  item: StoreMedia;
  models?: Model[];
  video?: HTMLVideoElement;
}) {
  const wave = useWaveform(() => props.item.id);
  const playback = usePlayback(() => props.video);
  const music = () =>
    props.models?.find((m) => m.id === props.item.model)?.capabilities.audioKind === "music";
  const rows = () =>
    [
      [music() ? "Lyrics" : "Text", props.item.prompt],
      [music() ? "Style" : "Instructions", props.item.settings.instructions],
      ["Voice", props.item.settings.voice],
    ].filter((r): r is [string, string] => !!r[1]);
  return (
    <div class="pointer-events-none flex size-full flex-col items-center gap-6 overflow-hidden px-6 pt-6 pb-3">
      <div class="flex min-h-0 w-full max-w-xl flex-1 flex-col items-center justify-center gap-4">
        <div
          class={[
            "grid shrink-0 place-items-center overflow-hidden rounded-xl bg-linear-to-br from-foreground to-brand shadow-overlay [@media(max-height:36rem)]:hidden",
            desktop() ? "size-44" : "size-32",
          ]}
        >
          <Show
            when={ready(wave)?.cover}
            fallback={<Icon of={Music} class="size-1/3! text-on-media/80" />}
          >
            <img
              src={thumbUrl(props.item)}
              alt=""
              onError={(e) => (e.currentTarget.hidden = true)}
              class="size-full object-cover"
            />
          </Show>
        </div>
        <Show when={rows().length > 0}>
          <div
            data-no-swipe
            class="pointer-events-auto flex min-h-0 w-full flex-col gap-4 overflow-y-auto text-center"
          >
            <For each={rows()} keyed={false}>
              {(r) => (
                <div>
                  <h3 class="text-xs font-medium opacity-60">{r()[0]}</h3>
                  <p class="whitespace-pre-line wrap-break-word">{r()[1]}</p>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
      <div
        data-no-swipe
        onClick={(e) => e.stopPropagation()}
        class="pointer-events-auto flex w-full max-w-xl shrink-0 flex-col items-center"
      >
        <Waveform peaks={ready(wave)?.peaks ?? undefined} video={props.video} playback={playback} />
        <div class="flex w-full justify-between pt-1 text-xs tabular-nums">
          <span>{duration(playback.time())}</span>
          <span class="opacity-60">{duration(playback.length())}</span>
        </div>
        <Button
          variant="secondary"
          label={playback.playing() ? "Pause" : "Play"}
          class="size-16! rounded-full [&_svg]:size-7!"
          onClick={playback.toggle}
        >
          <Icon of={playback.playing() ? Pause : Play} />
        </Button>
      </div>
    </div>
  );
}

const BAR = 3,
  GAP = 2;

/**
 * The clip's waveform as a slider: what has played solid, the rest faint, with a playhead. A drag or
 * tap seeks, as do the arrow keys while it has focus. It redraws each frame only while playing or
 * being dragged.
 */
function Waveform(props: {
  peaks?: number[];
  video?: HTMLVideoElement;
  playback: ReturnType<typeof usePlayback>;
}) {
  let canvas!: HTMLCanvasElement;
  let heights: number[] = [];
  // Kept from the effect below: reading the query in a resize callback throws while it is pending.
  let peaks: number[] = [];
  let colour = "";
  let dragging = false;
  let frame = 0;
  // Bar heights, as fractions, for the canvas's width: each the loudest of the peaks it covers.
  const measure = () => {
    const ratio = devicePixelRatio;
    const width = canvas.clientWidth;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(canvas.clientHeight * ratio);
    const n = Math.max(1, Math.floor((width + GAP) / (BAR + GAP)));
    heights = Array.from({ length: n }, (_, i) => {
      const from = Math.floor((i * peaks.length) / n);
      const slice = peaks.slice(from, Math.max(Math.floor(((i + 1) * peaks.length) / n), from + 1));
      return slice.length ? Math.max(...slice) / 100 : 0;
    });
  };
  const draw = () => {
    const c = canvas.getContext("2d");
    if (!c) return;
    colour ||= getComputedStyle(canvas).color;
    const ratio = devicePixelRatio;
    const { width, height } = canvas;
    const length = props.video?.duration || 0;
    const head = length ? ((props.video?.currentTime ?? 0) / length) * width : 0;
    c.clearRect(0, 0, width, height);
    c.fillStyle = colour;
    const played = new Path2D(),
      rest = new Path2D();
    heights.forEach((h, i) => {
      const x = i * (BAR + GAP) * ratio,
        bar = Math.max(h * height, BAR * ratio);
      (x + (BAR * ratio) / 2 < head ? played : rest).roundRect(
        x,
        (height - bar) / 2,
        BAR * ratio,
        bar,
        (BAR * ratio) / 2,
      );
    });
    c.globalAlpha = 1;
    c.fill(played);
    c.fillRect(Math.min(head, width - 2 * ratio), 0, 2 * ratio, height);
    c.globalAlpha = 0.3;
    c.fill(rest);
  };
  const render = () => {
    frame = 0;
    draw();
    if (props.playback.playing() || dragging) frame = requestAnimationFrame(render);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(render);
  };
  createEffect(
    () => [props.playback.playing(), props.playback.time(), props.playback.length()],
    schedule,
  );
  createEffect(
    () => props.peaks,
    (next) => {
      peaks = next ?? [];
      measure();
      schedule();
    },
  );
  const resize = new ResizeObserver(() => {
    measure();
    schedule();
  });
  onCleanup(() => {
    resize.disconnect();
    cancelAnimationFrame(frame);
  });
  const seekAt = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    props.playback.seek(
      (Math.min(Math.max(e.clientX - r.left, 0), r.width) / r.width) * props.playback.length(),
    );
  };
  return (
    <div
      role="slider"
      tabindex="0"
      aria-label="Position"
      aria-valuemin={0}
      aria-valuemax={Math.round(props.playback.length() * 100) / 100}
      aria-valuenow={Math.round(props.playback.time() * 100) / 100}
      aria-valuetext={`${duration(props.playback.time())} of ${duration(props.playback.length())}`}
      class="h-16 w-full cursor-pointer touch-none rounded-md text-on-media outline-none focus-visible:status-focused-field"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging = true;
        seekAt(e);
        schedule();
      }}
      onPointerMove={(e) => dragging && seekAt(e)}
      onPointerUp={() => (dragging = false)}
      onPointerCancel={() => (dragging = false)}
      onKeyDown={(e) => {
        const to = {
          ArrowLeft: props.playback.time() - 5,
          ArrowRight: props.playback.time() + 5,
          Home: 0,
          End: props.playback.length(),
        }[e.key];
        if (to === undefined || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
        // Handled here, so the viewer doesn't page as well.
        e.preventDefault();
        props.playback.seek(to);
      }}
    >
      <canvas
        ref={(c) => {
          canvas = c;
          resize.observe(c);
        }}
        class="size-full"
      />
    </div>
  );
}

const useWaveform = (id: () => number) => useQuery(() => queries.waveform(id()));
