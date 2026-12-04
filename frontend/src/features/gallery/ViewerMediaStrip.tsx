import {
  type ImgHTMLAttributes,
  type PointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";

import type { MediaItem } from "../../../../shared/media";
import { easing } from "../../theme";
import { useMotionDuration } from "../../ui/Appearance";
import { videoDuration } from "./mediaLabels";
import { mediaSource } from "./mediaSource";
import { type SwipeDirection, type SwipeGesture, dragAxis, swipeDirection } from "./swipe";
import { VideoDurationBadge } from "./VideoDurationBadge";

import classes from "./MediaViewer.module.css";

/** Carries the media from its previous centre when the chrome changes its fitted area. */
export function useStageRecenter(
  stage: HTMLElement | null,
  strip: RefObject<HTMLDivElement | null>,
  fittedArea?: HTMLElement | null,
) {
  const duration = useMotionDuration();
  useLayoutEffect(() => {
    if (!stage || !duration) return;
    const centre = () => {
      const inset = fittedArea ? parseFloat(getComputedStyle(fittedArea).paddingBottom) : 0;
      return [
        stage.offsetLeft + stage.offsetWidth / 2,
        stage.offsetTop + (stage.offsetHeight - inset) / 2,
      ];
    };
    let [x, y] = centre();
    const observer = new ResizeObserver(() => {
      const [nextX, nextY] = centre();
      if (nextX !== x || nextY !== y)
        strip.current?.animate(
          [{ transform: `translate(${x - nextX}px, ${y - nextY}px)` }, { transform: "none" }],
          { duration, easing: easing.enter, composite: "add" },
        );
      [x, y] = [nextX, nextY];
    });
    observer.observe(stage);
    if (fittedArea) observer.observe(fittedArea);
    return () => observer.disconnect();
  }, [stage, strip, fittedArea, duration]);
}

/**
 * Touch swipes over media that has no zoom of its own: running work and videos. Lifting reports
 * whether the touch was a tap: short, and barely moving.
 */
export function useTouchSwipe(swipe: SwipeGesture) {
  const start = useRef<{
    id: number;
    at: number;
    x: number;
    y: number;
    drag?: "x" | "y";
  } | null>(null);
  return {
    onPointerDown(event: PointerEvent) {
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      swipe.start?.();
      start.current = {
        id: event.pointerId,
        at: event.timeStamp,
        x: event.clientX,
        y: event.clientY,
      };
    },
    onPointerMove(event: PointerEvent) {
      const from = start.current;
      if (from?.id !== event.pointerId) return;
      const dx = event.clientX - from.x;
      const dy = event.clientY - from.y;
      from.drag ??= dragAxis(dx, dy);
      if (from.drag) swipe.move(from.drag === "x" ? dx : 0, from.drag === "y" ? dy : 0);
    },
    onPointerUp(event: PointerEvent) {
      const from = start.current;
      if (from?.id !== event.pointerId) return false;
      start.current = null;
      const dx = event.clientX - from.x;
      const dy = event.clientY - from.y;
      const direction = swipeDirection(dx, dy, from.drag, event.timeStamp - from.at);
      if (direction || from.drag) swipe.release(direction);
      return !direction && !from.drag && Math.hypot(dx, dy) < 10 && event.timeStamp - from.at < 500;
    },
    onPointerCancel(event: PointerEvent) {
      if (start.current?.id !== event.pointerId) return;
      if (start.current.drag) swipe.release();
      start.current = null;
    },
  };
}

/** A trackpad burst shares one axis and can step once, including through its momentum. */
export function useViewerWheel(
  stage: HTMLElement | null,
  enabled: boolean,
  step: (direction: -1 | 1) => void,
) {
  const latest = useRef({ enabled, step });
  latest.current = { enabled, step };
  useEffect(() => {
    if (!stage) return;
    let burst: { at: number; horizontal: boolean; delta: number; stepped: boolean } | undefined;
    const wheel = (event: WheelEvent) => {
      if (
        !latest.current.enabled ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      ) {
        burst = undefined;
        return;
      }
      const target = event.target as Element;
      const zoom = target.closest<HTMLElement>("[data-zoom-mode]");
      if (
        (zoom && zoom.dataset.zoomMode !== "Fit") ||
        target.closest('[data-zoom-controls], input, textarea, select, [role="slider"]')
      ) {
        burst = undefined;
        return;
      }
      const mode = event.deltaMode;
      const { deltaX, deltaY, timeStamp } = event;
      if (!deltaX && !deltaY) return;
      if (!burst || timeStamp - burst.at > 160)
        burst = {
          at: timeStamp,
          horizontal: Math.abs(deltaX) > Math.abs(deltaY),
          delta: 0,
          stepped: false,
        };
      burst.at = timeStamp;
      if (!burst.horizontal) return;
      // Capture before the zoom library interprets the diagonal part of a horizontal swipe.
      event.preventDefault();
      event.stopPropagation();
      if (burst.stepped) return;
      burst.delta += deltaX * (mode === 1 ? 16 : mode === 2 ? stage.clientWidth : 1);
      if (Math.abs(burst.delta) < 48) return;
      burst.stepped = true;
      latest.current.step(burst.delta < 0 ? -1 : 1);
    };
    stage.addEventListener("wheel", wheel, { capture: true, passive: false });
    return () => stage.removeEventListener("wheel", wheel, true);
  }, [stage]);
}

/**
 * The strip the current media sits in between its neighbours, which follows a dragging finger a
 * frame at a time without rendering. Lifting settles it onto the neighbour it was pulled towards,
 * then `swipe` moves there (true when it did); past the first or last item it resists and slides
 * back. A drag down shrinks the media towards closing, and stays as the viewer closes.
 */
export function useStrip(
  ends: { previous: boolean; next: boolean },
  swipe: (direction: SwipeDirection) => boolean,
  onRelease?: () => void,
) {
  const ref = useRef<HTMLDivElement>(null);
  const motion = useMotionDuration();
  const latest = useRef({ ends, swipe, motion, onRelease });
  latest.current = { ends, swipe, motion, onRelease };
  const frame = useRef(0);
  const settling = useRef(false);
  const finish = useRef<(advance: boolean) => void>(undefined);
  const place = (transform: string, animate: boolean) => {
    const node = ref.current;
    if (!node) return;
    node.style.transition = animate ? "" : "none";
    node.style.transform = transform;
  };
  const gesture = useMemo<SwipeGesture>(
    () => ({
      start() {
        finish.current?.(true);
      },
      move(dx, dy) {
        if (settling.current) return;
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => {
          const { ends } = latest.current;
          const x = (dx < 0 ? ends.next : ends.previous) ? dx : dx / 3;
          place(
            dy > 0
              ? `translateY(${dy}px) scale(${1 - Math.min(dy, 400) / 2000})`
              : dy < 0
                ? ""
                : `translateX(${x}px)`,
            false,
          );
        });
      },
      release(direction) {
        latest.current.onRelease?.();
        cancelAnimationFrame(frame.current);
        if (settling.current) return;
        const { ends, swipe, motion } = latest.current;
        const side =
          (direction === "left" && ends.next && "next") ||
          (direction === "right" && ends.previous && "previous");
        const node = ref.current;
        if (side && node) {
          const image = node.querySelector<HTMLImageElement>(`[data-side="${side}"] > img`);
          if (!motion || !image?.complete || image.dataset.decoded !== image.currentSrc) {
            // An unloaded neighbour has nothing to settle on. Keep the current picture centred
            // while the viewer loads the replacement.
            place("", false);
            swipe(direction!);
            return;
          }
          settling.current = true;
          let timer = 0;
          const complete = (advance: boolean) => {
            node.removeEventListener("transitionend", settled);
            clearTimeout(timer);
            finish.current = undefined;
            settling.current = false;
            if (!node.isConnected) return;
            if (!advance || !latest.current.swipe(direction!)) place("", false);
          };
          const settled = (event: TransitionEvent) => {
            if (event.target === node && event.propertyName === "transform") complete(true);
          };
          finish.current = complete;
          node.addEventListener("transitionend", settled);
          // A transform that hardly moves may end without the event.
          timer = window.setTimeout(() => complete(true), motion + 100);
          place(
            `translateX(calc(${side === "next" ? "-100% - " : "100% + "}var(--mantine-spacing-md)))`,
            true,
          );
          return;
        }
        if (direction === "down") swipe(direction);
        else {
          place("", true);
          if (direction === "up") swipe(direction);
        }
      },
    }),
    [],
  );
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      finish.current?.(false);
    },
    [],
  );
  /** Navigation also cancels a pending swipe when a key or thumbnail already changed the item. */
  const arrived = () => {
    cancelAnimationFrame(frame.current);
    finish.current?.(false);
    place("", false);
  };
  return { ref, gesture, arrived, settling };
}

/** A neighbour waiting beside the current media: its display copy, or a video's still. */
export function Neighbour({ item, side }: { item?: MediaItem; side: "previous" | "next" }) {
  if (!item?.url) return null;
  const source = mediaSource(item);
  return (
    <NeighbourFrame
      src={item.type === "video" ? source.thumbnailUrl : source.displayUrl}
      width={source.width}
      height={source.height}
      duration={videoDuration(item)}
      side={side}
    />
  );
}

export function NeighbourFrame({
  src,
  width,
  height,
  duration = "",
  side,
  referrerPolicy,
}: Pick<ImgHTMLAttributes<HTMLImageElement>, "src" | "width" | "height" | "referrerPolicy"> & {
  duration?: string;
  side: "previous" | "next";
}) {
  return (
    <div className={classes.neighbour} data-side={side} aria-hidden>
      <img
        src={src}
        alt=""
        decoding="async"
        onLoad={(event) => {
          const image = event.currentTarget;
          const src = image.currentSrc;
          void image.decode().then(
            () => {
              if (image.currentSrc === src) image.dataset.decoded = src;
            },
            () => {},
          );
        }}
        fetchPriority="low"
        draggable={false}
        width={width}
        height={height}
        referrerPolicy={referrerPolicy}
      />
      <VideoDurationBadge duration={duration} />
    </div>
  );
}
