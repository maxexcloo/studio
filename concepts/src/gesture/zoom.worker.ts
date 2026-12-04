// Renders a zoomable image on an OffscreenCanvas. Frames pushed from a worker canvas do not
// wait for the main thread's rendering pass, so pinch and pan can present above 60 Hz.
/// <reference lib="webworker" />
import type { ZoomMessage, ZoomStart } from "./zoom";

type Transform = { s: number; x: number; y: number };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const MAX_SCALE = 8;
const TOGGLE_SCALE = 2.5;
let start: ZoomStart | undefined;
let context: OffscreenCanvasRenderingContext2D | null = null;
let bitmap: ImageBitmap | undefined;
let width = 1;
let height = 1;
let dpr = 1;
let current: Transform = { s: 1, x: 0, y: 0 };
let target: Transform | undefined;
let scheduled = false;
let frames = 0;
let lastReport = 0;
let lastTime = 0;

function fitScale() {
  return bitmap ? Math.min(width / bitmap.width, height / bitmap.height) : 1;
}

function clamp(t: Transform): Transform {
  if (!bitmap || t.s <= 1) return { s: 1, x: 0, y: 0 };
  const s = Math.min(t.s, MAX_SCALE);
  const limitX = Math.max(0, (bitmap.width * fitScale() * s - width) / 2);
  const limitY = Math.max(0, (bitmap.height * fitScale() * s - height) / 2);
  return {
    s,
    x: Math.max(-limitX, Math.min(limitX, t.x)),
    y: Math.max(-limitY, Math.min(limitY, t.y)),
  };
}

function draw() {
  if (!context || !bitmap) return;
  const scale = fitScale() * current.s;
  const w = bitmap.width * scale;
  const h = bitmap.height * scale;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);
  context.drawImage(bitmap, (width - w) / 2 + current.x, (height - h) / 2 + current.y, w, h);
}

function frame(time: number) {
  scheduled = false;
  if (target) {
    // Time-based easing so the settle looks the same at 60 and 120 Hz.
    const k = 1 - Math.exp(-(time - (lastTime || time - 8)) / 70);
    current = {
      s: current.s + (target.s - current.s) * k,
      x: current.x + (target.x - current.x) * k,
      y: current.y + (target.y - current.y) * k,
    };
    if (
      Math.abs(target.s - current.s) < 0.001 &&
      Math.abs(target.x - current.x) < 0.3 &&
      Math.abs(target.y - current.y) < 0.3
    ) {
      current = target;
      target = undefined;
      scope.postMessage({ animating: false, scale: current.s });
    } else {
      schedule();
    }
  }
  lastTime = time;
  draw();
  frames += 1;
  if (time - lastReport >= 1000) {
    scope.postMessage({ present: frames });
    frames = 0;
    lastReport = time;
  }
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  scope.requestAnimationFrame(frame);
}

function settle(next: Transform) {
  target = clamp(next);
  scope.postMessage({ animating: true });
  schedule();
}

/** Scale `s` with the view point (cx, cy) staying where it is at scale 1. */
function zoomAt(cx: number, cy: number, s: number): Transform {
  return { s, x: -(cx - width / 2) * (s - 1), y: -(cy - height / 2) * (s - 1) };
}

/** Zooms in to the requested start point once both the image and the view size are known. */
function applyStart() {
  if (!start || !bitmap || width <= 1) return;
  settle(zoomAt(start.cx, start.cy, start.scale));
  start = undefined;
}

scope.onmessage = async (event: MessageEvent<ZoomMessage>) => {
  const message = event.data;
  if (message.type === "init") {
    context = message.canvas.getContext("2d");
    start = message.start;
    const response = await fetch(message.src);
    bitmap = await createImageBitmap(await response.blob());
    schedule();
    applyStart();
  } else if (message.type === "size") {
    ({ dpr, height, width } = message);
    if (context) {
      context.canvas.width = Math.round(width * dpr);
      context.canvas.height = Math.round(height * dpr);
    }
    current = clamp(current);
    schedule();
    applyStart();
  } else if (message.type === "move") {
    target = undefined;
    const s = Math.max(0.5, Math.min(MAX_SCALE * 1.5, current.s * message.scale));
    // Keep the pinch midpoint (relative to the centre) fixed while scaling.
    const px = message.cx - width / 2;
    const py = message.cy - height / 2;
    current = {
      s,
      x: px - (px - current.x) * (s / current.s) + message.dx,
      y: py - (py - current.y) * (s / current.s) + message.dy,
    };
    schedule();
  } else if (message.type === "release") {
    settle(current);
  } else if (message.type === "toggle") {
    settle(current.s > 1.01 ? zoomAt(0, 0, 1) : zoomAt(message.cx, message.cy, TOGGLE_SCALE));
  }
};
