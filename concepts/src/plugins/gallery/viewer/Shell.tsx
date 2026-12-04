import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";

import type { MediaItem } from "@/media/catalogue";

import styles from "./Shell.module.css";

type Pose = { s: number; x: number; y: number };
const REST: Pose = { s: 1, x: 0, y: 0 };
const pose = ({ s, x, y }: Pose) => `translate(${x}px, ${y}px) scale(${s})`;

/** Duration tokens, so reduced motion (which zeroes them) applies here too. */
function duration(element: Element, token: "base" | "fast") {
  return Number.parseFloat(getComputedStyle(element).getPropertyValue(`--duration-${token}`)) || 0;
}

/** The pose that lays the contained media exactly over the tile, scaling about the area's corner. */
function originPose(area: DOMRect, item: MediaItem, tile: DOMRect): Pose {
  const ratio = item.width / item.height;
  const w = Math.min(area.width, area.height * ratio);
  const left = (area.width - w) / 2;
  const top = (area.height - w / ratio) / 2;
  const s = tile.width / w;
  return { s, x: tile.left - area.left - s * left, y: tile.top - area.top - s * top };
}

export type ShellGestures = {
  onDoubleTap?: () => void;
  onLongPress?: (x: number, y: number) => void;
  onPinch?: () => void;
  /** Only when not dismissible: a downward swipe that does not dismiss. */
  onSwipeDown?: () => void;
  onSwipeUp?: () => void;
  onTap?: () => void;
};

type ShellProps = ShellGestures & {
  aside?: ReactNode;
  chrome: ReactNode;
  chromeHidden: boolean;
  /** Set by the owner to fly back to the tile; onClosed follows the animation. */
  closing: boolean;
  /** A downward drag dismisses (default) or reports onSwipeDown. */
  dismissible?: boolean;
  item: MediaItem;
  /** Gestures pause while another mode (zoom, compare) owns the media. */
  locked?: boolean;
  media: ReactNode;
  onClosed: () => void;
  onRequestClose: () => void;
  /** The gallery tile the item opened from, if it is on screen. */
  origin: (item: MediaItem) => HTMLElement | null;
};

type Track = {
  moved: boolean;
  mode: "down" | "drag" | "idle" | "up";
  t: number;
  x: number;
  y: number;
};

/**
 * A full-screen viewer frame: flies the media in from its gallery tile, follows a downward drag
 * and flies back to the tile on release, and reads taps, double taps, long presses and pinches.
 */
export function Shell(props: ShellProps) {
  const { aside, chrome, chromeHidden, closing, item, locked, media, onClosed, origin } = props;
  const root = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const current = useRef<Pose>(REST);
  const track = useRef<Track | null>(null);
  const pointers = useRef(0);
  const timers = useRef({ press: 0, tap: 0, last: 0 });

  const fly = (from: Pose, to: Pose | null, done?: () => void) => {
    const element = layer.current;
    const shade = backdrop.current;
    if (!element || !shade || !area.current) return;
    const ms = duration(element, "base");
    const easing = "cubic-bezier(0.2, 0, 0, 1)";
    element.dataset.animating = "";
    const end = to ?? { ...from, s: from.s * 0.9 };
    const motion = element.animate(
      [
        { opacity: 1, transform: pose(from) },
        { opacity: to ? 1 : 0, transform: pose(end) },
      ],
      { duration: ms, easing, fill: "forwards" },
    );
    const closingNow = to !== REST;
    shade.animate(
      [{ opacity: shade.style.opacity || (closingNow ? 1 : 0) }, { opacity: closingNow ? 0 : 1 }],
      {
        duration: ms,
        easing,
        fill: "forwards",
      },
    );
    current.current = end;
    void motion.finished.then(() => {
      delete element.dataset.animating;
      element.style.transform = pose(end);
      shade.style.opacity = closingNow ? "0" : "1";
      motion.cancel();
      done?.();
    });
  };

  const toTile = () => {
    const tile = origin(item)?.getBoundingClientRect();
    const box = area.current?.getBoundingClientRect();
    return tile && box && tile.width > 0 ? originPose(box, item, tile) : null;
  };

  const enter = useEffectEvent(() => {
    root.current?.focus({ preventScroll: true });
    const from = toTile();
    if (from) fly(from, REST);
    else backdrop.current?.style.setProperty("opacity", "1");
  });
  useLayoutEffect(() => enter(), []);

  const finish = useEffectEvent(() => fly(current.current, toTile(), onClosed));
  useEffect(() => {
    if (closing) finish();
  }, [closing]);

  const apply = (next: Pose, shade: number) => {
    current.current = next;
    if (layer.current) layer.current.style.transform = pose(next);
    if (backdrop.current) backdrop.current.style.opacity = String(shade);
  };

  const onPointerDown = (event: PointerEvent) => {
    // Touches are implicitly captured, so their ups always arrive here; a mouse has one pointer.
    if (event.pointerType === "touch") pointers.current += 1;
    if (locked || closing) return;
    if (pointers.current === 2) {
      track.current = null;
      clearTimeout(timers.current.press);
      props.onPinch?.();
      return;
    }
    const { clientX: x, clientY: y } = event;
    track.current = { moved: false, mode: "idle", t: event.timeStamp, x, y };
    timers.current.press = window.setTimeout(() => {
      track.current = null;
      props.onLongPress?.(x, y);
    }, 450);
  };

  const onPointerMove = (event: PointerEvent) => {
    const state = track.current;
    if (!state) return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    if (!state.moved && Math.hypot(dx, dy) > 8) {
      state.moved = true;
      clearTimeout(timers.current.press);
      if (Math.abs(dy) > Math.abs(dx)) {
        state.mode = dy < 0 ? "up" : props.dismissible === false ? "down" : "drag";
        if (state.mode === "drag") {
          event.currentTarget.setPointerCapture(event.pointerId);
          root.current?.setAttribute("data-dragging", "");
        }
      }
    }
    if (state.mode !== "drag" || !area.current) return;
    const height = area.current.clientHeight;
    const progress = Math.min(1, Math.max(0, dy) / height);
    const s = 1 - progress * 0.35;
    const cx = area.current.clientWidth / 2;
    const cy = height / 2;
    apply({ s, x: cx - s * cx + dx, y: cy - s * cy + dy }, 1 - progress * 1.6);
  };

  const onPointerUp = (event: PointerEvent) => {
    pointers.current = Math.max(0, pointers.current - 1);
    clearTimeout(timers.current.press);
    const state = track.current;
    track.current = null;
    if (!state) return;
    const dy = event.clientY - state.y;
    if (state.mode === "drag") {
      root.current?.removeAttribute("data-dragging");
      const velocity = dy / Math.max(1, event.timeStamp - state.t);
      if (dy > 90 || velocity > 0.6) props.onRequestClose();
      else fly(current.current, REST);
    } else if (state.mode === "up" && dy < -50) props.onSwipeUp?.();
    else if (state.mode === "down" && dy > 50) props.onSwipeDown?.();
    else if (!state.moved) {
      const now = event.timeStamp;
      clearTimeout(timers.current.tap);
      if (now - timers.current.last < 280) {
        timers.current.last = 0;
        props.onDoubleTap?.();
      } else {
        timers.current.last = now;
        timers.current.tap = window.setTimeout(() => props.onTap?.(), 260);
      }
    }
  };

  const onPointerCancel = () => {
    pointers.current = Math.max(0, pointers.current - 1);
    clearTimeout(timers.current.press);
    if (track.current?.mode === "drag") fly(current.current, REST);
    root.current?.removeAttribute("data-dragging");
    track.current = null;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented) props.onRequestClose();
  };

  return createPortal(
    <div
      aria-label={item.title}
      aria-modal="true"
      className={styles.root}
      data-chrome={chromeHidden ? "hidden" : undefined}
      data-closing={closing || undefined}
      data-scheme="dark"
      onKeyDown={onKeyDown}
      ref={root}
      role="dialog"
      tabIndex={-1}
    >
      <div aria-hidden="true" className={styles.backdrop} ref={backdrop} />
      <div className={styles.main}>
        <div
          className={styles.area}
          onPointerCancel={onPointerCancel}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          ref={area}
        >
          <div className={styles.layer} ref={layer}>
            {media}
          </div>
        </div>
        <div className={styles.chrome}>{chrome}</div>
      </div>
      {aside && <aside className={styles.aside}>{aside}</aside>}
    </div>,
    document.body,
  );
}
