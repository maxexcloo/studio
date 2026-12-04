// Pinch, pan and double-tap zoom. Input is read from passive touch events (which fire at the
// full 120 Hz on iOS) or pointer and wheel events, and forwarded to a worker that renders.
import { meter } from "./meter";
import { holdHighRefresh } from "./refresh";

/** Open already zoomed: scale around a point in view coordinates (CSS pixels). */
export type ZoomStart = { cx: number; cy: number; scale: number };

export type ZoomOptions = {
  /**
   * Where touch and wheel input are read: an ancestor that already holds a gesture, so a pinch
   * that began on something else (such as a Stage) carries straight on into the zoom.
   */
  input?: HTMLElement;
  /** Reports the scale each time the view settles; 1 means fitted. */
  onScale?: (scale: number) => void;
  start?: ZoomStart;
};

export type ZoomMessage =
  | { canvas: OffscreenCanvas; src: string; start?: ZoomStart; type: "init" }
  | { cx: number; cy: number; dx: number; dy: number; scale: number; type: "move" }
  | { cx: number; cy: number; type: "toggle" }
  | { dpr: number; height: number; type: "size"; width: number }
  | { type: "release" };

type Point = { x: number; y: number };

const DOUBLE_TAP_MS = 280;

/** Renders `src` into a new canvas inside `container`; returns the detach function. */
export function attachZoom(container: HTMLElement, src: string, options: ZoomOptions = {}) {
  const canvas = document.createElement("canvas");
  Object.assign(canvas.style, { blockSize: "100%", inlineSize: "100%", touchAction: "none" });
  container.append(canvas);
  const offscreen = canvas.transferControlToOffscreen();
  const worker = new Worker(new URL("./zoom.worker.ts", import.meta.url), { type: "module" });
  const post = (message: ZoomMessage, transfer: Transferable[] = []) =>
    worker.postMessage(message, transfer);
  const href = new URL(src, location.href).href;
  post({ canvas: offscreen, src: href, start: options.start, type: "init" }, [offscreen]);

  let animationRelease: (() => void) | undefined;
  let gestureRelease: (() => void) | undefined;
  type Report = { animating?: boolean; present?: number; scale?: number };
  worker.onmessage = (event: MessageEvent<Report>) => {
    if (event.data.present) meter.present += event.data.present;
    if (event.data.scale !== undefined) options.onScale?.(event.data.scale);
    if (event.data.animating === true) animationRelease ??= holdHighRefresh();
    if (event.data.animating === false) {
      animationRelease?.();
      animationRelease = undefined;
    }
  };

  const resize = new ResizeObserver(([entry]) => {
    if (!entry) return;
    const { height, width } = entry.contentRect;
    post({ dpr: window.devicePixelRatio || 1, height, type: "size", width });
  });
  resize.observe(canvas);

  const local = (x: number, y: number): Point => {
    const rect = canvas.getBoundingClientRect();
    return { x: x - rect.left, y: y - rect.top };
  };
  const centroid = (touches: TouchList) => {
    let x = 0;
    let y = 0;
    for (const touch of touches) {
      x += touch.clientX;
      y += touch.clientY;
    }
    return local(x / touches.length, y / touches.length);
  };
  const spread = (touches: TouchList) => {
    const [a, b] = [touches[0], touches[1]];
    return a && b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
  };

  let last: Point | undefined;
  let lastSpread = 0;
  let lastTap = 0;
  const begin = () => (gestureRelease ??= holdHighRefresh());
  const end = () => {
    gestureRelease?.();
    gestureRelease = undefined;
    post({ type: "release" });
  };

  const onTouchStart = (event: TouchEvent) => {
    begin();
    last = centroid(event.touches);
    lastSpread = spread(event.touches);
    if (event.touches.length === 1) {
      const now = performance.now();
      if (now - lastTap < DOUBLE_TAP_MS) post({ cx: last.x, cy: last.y, type: "toggle" });
      lastTap = now;
    }
  };
  const onTouchMove = (event: TouchEvent) => {
    // A gesture that began outside the canvas would otherwise keep scrolling what it began on.
    if (event.cancelable) event.preventDefault();
    const point = centroid(event.touches);
    const nextSpread = spread(event.touches);
    const scale = lastSpread && nextSpread ? nextSpread / lastSpread : 1;
    if (last)
      post({
        cx: point.x,
        cy: point.y,
        dx: point.x - last.x,
        dy: point.y - last.y,
        scale,
        type: "move",
      });
    meter.input += 1;
    last = point;
    lastSpread = nextSpread;
  };
  const onTouchEnd = (event: TouchEvent) => {
    if (event.touches.length > 0) {
      last = centroid(event.touches);
      lastSpread = spread(event.touches);
      return;
    }
    end();
  };

  let dragging = false;
  let previous: Point = { x: 0, y: 0 };
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "touch" || event.button !== 0) return;
    dragging = true;
    previous = local(event.clientX, event.clientY);
    canvas.setPointerCapture(event.pointerId);
    begin();
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!dragging) return;
    const point = local(event.clientX, event.clientY);
    post({
      cx: point.x,
      cy: point.y,
      dx: point.x - previous.x,
      dy: point.y - previous.y,
      scale: 1,
      type: "move",
    });
    previous = point;
    meter.input += 1;
  };
  const onPointerUp = () => {
    if (!dragging) return;
    dragging = false;
    end();
  };
  const onDoubleClick = (event: MouseEvent) => {
    const point = local(event.clientX, event.clientY);
    post({ cx: point.x, cy: point.y, type: "toggle" });
  };
  let wheelTimer = 0;
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    begin();
    const point = local(event.clientX, event.clientY);
    // Trackpad pinches arrive as ctrl+wheel; plain wheel pans.
    const scale = event.ctrlKey ? Math.exp(-event.deltaY / 100) : 1;
    const dx = event.ctrlKey ? 0 : -event.deltaX;
    const dy = event.ctrlKey ? 0 : -event.deltaY;
    post({ cx: point.x, cy: point.y, dx, dy, scale, type: "move" });
    clearTimeout(wheelTimer);
    wheelTimer = window.setTimeout(end, 150);
  };

  const input = options.input ?? canvas;
  const touch: [string, EventListener, AddEventListenerOptions][] = [
    ["touchstart", onTouchStart as EventListener, { passive: true }],
    ["touchmove", onTouchMove as EventListener, { passive: false }],
    ["touchend", onTouchEnd as EventListener, { passive: true }],
    ["touchcancel", onTouchEnd as EventListener, { passive: true }],
    ["wheel", onWheel as EventListener, { passive: false }],
  ];
  const pointer: [string, EventListener][] = [
    ["pointerdown", onPointerDown as EventListener],
    ["pointermove", onPointerMove as EventListener],
    ["pointerup", onPointerUp],
    ["pointercancel", onPointerUp],
    ["dblclick", onDoubleClick as EventListener],
  ];
  for (const [type, listener, listenerOptions] of touch) {
    input.addEventListener(type, listener, listenerOptions);
  }
  for (const [type, listener] of pointer) canvas.addEventListener(type, listener);

  return () => {
    clearTimeout(wheelTimer);
    resize.disconnect();
    worker.terminate();
    gestureRelease?.();
    animationRelease?.();
    for (const [type, listener] of touch) input.removeEventListener(type, listener);
    canvas.remove();
  };
}
