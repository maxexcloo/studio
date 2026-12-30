import {
  Brush,
  Eraser,
  FlipHorizontal2,
  Hand,
  Maximize,
  Minus,
  Plus,
  Redo2,
  Trash2,
  Undo2,
  WandSparkles,
} from "lucide";
import { createSignal, onCleanup, onSettled, Show } from "solid-js";

import { fileUrl, thumbUrl } from "../../../api/media";
import type { AssistantArea } from "../../../api/types.gen";
import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { desktop } from "../../../lib/screen/viewport";
import { cachedMedia } from "../../../queries/media/media";
import { useModels } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { Segmented } from "../../../ui/buttons/segmented";
import { Slider } from "../../../ui/fields/slider";
import { Empty, Spinner } from "../../../ui/marks/empty";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { Icon } from "../../../ui/marks/icon";
import { areaMask, subjectMask } from "./subject";

/** The mask's tint on screen, which reads on light and dark pictures alike; Studio sends it white. */
const TINT = [255, 40, 110] as const;
/** Sets every pixel's colour, keeping how much of it the mask covers. */
const colour = (d: ImageData, [r, g, b]: readonly number[]) => {
  for (let i = 0; i < d.data.length; i += 4) {
    d.data[i] = r;
    d.data[i + 1] = g;
    d.data[i + 2] = b;
  }
  return d;
};

/** The mask's longest side while painted, so a large picture's undo steps stay small; Studio sends it at the picture's size. */
const LONGEST = 2048;
/** The undo steps kept. */
const STEPS = 20;

/**
 * What the editor's dialog reads and asks of it: whether it is finding a place to mask, the mask to
 * use, and `find`, which masks the area `run` answers with, `doing` saying what it does meanwhile.
 */
export type MaskEditor = {
  busy: () => boolean;
  take: () => string;
  find: (doing: string, run: (signal: AbortSignal) => Promise<AssistantArea>) => Promise<void>;
};

/**
 * A canvas over the picture: Select Subject when Radiance has a mask model, Paint (B) and Erase (E)
 * with a brush ([ and ] size it), Hand (H), held Space, the middle button or a sideways swipe to
 * pan, pinch, wheel or Zoom Out and Zoom In to zoom, Reset View (0), Invert, Undo and Redo (Mod+Z,
 * Mod+Shift+Z or Mod+Y) and Clear (Delete). `--mask-height` caps the picture where a dialog holds more.
 */
export function Editor(props: {
  id: number;
  /** The mask it starts from. */
  mask: string;
  ref: (editor: MaskEditor) => void;
}) {
  const src = () => fileUrl({ id: props.id });
  // Its known size and thumbnail hold the picture's place while the file loads.
  const [loaded, setLoaded] = createSignal(false);
  const known = () => (loaded() ? undefined : cachedMedia(props.id));
  const [tool, setTool] = createSignal<"paint" | "erase" | "hand">("paint");
  // Space held pans with any tool.
  const [held, setHeld] = createSignal(false);
  const panning = () => tool() === "hand" || held();
  const [missing, setMissing] = createSignal(false);
  const [view, setView] = createSignal({ x: 0, y: 0, k: 1 });
  let frame!: HTMLDivElement;
  // The picture always covers its frame, so it can't be panned out of sight.
  const move = (
    to: (v: { x: number; y: number; k: number }) => { x: number; y: number; k: number },
  ) =>
    setView((v) => {
      const next = to(v),
        k = Math.min(8, Math.max(1, next.k)),
        within = (at: number, side: number) => Math.min(0, Math.max(side * (1 - k), at));
      return { k, x: within(next.x, frame.clientWidth), y: within(next.y, frame.clientHeight) };
    });
  const pointers = new Map<number, { x: number; y: number }>();
  const zoom = (k: number, cx: number, cy: number) =>
    move((v) => {
      const next = Math.min(8, Math.max(1, v.k * k)),
        r = next / v.k;
      return { k: next, x: cx - (cx - v.x) * r, y: cy - (cy - v.y) * r };
    });
  // The buttons zoom about the middle of the frame.
  const zoomBy = (k: number) => zoom(k, frame.clientWidth / 2, frame.clientHeight / 2);
  // A ring the brush's size follows the mouse, so its reach shows before a stroke.
  const [ring, setRing] = createSignal<{ x: number; y: number }>();
  const [brush, setBrush] = createSignal(48);
  let canvas!: HTMLCanvasElement, ctx!: CanvasRenderingContext2D;
  // The picture's own size, which the mask is sent at.
  let natural = { w: 0, h: 0 };
  const undo: ImageData[] = [],
    redo: ImageData[] = [];
  const shot = () => ctx.getImageData(0, 0, canvas.width, canvas.height);
  const keep = (steps: ImageData[], s: ImageData) => {
    if (steps.push(s) > STEPS) steps.shift();
  };
  const save = () => {
    keep(undo, shot());
    redo.length = 0;
  };
  const models = useModels();
  /** What is finding a place to mask, while something is. */
  const [selecting, setSelecting] = createSignal("");
  const [failure, setFailure] = createSignal("");
  // Stop, or closing the editor, ends the request, and Studio stops asking Radiance.
  let stop: AbortController | undefined;
  onCleanup(() => stop?.abort());
  // Settled once the picture has loaded, which sizes the mask.
  let size!: () => void;
  const sized = new Promise<void>((resolve) => (size = resolve));
  // What is found replaces the mask as one undoable step; a failure leaves the mask as it was.
  const select = async (doing: string, find: (signal: AbortSignal) => Promise<ImageData>) => {
    // A past failure stays until the answer, so nothing moves while it runs.
    setSelecting(doing);
    const signal = (stop = new AbortController()).signal;
    try {
      const mask = await find(signal);
      if (signal.aborted) return;
      setFailure("");
      save();
      ctx.putImageData(colour(mask, TINT), 0, 0);
    } catch (error) {
      setFailure(signal.aborted ? "" : error instanceof Error ? error.message : String(error));
    } finally {
      setSelecting("");
    }
  };
  const selectSubject = () => {
    const { id } = props;
    void select("Selecting Subject…", (signal) =>
      subjectMask(id, canvas.width, canvas.height, signal),
    );
  };
  // oxlint-disable-next-line solid/reactivity -- the dialog takes the editor once, as it mounts
  props.ref({
    busy: () => !!selecting(),
    find: (doing, run) =>
      select(doing, async (signal) => {
        const area = await run(signal);
        await sized;
        return areaMask(area, canvas.width, canvas.height);
      }),
    take: () => {
      // Nothing painted, or the picture hasn't loaded yet, is no mask, so the run is a plain edit.
      if (!natural.w || !shot().data.some((v, i) => i % 4 === 3 && v)) return "";
      const white = document.createElement("canvas");
      white.width = canvas.width;
      white.height = canvas.height;
      white.getContext("2d")!.putImageData(colour(shot(), [255, 255, 255]), 0, 0);
      const out = document.createElement("canvas");
      out.width = natural.w;
      out.height = natural.h;
      out.getContext("2d")!.drawImage(white, 0, 0, natural.w, natural.h);
      return out.toDataURL("image/png");
    },
  });
  const step = (from: ImageData[], to: ImageData[]) => {
    const s = from.pop();
    if (s) {
      keep(to, shot());
      ctx.putImageData(s, 0, 0);
    }
  };

  onSettled(() => {
    ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const img = new Image();
    img.onload = () => {
      natural = { w: img.naturalWidth, h: img.naturalHeight };
      const k = Math.min(1, LONGEST / Math.max(natural.w, natural.h));
      canvas.width = Math.round(natural.w * k);
      canvas.height = Math.round(natural.h * k);
      size();
      if (props.mask) {
        const m = new Image();
        m.onload = () => {
          ctx.drawImage(m, 0, 0, canvas.width, canvas.height);
          ctx.putImageData(colour(shot(), TINT), 0, 0);
        };
        m.src = props.mask;
      }
    };
    img.src = src();
  });

  const at = (e: PointerEvent, r: DOMRect) => {
    return [
      ((e.clientX - r.left) * canvas.width) / r.width,
      ((e.clientY - r.top) * canvas.height) / r.height,
    ] as const;
  };
  // The Hand tool, held Space and the middle button pan; two fingers pinch.
  const gesture = (e: PointerEvent) => {
    const before = pointers.get(e.pointerId);
    if (!before) return;
    const others = [...pointers.entries()].filter(([id]) => id !== e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (others.length === 1) {
      const [, o] = others[0];
      const was = Math.hypot(before.x - o.x, before.y - o.y),
        now = Math.hypot(e.clientX - o.x, e.clientY - o.y);
      const r = canvas.getBoundingClientRect();
      if (was) zoom(now / was, (e.clientX + o.x) / 2 - r.left, (e.clientY + o.y) / 2 - r.top);
    } else if (pointers.size === 1 && (panning() || e.buttons === 4))
      move((v) => ({ ...v, x: v.x + e.clientX - before.x, y: v.y + e.clientY - before.y }));
  };
  const lift = (e: PointerEvent) => pointers.delete(e.pointerId);
  const down = (e: PointerEvent) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // The middle button pans rather than starting the browser's own scrolling.
    if (e.button === 1) e.preventDefault();
    if (panning() || e.button || pointers.size > 1 || selecting() || !natural.w) return;
    save();
    ctx.globalCompositeOperation = tool() === "paint" ? "source-over" : "destination-out";
    ctx.strokeStyle = ctx.fillStyle = `rgb(${TINT.join(",")})`;
    ctx.lineCap = ctx.lineJoin = "round";
    // The canvas holds still through a stroke, so it is measured once.
    const r = canvas.getBoundingClientRect();
    ctx.lineWidth = (brush() * canvas.width) / r.width;
    // A line to where it starts paints nothing, so a press alone leaves a dot.
    ctx.beginPath();
    ctx.arc(...at(e, r), ctx.lineWidth / 2, 0, 2 * Math.PI);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(...at(e, r));
    // A second finger turns the stroke into a pinch, which moves the canvas, so the stroke ends;
    // one just begun was the pinch's first finger, and leaves no dab.
    const began = e.timeStamp;
    const draw = (m: PointerEvent) => {
      if (pointers.size > 1) {
        if (m.timeStamp - began < 300) ctx.putImageData(undo.pop()!, 0, 0);
        return end();
      }
      ctx.lineTo(...at(m, r));
      ctx.stroke();
    };
    canvas.addEventListener("pointermove", draw);
    const end = () => {
      canvas.removeEventListener("pointermove", draw);
      canvas.removeEventListener("pointerup", end);
      canvas.removeEventListener("pointercancel", end);
    };
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);
  };
  const invert = () => {
    save();
    const d = shot();
    for (let i = 3; i < d.data.length; i += 4) {
      d.data[i] = 255 - d.data[i];
    }
    ctx.putImageData(colour(d, TINT), 0, 0);
  };
  const clear = () => {
    save();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };
  const resetView = () => setView({ x: 0, y: 0, k: 1 });
  const keys = (e: KeyboardEvent) => {
    // A dialog's own fields keep what is typed in them.
    if ((e.target as Element).closest("input:not([type=radio], [type=range]), textarea")) return;
    const key = e.key.toLowerCase();
    if (e.metaKey || e.ctrlKey) {
      if ((key !== "z" && key !== "y") || selecting()) return;
      e.preventDefault();
      if (e.shiftKey || key === "y") step(redo, undo);
      else step(undo, redo);
      return;
    }
    if (e.altKey) return;
    // A focused button keeps Space for itself.
    if (key === " ") {
      if ((e.target as Element).closest("button")) return;
      e.preventDefault();
      return void setHeld(true);
    }
    const size = (by: number) => setBrush((b) => Math.min(160, Math.max(8, b + by)));
    const act = {
      b: () => setTool("paint"),
      e: () => setTool("erase"),
      h: () => setTool("hand"),
      "[": () => size(-8),
      "]": () => size(8),
      "0": resetView,
      delete: () => (selecting() ? undefined : clear()),
    }[key];
    if (!act) return;
    e.preventDefault();
    act();
  };
  // The keys work wherever focus sits in the dialog, its footer included.
  onSettled(() => {
    const dialog = frame.closest<HTMLElement>("[role=dialog]");
    const up = (e: KeyboardEvent) => e.key === " " && setHeld(false);
    dialog?.addEventListener("keydown", keys);
    dialog?.addEventListener("keyup", up);
    return () => {
      dialog?.removeEventListener("keydown", keys);
      dialog?.removeEventListener("keyup", up);
    };
  });

  return (
    <div class="space-y-3">
      <Show when={missing()}>
        <Empty compact>Couldn't load the image.</Empty>
      </Show>
      <div
        ref={frame}
        hidden={missing()}
        class="relative mx-auto w-fit overflow-hidden rounded-md"
        style={{
          width:
            known() &&
            `min(100%, ${known()!.width}px, var(--mask-height, 55vh) * ${known()!.width / known()!.height})`,
        }}
        onWheel={(e) => {
          e.preventDefault();
          // A sideways swipe pans, as in the viewer; upright turns zoom.
          if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
            return void move((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
          }
          const r = e.currentTarget.getBoundingClientRect();
          zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
        }}
      >
        <div
          class="relative origin-top-left"
          style={{
            transform: `translate(${view().x}px, ${view().y}px) scale(${view().k})`,
          }}
        >
          <img
            src={src()}
            alt="Picture to edit"
            class={["block max-h-(--mask-height,55vh) max-w-full", { "w-full": !!known() }]}
            style={
              known() && {
                "aspect-ratio": `${known()!.width} / ${known()!.height}`,
                background: `url(${thumbUrl(known()!)}) center / 100% 100%`,
              }
            }
            onLoad={() => setLoaded(true)}
            onError={() => setMissing(true)}
          />
          {/* The painted mask shows as a translucent tint over the picture. */}
          <canvas
            ref={canvas}
            onPointerDown={down}
            onPointerMove={(e) => {
              gesture(e);
              const r = frame.getBoundingClientRect();
              setRing(
                e.pointerType === "mouse"
                  ? { x: e.clientX - r.left, y: e.clientY - r.top }
                  : undefined,
              );
            }}
            onPointerLeave={() => setRing()}
            onPointerUp={lift}
            onPointerCancel={lift}
            class="absolute inset-0 size-full touch-none opacity-50"
            style={{ cursor: panning() ? "grab" : ring() ? "none" : "crosshair" }}
          />
        </div>
        <Show when={!panning() && ring()}>
          {(at) => (
            <span
              class="pointer-events-none absolute top-0 left-0 rounded-full border border-on-media ring-1 ring-shade/60"
              style={{
                width: `${brush()}px`,
                height: `${brush()}px`,
                transform: `translate(${at().x}px, ${at().y}px) translate(-50%, -50%)`,
              }}
            />
          )}
        </Show>
        <Show when={selecting()}>
          <p
            role="status"
            class="absolute bottom-(--tile-inset) left-(--tile-inset) flex items-center gap-2 rounded-lg bg-scrim py-1 pr-1 pl-3 text-xs text-on-media"
          >
            <Spinner />
            {selecting()}
            <Button variant="ghost" size="sm" class="text-on-media" onClick={() => stop?.abort()}>
              Stop
            </Button>
          </p>
        </Show>
      </div>
      {/* Phones show icons alone, so each row fits a narrow screen without wrapping. */}
      <div class="flex items-center gap-3">
        <Segmented
          label="Tool"
          value={tool()}
          onChange={setTool}
          options={(
            [
              ["paint", Brush, "Paint"],
              ["erase", Eraser, "Erase"],
              ["hand", Hand, "Hand"],
            ] as const
          ).map(([value, of, name]) => ({
            value,
            title: desktop() ? undefined : name,
            label: (
              <>
                <Icon of={of} />
                <span class={desktop() ? undefined : "sr-only"}>{name}</span>
              </>
            ),
          }))}
        />
        <Slider
          label="Brush Size"
          hideLabel
          class="min-w-0 flex-1"
          value={brush()}
          onChange={setBrush}
          min={8}
          max={160}
        />
      </div>
      <Show when={failure()}>
        <ErrorMessage>{failure()}</ErrorMessage>
      </Show>
      <div class="flex items-center gap-1">
        <Show when={models.data?.some((m) => m.capabilities.kind === "mask")}>
          <Button
            variant="ghost"
            size="sm"
            label={desktop() ? undefined : "Select Subject"}
            disabled={!!selecting()}
            onClick={selectSubject}
          >
            <Show when={selecting()} fallback={<Icon of={WandSparkles} />}>
              <Spinner />
            </Show>
            <Show when={desktop()}>Select Subject</Show>
          </Button>
        </Show>
        <Button variant="ghost" size="sm" label="Invert" disabled={!!selecting()} onClick={invert}>
          <Icon of={FlipHorizontal2} />
        </Button>
        <span class="ml-auto" />
        {/* A phone pinches, and its row has no room for more. */}
        <Show when={desktop()}>
          <Button
            variant="ghost"
            size="sm"
            label="Zoom Out"
            disabled={view().k === 1}
            onClick={() => zoomBy(1 / 1.5)}
          >
            <Icon of={Minus} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            label="Zoom In"
            disabled={view().k === 8}
            onClick={() => zoomBy(1.5)}
          >
            <Icon of={Plus} />
          </Button>
        </Show>
        <Button
          variant="ghost"
          size="sm"
          label="Reset View"
          keys={SHORTCUTS["Mask Editor"].reset.keys}
          disabled={view().k === 1}
          onClick={resetView}
        >
          <Icon of={Maximize} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          label="Undo"
          keys={SHORTCUTS["Mask Editor"].undo.keys}
          disabled={!!selecting()}
          onClick={() => step(undo, redo)}
        >
          <Icon of={Undo2} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          label="Redo"
          keys={SHORTCUTS["Mask Editor"].redo.keys}
          disabled={!!selecting()}
          onClick={() => step(redo, undo)}
        >
          <Icon of={Redo2} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          label="Clear"
          keys={SHORTCUTS["Mask Editor"].clear.keys}
          disabled={!!selecting()}
          onClick={clear}
        >
          <Icon of={Trash2} />
        </Button>
      </div>
    </div>
  );
}
