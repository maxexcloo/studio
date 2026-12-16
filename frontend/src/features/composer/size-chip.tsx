import type { JSX } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";

import { Button } from "../../ui/button";
import { TextField } from "../../ui/text-field";
import { Chip } from "./chip";
import { composer, draft, updateDraft } from "./draft";
import { ASPECTS, customSize, dimensions, resolutionLabel, resolutions, tiers } from "./profile";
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

/** Size & Aspect: aspects with their sizes, the tiers the card allows and a custom size; unset, the model draws its own. */
export function SizeChip() {
  const { current } = useCurrent();
  // Size & Aspect shows for pictures, never audio.
  const kind = () => (composer.kind === "video" ? "video" : "image");
  const caps = () => current()?.caps ?? { kind: kind() };
  const size = (pixels: number) => dimensions(draft().aspect, pixels, caps().sizeMultiple);
  // An unset size is the model's own; typing one side of a custom size starts from the usual tier.
  const usual = () => size(tiers(kind())[1].pixels);
  const shown = () => draft().size || `${usual().w}x${usual().h}`;
  // The tiers the model's card allows.
  const fits = () =>
    tiers(kind()).filter((t) => {
      const d = size(t.pixels);
      return (
        (!caps().maxPixels || d.w * d.h <= caps().maxPixels! * 1.02) &&
        (!caps().minPixels || d.w * d.h >= caps().minPixels!)
      );
    });
  // Each aspect at the chosen size's area, else the usual tier's.
  const area = () => {
    const [cw, ch] = draft().size.split("x").map(Number);
    return Math.min(cw && ch ? cw * ch : tiers(kind())[1].pixels, caps().maxPixels ?? Infinity);
  };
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
  // A typed size over the model's maximum was scaled down to fit.
  const scaled = () => {
    if (!w() && !h()) return false;
    const [cw, ch] = draft().size.split("x").map(Number);
    return !!caps().maxPixels && Number(w() || cw) * Number(h() || ch) > caps().maxPixels!;
  };
  const pick = (next: { aspect?: string; size: string; resolution?: string }) => {
    setW("");
    setH("");
    updateDraft(next);
  };
  // A cloud model with its own resolutions takes one instead of a size; unset, it picks its own.
  const choices = () => (current()?.cloud ? resolutions(current()!, draft()) : []);
  const resolution = () =>
    draft().resolution && choices().includes(draft().resolution!) ? draft().resolution : undefined;
  const pickAspect = (a: string) => {
    const d = dimensions(a, area(), caps().sizeMultiple);
    pick({ aspect: a, size: `${d.w}x${d.h}` });
  };
  return (
    <Chip
      label="Size & Aspect"
      icon={<Shape aspect={draft().size ? draft().aspect : "1:1"} size={14} />}
      text={
        resolution()
          ? `${draft().size ? draft().aspect : "Default"} · ${resolutionLabel(resolution()!)}`
          : draft().size
            ? `${draft().aspect} · ${chosen()}`
            : "Default Size"
      }
      footer={(close) => (
        <Button
          variant="tertiary"
          class="mr-auto"
          onClick={() => {
            pick({ size: "", resolution: undefined });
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
            <For each={ASPECTS[kind()]}>
              {(a) => (
                <Tile on={!!draft().size && draft().aspect === a} onClick={() => pickAspect(a)}>
                  <span class="flex items-center gap-1.5 font-medium">
                    <Shape aspect={a} size={14} />
                    {a}
                  </span>
                  <Show when={!current()?.cloud}>
                    <span class="whitespace-nowrap">
                      {dimensions(a, area(), caps().sizeMultiple).label.replace(" × ", "×")}
                    </span>
                  </Show>
                </Tile>
              )}
            </For>
          </div>
          <Show when={choices().length}>
            <div
              role="radiogroup"
              aria-label="Resolution"
              class="grid auto-cols-fr grid-flow-col gap-1.5"
            >
              <Tile on={!resolution()} onClick={() => updateDraft({ resolution: undefined })}>
                Auto
              </Tile>
              <For each={choices()}>
                {(r) => (
                  <Tile on={resolution() === r} onClick={() => updateDraft({ resolution: r })}>
                    {resolutionLabel(r)}
                  </Tile>
                )}
              </For>
            </div>
          </Show>
          <Show when={!current()?.cloud}>
            <div
              role="radiogroup"
              aria-label="Size"
              class="grid auto-cols-fr grid-flow-col gap-1.5"
            >
              <For each={fits()}>
                {(t) => {
                  const d = () => size(t.pixels);
                  return (
                    <Tile
                      on={draft().size === `${d().w}x${d().h}`}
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
                placeholder={draft().size ? shown().split("x")[0] : "Default"}
                class="text-sm pointer-coarse:text-base"
              />
              <TextField
                label="Height"
                hideLabel
                icon="H"
                value={h()}
                onChange={(v) => typed({ h: v })}
                inputmode="numeric"
                placeholder={draft().size ? shown().split("x")[1] : "Default"}
                class="text-sm pointer-coarse:text-base"
              />
            </div>
            <p class="text-xs text-muted">
              Multiples of {caps().sizeMultiple ?? 16}
              <Show when={caps().maxPixels}>, up to {(caps().maxPixels! / 1e6).toFixed(1)} MP</Show>
              .<Show when={scaled()}> Scaled to {chosen()}.</Show>
            </p>
          </Show>
        </div>
      )}
    </Chip>
  );
}
