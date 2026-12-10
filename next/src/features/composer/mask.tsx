import { Brush, Eraser, FlipHorizontal2, Redo2, SquareDashed, Trash2, Undo2 } from "lucide";
import { createSignal, onSettled, Show } from "solid-js";

import { fileUrl } from "../../api/media";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Modal } from "../../ui/modal";
import { Segmented } from "../../ui/segmented";
import { Slider } from "../../ui/slider";
import { draft, updateDraft } from "./draft";

/** The Mask chip for inpaint models: paint where the model may change the picture. */
export function MaskChip() {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        class={[
          "button button--sm shrink-0 gap-1.5 rounded-full [&_svg]:size-4",
          draft().mask ? "button--primary" : "button--secondary",
        ]}
      >
        <Icon of={SquareDashed} />
        {draft().mask ? "Edit Mask" : "Paint Mask"}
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

/** A canvas over the picture: Paint and Erase with a brush, Invert, Undo and Redo (Mod+Z, Mod+Shift+Z) and Clear. */
function Editor(props: { src: string; onDone: () => void }) {
  const [tool, setTool] = createSignal<"paint" | "erase">("paint");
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

  const at = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    return [
      ((e.clientX - r.left) * canvas.width) / r.width,
      ((e.clientY - r.top) * canvas.height) / r.height,
    ] as const;
  };
  const down = (e: PointerEvent) => {
    canvas.setPointerCapture(e.pointerId);
    save();
    ctx.globalCompositeOperation = tool() === "paint" ? "source-over" : "destination-out";
    ctx.strokeStyle = ctx.fillStyle = "rgba(255,255,255,1)";
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.lineWidth = (brush() * canvas.width) / canvas.getBoundingClientRect().width;
    ctx.beginPath();
    ctx.moveTo(...at(e));
    ctx.lineTo(...at(e));
    ctx.stroke();
    const move = (m: PointerEvent) => {
      ctx.lineTo(...at(m));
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
      <div class="relative mx-auto w-fit overflow-hidden rounded-md">
        <img src={props.src} alt="Picture to edit" class="block max-h-[55vh] max-w-full" />
        {/* The painted mask shows as a translucent white wash over the picture. */}
        <canvas
          ref={canvas}
          onPointerDown={down}
          class="absolute inset-0 size-full touch-none opacity-60"
          style={{ cursor: "crosshair" }}
        />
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
