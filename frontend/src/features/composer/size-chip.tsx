import { createSignal, For, Show } from "solid-js";

import { Button } from "../../ui/button";
import { TextField } from "../../ui/text-field";
import { Chip, Choice } from "./chip";
import { composer, draft, updateDraft } from "./draft";
import { ASPECTS, customSize, dimensions, tiers } from "./profile";
import { useCurrent } from "./submit";

/** A small outline of an aspect ratio. */
export function Shape(props: { aspect: string; size?: number }) {
  const box = () => {
    const [w, h] = props.aspect.split(":").map(Number),
      s = props.size ?? 16;
    return { width: `${(s * w) / Math.max(w, h)}px`, height: `${(s * h) / Math.max(w, h)}px` };
  };
  return (
    <span class="inline-block shrink-0 rounded-xs border-[1.5px] border-current" style={box()} />
  );
}

/** Size & Aspect: shape tiles, then resolution tiers as W × H rows, too-big ones disabled, or a custom size. */
export function SizeChip() {
  const { current } = useCurrent();
  const caps = () => current()?.caps ?? { kind: composer.kind };
  const size = (pixels: number) => dimensions(draft().aspect, pixels, caps().sizeMultiple);
  // What an unset size shows: the placeholders and the marked row.
  const usual = () => size(tiers(composer.kind)[1].pixels);
  const chosen = () => draft().size.replace("x", " × ");
  const [w, setW] = createSignal(""),
    [h, setH] = createSignal("");
  const custom = () => customSize(Number(w()), Number(h()), caps());
  return (
    <Chip
      label="Size & Aspect"
      icon={<Shape aspect={draft().size ? draft().aspect : "1:1"} size={14} />}
      text={draft().size ? `${draft().aspect} · ${chosen()}` : "Auto"}
      class="w-80"
      footer={(close) => (
        <Button
          variant="tertiary"
          class="mr-auto"
          onClick={() => {
            updateDraft({ size: "" });
            close();
          }}
        >
          Use Default
        </Button>
      )}
    >
      {(close) => (
        <div class="space-y-3">
          <div role="radiogroup" aria-label="Aspect" class="grid grid-cols-4 gap-1.5">
            <For each={ASPECTS[composer.kind]}>
              {(a) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={draft().aspect === a ? "true" : "false"}
                  onClick={() => {
                    const [cw, ch] = draft().size.split("x").map(Number);
                    const pixels = cw && ch ? cw * ch : tiers(composer.kind)[1].pixels;
                    const d = dimensions(
                      a,
                      Math.min(pixels, caps().maxPixels ?? Infinity),
                      caps().sizeMultiple,
                    );
                    updateDraft({ aspect: a, size: `${d.w}x${d.h}` });
                  }}
                  class="flex min-h-8 items-center justify-center gap-1.5 rounded-md bg-default text-xs pointer-coarse:min-h-11 text-muted aria-checked:bg-accent aria-checked:text-accent-foreground"
                >
                  <Shape aspect={a} size={14} />
                  {a}
                </button>
              )}
            </For>
          </div>
          <Show when={!current()?.cloud}>
            <div>
              <For each={tiers(composer.kind)}>
                {(t) => {
                  const d = () => size(t.pixels);
                  const tooBig = () =>
                    !!caps().maxPixels && d().w * d().h > caps().maxPixels! * 1.02;
                  return (
                    <Choice
                      on={(draft().size || `${usual().w}x${usual().h}`) === `${d().w}x${d().h}`}
                      disabled={tooBig()}
                      onClick={() => {
                        updateDraft({ size: `${d().w}x${d().h}` });
                        close();
                      }}
                      hint={tooBig() ? "Too Big" : d().label}
                    >
                      {t.name}
                    </Choice>
                  );
                }}
              </For>
            </div>
            <div class="flex items-end gap-2">
              <TextField
                label="Width"
                value={w()}
                onChange={setW}
                inputmode="numeric"
                placeholder={String(usual().w)}
                class="text-sm pointer-coarse:text-base"
              />
              <TextField
                label="Height"
                value={h()}
                onChange={setH}
                inputmode="numeric"
                placeholder={String(usual().h)}
                class="text-sm pointer-coarse:text-base"
              />
              <Button
                variant="secondary"
                disabled={!custom()}
                onClick={() => {
                  updateDraft({ size: custom()! });
                  close();
                }}
              >
                Use
              </Button>
            </div>
            <p class="text-xs text-muted">
              Multiples of {caps().sizeMultiple ?? 16}
              <Show when={caps().maxPixels}>, up to {(caps().maxPixels! / 1e6).toFixed(1)} MP</Show>
              .
            </p>
          </Show>
        </div>
      )}
    </Chip>
  );
}
