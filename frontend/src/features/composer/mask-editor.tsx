import { Brush, Eraser, FlipHorizontal2, Hand, Redo2, Trash2, Undo2, WandSparkles } from "lucide";
import { createSignal, onCleanup, onSettled, Show } from "solid-js";

import { fileUrl } from "../../api/media";
import { desktop } from "../../lib/viewport";
import { useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { Slider } from "../../ui/slider";
import { draft } from "./draft";
import { subjectMask } from "./subject";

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

/** The editor's state its dialog's footer reads: whether Select Subject runs, and the mask to use. */
export type MaskEditor = { busy: () => boolean; take: () => string };

/** A canvas over the picture: Select Subject when Radiance has a mask model, Paint and Erase with a brush, Hand to pan and pinch or wheel to zoom, Invert, Undo and Redo (Mod+Z, Mod+Shift+Z) and Clear. */
export function Editor(props: { id: number; ref: (editor: MaskEditor) => void }) {
  const src = () => fileUrl({ id: props.id });
  const [tool, setTool] = createSignal<"paint" | "erase" | "hand">("paint");
  const [view, setView] = createSignal({ x: 0, y: 0, k: 1 });
  const pointers = new Map<number, { x: number; y: number }>();
  const zoom = (k: number, cx: number, cy: number) =>
    setView((v) => {
      const next = Math.min(8, Math.max(1, v.k * k)),
        r = next / v.k;
      return { k: next, x: cx - (cx - v.x) * r, y: cy - (cy - v.y) * r };
    });
  const [brush, setBrush] = createSignal(48);
  let canvas!: HTMLCanvasElement, ctx!: CanvasRenderingContext2D;
  const undo: ImageData[] = [],
    redo: ImageData[] = [];
  const shot = () => ctx.getImageData(0, 0, canvas.width, canvas.height);
  const save = () => {
    undo.push(shot());
    redo.length = 0;
  };
  const models = useModels();
  const [selecting, setSelecting] = createSignal(false);
  const [failure, setFailure] = createSignal("");
  // Stop, or closing the editor, ends the request, and Studio stops asking Radiance.
  let stop: AbortController | undefined;
  onCleanup(() => stop?.abort());
  // The subject replaces the mask as one undoable step; a failure leaves the mask as it was.
  const selectSubject = async () => {
    // A past failure stays until the answer, so nothing moves while it runs.
    setSelecting(true);
    const signal = (stop = new AbortController()).signal;
    try {
      const mask = await subjectMask(props.id, canvas.width, canvas.height, signal);
      setFailure("");
      save();
      ctx.putImageData(colour(mask, TINT), 0, 0);
    } catch (error) {
      setFailure(signal.aborted ? "" : error instanceof Error ? error.message : String(error));
    } finally {
      setSelecting(false);
    }
  };
  // oxlint-disable-next-line solid/reactivity -- the dialog takes the editor once, as it mounts
  props.ref({
    busy: selecting,
    take: () => {
      const out = document.createElement("canvas");
      out.width = canvas.width;
      out.height = canvas.height;
      out.getContext("2d")!.putImageData(colour(shot(), [255, 255, 255]), 0, 0);
      return out.toDataURL("image/png");
    },
  });
  const step = (from: ImageData[], to: ImageData[]) => {
    const s = from.pop();
    if (s) {
      to.push(shot());
      ctx.putImageData(s, 0, 0);
    }
  };

  onSettled(() => {
    ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const img = new Image();
    img.onload = () => {
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      if (draft().mask) {
        const m = new Image();
        m.onload = () => {
          ctx.drawImage(m, 0, 0);
          ctx.putImageData(colour(shot(), TINT), 0, 0);
        };
        m.src = draft().mask;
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
  // The Hand tool pans; two fingers pinch.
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
    } else if (pointers.size === 1 && tool() === "hand")
      setView((v) => ({ ...v, x: v.x + e.clientX - before.x, y: v.y + e.clientY - before.y }));
  };
  const lift = (e: PointerEvent) => pointers.delete(e.pointerId);
  const down = (e: PointerEvent) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (tool() === "hand" || pointers.size > 1 || selecting()) return;
    save();
    ctx.globalCompositeOperation = tool() === "paint" ? "source-over" : "destination-out";
    ctx.strokeStyle = ctx.fillStyle = `rgb(${TINT.join(",")})`;
    ctx.lineCap = ctx.lineJoin = "round";
    // The canvas holds still through a stroke, so it is measured once.
    const r = canvas.getBoundingClientRect();
    ctx.lineWidth = (brush() * canvas.width) / r.width;
    ctx.beginPath();
    ctx.moveTo(...at(e, r));
    ctx.lineTo(...at(e, r));
    ctx.stroke();
    // A second finger turns the stroke into a pinch, which moves the canvas, so the stroke ends.
    const move = (m: PointerEvent) => {
      if (pointers.size > 1) return end();
      ctx.lineTo(...at(m, r));
      ctx.stroke();
    };
    canvas.addEventListener("pointermove", move);
    const end = () => {
      canvas.removeEventListener("pointermove", move);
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
  const keys = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || selecting()) return;
    e.preventDefault();
    if (e.shiftKey) step(redo, undo);
    else step(undo, redo);
  };

  return (
    <div class="space-y-3" onKeyDown={keys}>
      <div
        class="relative mx-auto w-fit overflow-hidden rounded-md"
        onWheel={(e) => {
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
          <img src={src()} alt="Picture to edit" class="block max-h-[55vh] max-w-full" />
          {/* The painted mask shows as a translucent tint over the picture. */}
          <canvas
            ref={canvas}
            onPointerDown={down}
            onPointerMove={gesture}
            onPointerUp={lift}
            onPointerCancel={lift}
            class="absolute inset-0 size-full touch-none opacity-50"
            style={{ cursor: tool() === "hand" ? "grab" : "crosshair" }}
          />
        </div>
        <Show when={selecting()}>
          <p
            role="status"
            class="absolute bottom-(--tile-inset) left-(--tile-inset) flex items-center gap-2 rounded-lg bg-scrim py-1 pr-1 pl-3 text-xs text-on-media"
          >
            <Spinner />
            Selecting Subject…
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
        <p role="alert" class="text-sm text-danger">
          {failure()}
        </p>
      </Show>
      <div class="flex items-center gap-1">
        <Show when={models.data?.some((m) => m.capabilities.kind === "mask")}>
          <Button
            variant="ghost"
            size="sm"
            label={desktop() ? undefined : "Select Subject"}
            disabled={selecting()}
            onClick={selectSubject}
          >
            <Show when={selecting()} fallback={<Icon of={WandSparkles} />}>
              <Spinner />
            </Show>
            <Show when={desktop()}>Select Subject</Show>
          </Button>
        </Show>
        <Button variant="ghost" size="sm" label="Invert" disabled={selecting()} onClick={invert}>
          <Icon of={FlipHorizontal2} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          label="Undo"
          class="ml-auto"
          disabled={selecting()}
          onClick={() => step(undo, redo)}
        >
          <Icon of={Undo2} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          label="Redo"
          disabled={selecting()}
          onClick={() => step(redo, undo)}
        >
          <Icon of={Redo2} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          label="Clear"
          disabled={selecting()}
          onClick={() => {
            save();
            ctx.clearRect(0, 0, canvas.width, canvas.height);
          }}
        >
          <Icon of={Trash2} />
        </Button>
      </div>
    </div>
  );
}
