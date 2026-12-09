import { createSignal, Show } from "solid-js";

import { fileUrl, placeholder, posterUrl, type Media } from "../../api/media";

/** Media fitted inside its box, on its ThumbHash until it loads. */
export function Fitted(props: { item: Media; class?: string; play?: boolean; sound?: boolean }) {
  return (
    <Show
      when={props.item.kind === "video"}
      fallback={
        <img
          src={fileUrl(props.item)}
          alt={props.item.title}
          draggable={false}
          class={["size-full object-contain select-none", props.class]}
          style={{
            "background-image": `url(${placeholder(props.item)})`,
            "background-size": "contain",
            "background-repeat": "no-repeat",
            "background-position": "center",
          }}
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
export function Split(props: { left: Media; right: Media; leftLabel: string; rightLabel: string }) {
  const [at, setAt] = createSignal(0.5);
  let box!: HTMLDivElement;
  const move = (e: PointerEvent) => {
    const r = box.getBoundingClientRect();
    setAt(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
  };
  const keys = (e: KeyboardEvent) => {
    const step = e.key === "ArrowLeft" ? -0.05 : e.key === "ArrowRight" ? 0.05 : 0;
    if (step) {
      e.preventDefault();
      setAt((a) => Math.min(1, Math.max(0, a + step)));
    }
  };
  const label =
    "pointer-events-none absolute top-3 rounded-full bg-black/60 px-2.5 py-1 text-xs font-medium text-white";
  return (
    <div
      ref={box}
      class="relative size-full touch-none overflow-hidden select-none"
      onPointerDown={(e) => {
        box.setPointerCapture(e.pointerId);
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
          <Fitted item={props.left} play />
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
        class="pointer-events-none absolute inset-0 outline-none focus-visible:[&>span]:ring-2"
        style={{ transform: `translateX(${(at() - 0.5) * 100}%)` }}
      >
        <span class="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_8px_rgb(0_0_0/0.6)]" />
        <span class="absolute top-1/2 left-1/2 size-9 -translate-1/2 rounded-full border-2 border-white bg-black/40" />
      </div>
      <span class={[label, "left-3"]}>{props.leftLabel}</span>
      <span class={[label, "right-3"]}>{props.rightLabel}</span>
    </div>
  );
}
