import { createSignal, Show } from "solid-js";

import { fileUrl, placeholderOf, posterUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { sound } from "../../lib/sound";

/** A side's name, in a row above its media. */
export const LABEL = "flex h-8 shrink-0 items-center gap-2 text-xs font-medium";

/** Media fitted inside its box, on its ThumbHash until it loads. */
export function Fitted(props: {
  item: StoreMedia;
  class?: string;
  play?: boolean;
  sound?: boolean;
}) {
  return (
    <Show
      when={props.item.kind === "video"}
      fallback={
        <img
          src={fileUrl(props.item)}
          alt={props.item.title}
          style={{ background: placeholderOf(props.item) }}
          onLoad={(e) => (e.currentTarget.style.background = "none")}
          draggable="false"
          class={["size-full object-contain select-none", props.class]}
        />
      }
    >
      <video
        src={fileUrl(props.item)}
        poster={posterUrl(props.item)}
        muted={!props.sound}
        loop
        playsinline
        autoplay={props.play}
        class={["size-full object-contain", props.class]}
      />
    </Show>
  );
}

/**
 * Two items over each other with a draggable divider. The left side is a clipped window moved by
 * transforms (outer one way, inner the other), so dragging never lays out or repaints.
 */
export function Split(props: {
  left: StoreMedia;
  right: StoreMedia;
  leftLabel: string;
  rightLabel: string;
}) {
  const [at, setAt] = createSignal(0.5);
  let box!: HTMLDivElement, r!: DOMRect;
  // Measured once per press: a read per move would restyle after each move's write.
  const move = (e: PointerEvent) => setAt(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
  const keys = (e: KeyboardEvent) => {
    const step = e.key === "ArrowLeft" ? -0.05 : e.key === "ArrowRight" ? 0.05 : 0;
    if (step) {
      e.preventDefault();
      setAt((a) => Math.min(1, Math.max(0, a + step)));
    }
  };
  return (
    <div class="flex size-full flex-col">
      <div class={[LABEL, "justify-between px-2"]}>
        <span class="truncate">{props.leftLabel}</span>
        <span class="truncate">{props.rightLabel}</span>
      </div>
      <div
        ref={box}
        class="relative min-h-0 flex-1 touch-none overflow-hidden bg-shade select-none"
        onPointerDown={(e) => {
          box.setPointerCapture(e.pointerId);
          r = box.getBoundingClientRect();
          move(e);
        }}
        onPointerMove={(e) => {
          if (box.hasPointerCapture(e.pointerId)) move(e);
        }}
      >
        <Fitted item={props.right} play />
        <div
          class="absolute inset-0 overflow-hidden"
          style={{ transform: `translateX(${(at() - 1) * 100}%)` }}
        >
          <div class="size-full" style={{ transform: `translateX(${(1 - at()) * 100}%)` }}>
            <Fitted item={props.left} play sound={!sound.muted} />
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
          class="pointer-events-none absolute inset-0 outline-none focus-visible:[&>span]:ring-2 focus-visible:[&>span]:ring-focus"
          style={{ transform: `translateX(${(at() - 0.5) * 100}%)` }}
        >
          <span class="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-on-media shadow-[0_0_8px_var(--color-scrim)]" />
        </div>
      </div>
    </div>
  );
}
