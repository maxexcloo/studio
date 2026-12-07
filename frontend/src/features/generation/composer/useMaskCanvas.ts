// The mask editor's painting: strokes in the accent colour on a working copy at most 1024 px on its long side,
// with Undo and Redo, Invert and Clear, saved as the full-size PNG Studio takes (white repaints,
// black keeps; internal/queue/mask.go).
import { type PointerEvent, useCallback, useRef, useState } from "react";

export type MaskTool = "paint" | "erase" | "hand";

const workingSide = 1024;
/** Undo keeps about this many bytes of pixels. */
const historyBytes = 48 * 1024 * 1024;

type Alpha = (data: Uint8ClampedArray, index: number) => number;

/** The painted colour, which only shows: the saved mask is white wherever there is paint. */
const colour = (canvas: HTMLCanvasElement) =>
  getComputedStyle(canvas).getPropertyValue("--mantine-primary-color-filled");

/** Rewrites every pixel's alpha with `alpha`, in the painted colour. */
function repaintCanvas(canvas: HTMLCanvasElement, alpha: Alpha) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) data[i + 3] = alpha(data, i);
  ctx.putImageData(image, 0, 0);
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = colour(canvas);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = "source-over";
}

export function useMaskCanvas({
  width,
  height,
  initial,
  brush,
  tool,
}: {
  /** The picture's own size, which the saved mask matches. */
  width: number;
  height: number;
  /** A mask saved earlier, which the painting starts from. */
  initial?: string;
  brush: number;
  tool: MaskTool;
}) {
  const ratio = Math.min(1, workingSide / Math.max(width, height));
  const size = {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  };
  // Brush sizes are in a 1024 px picture's pixels, so a brush covers as much of any picture.
  const lineWidth = brush * (Math.max(size.width, size.height) / workingSide);
  const limit = Math.max(1, Math.floor(historyBytes / (size.width * size.height * 4)) - 1);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const undoStack = useRef<ImageData[]>([]);
  const redoStack = useRef<ImageData[]>([]);
  const [history, setHistory] = useState({ undo: 0, redo: 0 });
  const stroke = useRef<{ pointer: number; last?: { x: number; y: number } } | null>(null);
  const context = () => canvas.current!.getContext("2d", { willReadFrequently: true })!;
  const pixels = () => context().getImageData(0, 0, size.width, size.height);
  const changed = () =>
    setHistory({ undo: undoStack.current.length, redo: redoStack.current.length });
  function remember() {
    undoStack.current.push(pixels());
    if (undoStack.current.length > limit) undoStack.current.shift();
    redoStack.current = [];
    changed();
  }
  function restore(from: ImageData[], to: ImageData[]) {
    const saved = from.pop();
    if (!saved || stroke.current) return;
    to.push(pixels());
    context().putImageData(saved, 0, 0);
    changed();
  }
  const repaint = (alpha: Alpha) => repaintCanvas(canvas.current!, alpha);
  // The canvas starts from the saved mask once it is attached.
  const attach = useCallback(
    (node: HTMLCanvasElement | null) => {
      canvas.current = node;
      if (!node || !initial) return;
      const image = new Image();
      image.onload = () => {
        if (canvas.current !== node) return;
        context().drawImage(image, 0, 0, size.width, size.height);
        repaintCanvas(node, (data, i) => (data[i]! * data[i + 3]!) / 255);
      };
      image.src = initial;
    },
    [initial, size.width, size.height],
  );
  function draw(event: PointerEvent<HTMLCanvasElement>) {
    const current = stroke.current;
    if (current?.pointer !== event.pointerId) return;
    const box = event.currentTarget.getBoundingClientRect();
    const ctx = context();
    ctx.globalCompositeOperation = tool === "erase" ? "destination-out" : "source-over";
    ctx.strokeStyle = ctx.fillStyle = colour(canvas.current!);
    ctx.lineWidth = lineWidth;
    ctx.lineCap = ctx.lineJoin = "round";
    const samples = event.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const sample of samples.length ? samples : [event]) {
      const point = {
        x: ((sample.clientX - box.left) * size.width) / box.width,
        y: ((sample.clientY - box.top) * size.height) / box.height,
      };
      ctx.beginPath();
      if (current.last) {
        ctx.moveTo(current.last.x, current.last.y);
        ctx.lineTo(point.x, point.y);
        ctx.stroke();
      } else {
        ctx.arc(point.x, point.y, lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
      }
      current.last = point;
    }
    ctx.globalCompositeOperation = "source-over";
  }
  function finish(event: PointerEvent<HTMLCanvasElement>) {
    if (stroke.current?.pointer !== event.pointerId) return;
    stroke.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }
  return {
    size,
    history,
    canvas: {
      ref: attach,
      width: size.width,
      height: size.height,
      onPointerDown: (event: PointerEvent<HTMLCanvasElement>) => {
        if (tool === "hand" || event.button !== 0 || stroke.current) return;
        remember();
        stroke.current = { pointer: event.pointerId };
        event.currentTarget.setPointerCapture(event.pointerId);
        draw(event);
      },
      onPointerMove: draw,
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
    },
    /** A second finger makes a pinch of a stroke just begun, so it leaves no paint. */
    cancelStroke() {
      if (!stroke.current) return;
      stroke.current = null;
      restore(undoStack.current, []);
      redoStack.current = [];
      changed();
    },
    undo: () => restore(undoStack.current, redoStack.current),
    redo: () => restore(redoStack.current, undoStack.current),
    invert() {
      remember();
      repaint((data, i) => 255 - data[i + 3]!);
    },
    clear() {
      remember();
      context().clearRect(0, 0, size.width, size.height);
    },
    /** The mask at the picture's size, or nothing where nothing is painted. */
    save() {
      if (!pixels().data.some((value, i) => i % 4 === 3 && value > 0)) return undefined;
      const output = document.createElement("canvas");
      output.width = width;
      output.height = height;
      const ctx = output.getContext("2d")!;
      ctx.drawImage(canvas.current!, 0, 0, width, height);
      ctx.globalCompositeOperation = "source-in";
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, width, height);
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "black";
      ctx.fillRect(0, 0, width, height);
      return output.toDataURL("image/png");
    },
  };
}
