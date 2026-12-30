import { Minus, Plus, Timer } from "lucide";
import { createSignal, onCleanup, Show } from "solid-js";

import { displayUrl, fileUrl, placeholderOf, posterUrl } from "../../../api/media";
import type { StoreMedia } from "../../../api/types.gen";
import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { playWhileSeen, releaseVideo } from "../../../lib/playback/play";
import { sound } from "../../../lib/playback/sound";
import { attached } from "../../../lib/screen/ref";
import { desktop } from "../../../lib/screen/viewport";
import { elapsed } from "../../../lib/values/format";
import { Button } from "../../../ui/buttons/button";
import { type Choice, Select } from "../../../ui/fields/select";
import { Icon } from "../../../ui/marks/icon";
import { LoadingSign, useLoading } from "../../../ui/marks/loading-sign";
import type { Side } from "./compare-sides";

/** A side's name, wrapping up to two lines above its media so strengths and details stay legible. */
export const LABEL =
  "flex min-h-8 shrink-0 items-start gap-2 py-1 text-xs leading-snug font-medium";

/** A side's differences from the others and how long its result took. */
export function SideFacts(props: { side: Side; class: string; timeOnly?: boolean }) {
  const time = () => props.side.media?.runTime;
  const facts = () => (props.timeOnly ? undefined : props.side.facts);
  return (
    <Show when={facts() || time()}>
      <span
        class={["flex min-w-0 items-center gap-1 [&_svg]:size-3.5 [&_svg]:shrink-0", props.class]}
      >
        <Show when={facts()}>{(text) => <span class="truncate">{text()}</span>}</Show>
        <Show when={time()}>
          {(t) => (
            <span class="flex shrink-0 items-center gap-1 tabular-nums" title="Generation Time">
              <Icon of={Timer} />
              {elapsed(t())}
            </span>
          )}
        </Show>
      </span>
    </Show>
  );
}

/**
 * Media fitted inside its box, on its ThumbHash until it loads, saying so quietly in the corner of
 * its nearest positioned box while it loads or a clip stalls.
 */
export function Fitted(props: {
  item: StoreMedia;
  class?: string;
  play?: boolean;
  sound?: boolean;
}) {
  const load = useLoading();
  return (
    <>
      <Show
        when={props.item.kind === "video"}
        fallback={
          <img
            src={fileUrl(props.item)}
            alt={props.item.title}
            style={{ background: placeholderOf(props.item) }}
            onLoad={(e) => {
              load.image.onLoad();
              e.currentTarget.style.background = "none";
            }}
            onError={load.image.onError}
            draggable="false"
            class={["size-full object-contain select-none", props.class]}
          />
        }
      >
        <video
          ref={attached((v: HTMLVideoElement) => {
            load.video(v);
            const stop = playWhileSeen(v);
            return () => {
              stop();
              releaseVideo(v);
            };
          })}
          src={displayUrl(props.item)}
          poster={posterUrl(props.item)}
          muted={!props.sound}
          loop
          playsinline
          autoplay={props.play}
          class={["size-full object-contain", props.class]}
        />
      </Show>
      <Show when={load.loading()}>
        <LoadingSign class="top-3 right-3" />
      </Show>
    </>
  );
}

type View = { z: number; x: number; y: number };
/** The view kept inside its box: both sides fill it at 1, and zoomed in they never leave an edge bare. */
const within = (r: DOMRect, v: View): View => ({
  z: v.z,
  x: Math.min(0, Math.max(r.width * (1 - v.z), v.x)),
  y: Math.min(0, Math.max(r.height * (1 - v.z), v.y)),
});

let zoomShown: ((by: number) => void) | undefined;
/** Zooms the split on screen about its centre by a factor; 0 fits it again. */
const zoomSplit = (by: number) => zoomShown?.(by);
export const zoomIn = () => zoomSplit(1.5),
  zoomOut = () => zoomSplit(1 / 1.5),
  zoomFit = () => zoomSplit(0);

/** A side's label: its name, or with more than two sides a dropdown of those the other side isn't showing. */
function SidePicker(props: {
  label: string;
  sides: Choice[];
  value: string;
  other: string;
  onChange: (v: string) => void;
}) {
  return (
    <Show
      when={props.sides.length > 2}
      fallback={
        <span class="truncate">{props.sides.find((s) => s.value === props.value)?.label}</span>
      }
    >
      <Select
        hideLabel
        label={props.label}
        class="max-w-full"
        value={props.value}
        onChange={props.onChange}
        options={props.sides.filter((s) => s.value !== props.other)}
      />
    </Show>
  );
}

/**
 * Two items over each other with a draggable divider, zoomed and panned as one, under a row that
 * names each side, picks it from `sides` and zooms. The left side is a clipped window moved by
 * transforms (outer one way, inner the other), so dragging never lays out or repaints.
 */
export function Split(props: {
  /** Every side either half can show. */
  sides: Choice[];
  left: string;
  right: string;
  onLeft: (v: string) => void;
  onRight: (v: string) => void;
  leftItem: StoreMedia;
  rightItem: StoreMedia;
}) {
  const [at, setAt] = createSignal(0.5);
  const [view, setView] = createSignal<View>({ z: 1, x: 0, y: 0 });
  let box!: HTMLDivElement, r!: DOMRect;
  // Measured once per press: a read per move would restyle after each move's write.
  const move = (e: PointerEvent) => setAt(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
  const keys = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const to = {
      ArrowLeft: at() - step,
      ArrowRight: at() + step,
      PageUp: at() - 0.25,
      PageDown: at() + 0.25,
      Home: 0,
      End: 1,
    }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      setAt(Math.min(1, Math.max(0, to)));
    }
  };
  /** Zooms to `z` about a point of the box, which stays under the pointer or fingers. */
  const zoomAt = (x: number, y: number, z: number) =>
    setView((v) => {
      const to = Math.min(16, Math.max(1, z));
      return within(r, { z: to, x: x - ((x - v.x) * to) / v.z, y: y - ((y - v.y) * to) / v.z });
    });
  // oxlint-disable-next-line solid/reactivity -- a key calls it, as a handler would
  const zoom: (by: number) => void = (by) => {
    r = box.getBoundingClientRect();
    zoomAt(r.width / 2, r.height / 2, view().z * by);
  };
  zoomShown = zoom;
  onCleanup(() => {
    if (zoomShown === zoom) zoomShown = undefined;
  });
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    r = box.getBoundingClientRect();
    const turn = e.deltaY * (e.deltaMode ? 16 : 1) * (e.ctrlKey ? 0.01 : 0.002);
    zoomAt(e.clientX - r.left, e.clientY - r.top, view().z * Math.exp(-turn));
  };
  // Fitted, a drag anywhere moves the divider; zoomed in, only a drag from the divider does and any
  // other pans. Two fingers pinch, putting back a divider the first finger moved.
  const fingers = new Map<number, { x: number; y: number }>();
  let dividing = false,
    before = 0.5;
  const drag = (e: PointerEvent) => {
    const from = fingers.get(e.pointerId);
    if (!from) return;
    const to = { x: e.clientX, y: e.clientY };
    fingers.set(e.pointerId, to);
    if (dividing) return move(e);
    const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
    if (!other)
      return setView((v) => within(r, { z: v.z, x: v.x + to.x - from.x, y: v.y + to.y - from.y }));
    const span = (p: { x: number; y: number }) => Math.hypot(p.x - other.x, p.y - other.y);
    zoomAt(
      (to.x + other.x) / 2 - r.left,
      (to.y + other.y) / 2 - r.top,
      (view().z * span(to)) / Math.max(1, span(from)),
    );
  };
  const zoomed = () => `translate(${view().x}px, ${view().y}px) scale(${view().z})`;
  return (
    <div class="flex size-full flex-col">
      <div class={[LABEL, "h-auto min-h-8 px-2 pb-1"]}>
        <div class="flex min-w-0 flex-1">
          <SidePicker
            label="Left Side"
            sides={props.sides}
            value={props.left}
            other={props.right}
            onChange={props.onLeft}
          />
        </div>
        {/* Phones pinch. */}
        <Show when={desktop()}>
          <div class="flex shrink-0 items-center">
            <Button
              variant="ghost"
              size="sm"
              label="Zoom Out"
              keys={SHORTCUTS.Compare.zoomOut.keys}
              disabled={view().z === 1}
              tone="current"
              onClick={zoomOut}
            >
              <Icon of={Minus} />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              label="Fit"
              keys={SHORTCUTS.Compare.fit.keys}
              class="w-14 tabular-nums"
              tone="current"
              onClick={zoomFit}
            >
              {Math.round(view().z * 100)}%
            </Button>
            <Button
              variant="ghost"
              size="sm"
              label="Zoom In"
              keys={SHORTCUTS.Compare.zoomIn.keys}
              disabled={view().z === 16}
              tone="current"
              onClick={zoomIn}
            >
              <Icon of={Plus} />
            </Button>
          </div>
        </Show>
        <div class="flex min-w-0 flex-1 justify-end">
          <SidePicker
            label="Right Side"
            sides={props.sides}
            value={props.right}
            other={props.left}
            onChange={props.onRight}
          />
        </div>
      </div>
      <div
        ref={box}
        onWheel={wheel}
        class="relative min-h-0 flex-1 touch-none overflow-hidden bg-shade select-none"
        onPointerDown={(e) => {
          box.setPointerCapture(e.pointerId);
          r = box.getBoundingClientRect();
          fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (fingers.size > 1) {
            if (dividing) setAt(before);
            dividing = false;
            return;
          }
          dividing = view().z === 1 || Math.abs(e.clientX - r.left - at() * r.width) < 24;
          before = at();
          if (dividing) move(e);
        }}
        onPointerMove={drag}
        onDblClick={() => setAt(0.5)}
        onLostPointerCapture={(e) => fingers.delete(e.pointerId)}
      >
        <div class="size-full origin-top-left" style={{ transform: zoomed() }}>
          <Fitted item={props.rightItem} play />
        </div>
        <div
          class="absolute inset-0 overflow-hidden"
          style={{ transform: `translateX(${(at() - 1) * 100}%)` }}
        >
          <div class="size-full" style={{ transform: `translateX(${(1 - at()) * 100}%)` }}>
            <div class="size-full origin-top-left" style={{ transform: zoomed() }}>
              <Fitted item={props.leftItem} play sound={!sound.muted} />
            </div>
          </div>
        </div>
        <div
          role="slider"
          tabindex="0"
          aria-label="Divider"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(at() * 100)}
          onKeyDown={keys}
          class="pointer-events-none absolute inset-0 outline-none focus-visible:[&>span]:status-focused-field"
          style={{ transform: `translateX(${(at() - 0.5) * 100}%)` }}
        >
          <span class="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-on-media shadow-[0_0_8px_var(--color-scrim)]" />
        </div>
      </div>
    </div>
  );
}
