import { Brush, Eraser, FlipHorizontal2, Hand, Redo2, SquareDashed, Trash2, Undo2 } from "lucide";
import { createSignal, onSettled, Show, useContext } from "solid-js";

import { fileUrl } from "../../api/media";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Modal } from "../../ui/modal";
import { Segmented } from "../../ui/segmented";
import { Slider } from "../../ui/slider";
import { CompactChips } from "./chip";
import { draft, updateDraft } from "./draft";

/** The Mask chip for inpaint models: paint where the model may change the picture. */
export function MaskChip() {
  const [open, setOpen] = createSignal(false);
  const compact = useContext(CompactChips);
  const name = () => (draft().mask ? "Edit Mask" : "Paint Mask");
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={compact() ? name() : undefined}
        title={compact() ? name() : undefined}
        class={[
          "button button--sm shrink-0 gap-1.5 [&_svg]:size-4",
          draft().mask ? "button--primary" : "button--secondary",
          { "button--icon-only": compact() },
        ]}
      >
        <Icon of={SquareDashed} />
        <Show when={!compact()}>{name()}</Show>
      </button>
      <Modal
        open={open()}
        onOpenChange={setOpen}
        title="Mask"
        class="w-[min(44rem,calc(100vw-1rem))]"
      >
        <Show
          when={draft().references[0]}
          fallback={
            <p class="px-6 pb-6 text-sm text-muted">
              Add the picture to edit as the first reference, then paint its mask.
            </p>
          }
        >
          {(id) => <Editor src={fileUrl({ id: id() })} onDone={() => setOpen(false)} />}
        </Show>
      </Modal>
    </>
  );
}

/** A canvas over the picture: Paint and Erase with a brush, Hand to pan and pinch or wheel to zoom, Invert, Undo and Redo (Mod+Z, Mod+Shift+Z) and Clear. */
function Editor(props: { src: string; onDone: () => void }) {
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
        m.onload = () => ctx.drawImage(m, 0, 0);
        m.src = draft().mask;
      }
    };
    img.src = props.src;
  });

  const at = (e: PointerEvent, r: DOMRect) => {
    return [
      ((e.clientX - r.left) * canvas.width) / r.width,
      ((e.clientY - r.top) * canvas.height) / r.height,
    ] as const;
  };
  // The Hand tool, or a second finger, pans; two fingers pinch.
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
    } else if (pointers.size === 1)
      setView((v) => ({ ...v, x: v.x + e.clientX - before.x, y: v.y + e.clientY - before.y }));
  };
  const lift = (e: PointerEvent) => pointers.delete(e.pointerId);
  const down = (e: PointerEvent) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (tool() === "hand" || pointers.size > 1) return;
    save();
    ctx.globalCompositeOperation = tool() === "paint" ? "source-over" : "destination-out";
    ctx.strokeStyle = ctx.fillStyle = "rgba(255,255,255,1)";
    ctx.lineCap = ctx.lineJoin = "round";
    // The canvas holds still through a stroke, so it is measured once.
    const r = canvas.getBoundingClientRect();
    ctx.lineWidth = (brush() * canvas.width) / r.width;
    ctx.beginPath();
    ctx.moveTo(...at(e, r));
    ctx.lineTo(...at(e, r));
    ctx.stroke();
    const move = (m: PointerEvent) => {
      if (pointers.size > 1) return;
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
      d.data[i - 1] = d.data[i - 2] = d.data[i - 3] = 255;
    }
    ctx.putImageData(d, 0, 0);
  };
  const keys = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
    e.preventDefault();
    if (e.shiftKey) step(redo, undo);
    else step(undo, redo);
  };

  return (
    <div class="space-y-3 px-6 pb-5" onKeyDown={keys}>
      <div
        class="mx-auto w-fit overflow-hidden rounded-md"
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
          <img src={props.src} alt="Picture to edit" class="block max-h-[55vh] max-w-full" />
          {/* The painted mask shows as a translucent white wash over the picture. */}
          <canvas
            ref={canvas}
            onPointerDown={down}
            onPointerMove={gesture}
            onPointerUp={lift}
            onPointerCancel={lift}
            class="absolute inset-0 size-full touch-none opacity-60"
            style={{ cursor: tool() === "hand" ? "grab" : "crosshair" }}
          />
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <Segmented
          label="Tool"
          value={tool()}
          onChange={setTool}
          options={[
            {
              value: "paint",
              label: (
                <>
                  <Icon of={Brush} />
                  Paint
                </>
              ),
            },
            {
              value: "erase",
              label: (
                <>
                  <Icon of={Eraser} />
                  Erase
                </>
              ),
            },
            {
              value: "hand",
              label: (
                <>
                  <Icon of={Hand} />
                  Hand
                </>
              ),
            },
          ]}
        />
        <div class="min-w-40 flex-1">
          <Slider label="Brush Size" value={brush()} onChange={setBrush} min={8} max={160} />
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-1">
        <Button variant="ghost" size="sm" onClick={() => step(undo, redo)}>
          <Icon of={Undo2} />
          Undo
        </Button>
        <Button variant="ghost" size="sm" onClick={() => step(redo, undo)}>
          <Icon of={Redo2} />
          Redo
        </Button>
        <Button variant="ghost" size="sm" onClick={invert}>
          <Icon of={FlipHorizontal2} />
          Invert
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            save();
            ctx.clearRect(0, 0, canvas.width, canvas.height);
          }}
        >
          <Icon of={Trash2} />
          Clear
        </Button>
        <span class="flex-1" />
        <Button
          variant="tertiary"
          onClick={() => {
            updateDraft({ mask: "" });
            props.onDone();
          }}
        >
          Remove Mask
        </Button>
        <Button
          onClick={() => {
            updateDraft({ mask: canvas.toDataURL("image/png") });
            props.onDone();
          }}
        >
          Use Mask
        </Button>
      </div>
    </div>
  );
}
