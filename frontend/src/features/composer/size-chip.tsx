import type { JSX } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";

import { Button } from "../../ui/button";
import { TextField } from "../../ui/text-field";
import { Chip } from "./chip";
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

/** One choice in a compact grid of choices, such as an aspect, a size or a count. */
export function Tile(props: {
  on: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  children: JSX.Element;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.on ? "true" : "false"}
      disabled={props.disabled}
      title={props.title}
      onClick={() => props.onClick()}
      class="flex min-h-8 flex-col items-center justify-center gap-0.5 rounded-md bg-default px-1 py-1 text-xs text-muted tabular-nums pointer-coarse:min-h-11 disabled:opacity-40 aria-checked:bg-accent aria-checked:text-accent-foreground"
    >
      {props.children}
    </button>
  );
}

/** Size & Aspect: aspect tiles, resolution tiers (too-big ones disabled), a custom size and Use Default. */
export function SizeChip() {
  const { current } = useCurrent();
  const caps = () => current()?.caps ?? { kind: composer.kind };
  const size = (pixels: number) => dimensions(draft().aspect, pixels, caps().sizeMultiple);
  // What an unset size shows: the placeholders and the marked tier.
  const usual = () => size(tiers(composer.kind)[1].pixels);
  const shown = () => draft().size || `${usual().w}x${usual().h}`;
  const chosen = () => draft().size.replace("x", " × ");
  const [w, setW] = createSignal(""),
    [h, setH] = createSignal("");
  // A custom size applies as it is typed, once both sides make a size the model takes.
  const typed = (next: { w?: string; h?: string }) => {
    if (next.w !== undefined) setW(next.w);
    if (next.h !== undefined) setH(next.h);
    const [cw, ch] = shown().split("x");
    const custom = customSize(Number(next.w ?? (w() || cw)), Number(next.h ?? (h() || ch)), caps());
    if (custom) updateDraft({ size: custom });
  };
  const pick = (next: { aspect?: string; size: string }) => {
    setW("");
    setH("");
    updateDraft(next);
  };
  const pickAspect = (a: string) => {
    const [cw, ch] = draft().size.split("x").map(Number);
    const pixels = cw && ch ? cw * ch : tiers(composer.kind)[1].pixels;
    const d = dimensions(a, Math.min(pixels, caps().maxPixels ?? Infinity), caps().sizeMultiple);
    pick({ aspect: a, size: `${d.w}x${d.h}` });
  };
  return (
    <Chip
      label="Size & Aspect"
      icon={<Shape aspect={draft().size ? draft().aspect : "1:1"} size={14} />}
      text={draft().size ? `${draft().aspect} · ${chosen()}` : "Auto"}
      class="w-96"
    >
      {(close) => (
        <div class="space-y-3">
          <div
            role="radiogroup"
            aria-label="Aspect"
            class={[
              "grid gap-1.5",
              ASPECTS[composer.kind].length % 4 ? "grid-cols-5" : "grid-cols-4",
            ]}
          >
            <For each={ASPECTS[composer.kind]}>
              {(a) => (
                <Tile on={draft().aspect === a} onClick={() => pickAspect(a)}>
                  <span class="flex items-center gap-1.5">
                    <Shape aspect={a} size={14} />
                    {a}
                  </span>
                </Tile>
              )}
            </For>
          </div>
          <Show when={!current()?.cloud}>
            <div
              role="radiogroup"
              aria-label="Size"
              class="grid auto-cols-fr grid-flow-col gap-1.5"
            >
              <For each={tiers(composer.kind)}>
                {(t) => {
                  const d = () => size(t.pixels);
                  const tooBig = () =>
                    !!caps().maxPixels && d().w * d().h > caps().maxPixels! * 1.02;
                  return (
                    <Tile
                      on={shown() === `${d().w}x${d().h}`}
                      disabled={tooBig()}
                      title={tooBig() ? "Too Big" : undefined}
                      onClick={() => {
                        pick({ size: `${d().w}x${d().h}` });
                        close();
                      }}
                    >
                      <span class="font-medium">{t.name}</span>
                      <span class="whitespace-nowrap">{`${d().w}×${d().h}`}</span>
                    </Tile>
                  );
                }}
              </For>
            </div>
            <div class="flex items-center gap-2">
              <TextField
                label="Width"
                hideLabel
                icon="W"
                value={w()}
                onChange={(v) => typed({ w: v })}
                inputmode="numeric"
                placeholder={shown().split("x")[0]}
                class="text-sm pointer-coarse:text-base"
              />
              <TextField
                label="Height"
                hideLabel
                icon="H"
                value={h()}
                onChange={(v) => typed({ h: v })}
                inputmode="numeric"
                placeholder={shown().split("x")[1]}
                class="text-sm pointer-coarse:text-base"
              />
              <Button
                variant="tertiary"
                class="shrink-0"
                disabled={!draft().size}
                onClick={() => {
                  pick({ size: "" });
                  close();
                }}
              >
                Use Default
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
