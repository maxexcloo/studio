import { createSignal, For, Show, untrack } from "solid-js";

import type { CapabilitySet } from "../../../api/types.gen";
import { ready } from "../../../queries/client/client";
import { useItem } from "../../../queries/media/media";
import { Segmented } from "../../../ui/buttons/segmented";
import { TextField } from "../../../ui/fields/text-field";
import { Choice, PickerChip } from "../../../ui/pickers/picker-chip";
import {
  ASPECTS,
  aspectOf,
  aspectsFor,
  customSize,
  dimensions,
  draftPixels,
  draftSize,
  leastSize,
  ownSize,
  resolutionLabel,
  resolutions,
  roleOf,
  slots,
  tiers,
  usualPixels,
} from "../../models/profile";
import { useCurrent } from "../draft/current";
import { composer, draft, updateDraft } from "../draft/draft";

/** A small outline of an aspect ratio, in a square box so a column of them lines up. */
export function Shape(props: { aspect: string; size?: number }) {
  const s = () => props.size ?? 16;
  const outline = () => {
    const [w, h] = props.aspect.split(":").map(Number);
    return {
      width: `${(s() * w) / Math.max(w, h)}px`,
      height: `${(s() * h) / Math.max(w, h)}px`,
    };
  };
  return (
    <span
      class="inline-grid shrink-0 place-items-center"
      style={{ width: `${s()}px`, height: `${s()}px` }}
    >
      <span class="rounded-xs border-[1.5px] border-current" style={outline()} />
    </span>
  );
}

const parse = (size: string) => {
  const [w = 0, h = 0] = size.split("x").map(Number);
  return { w, h };
};

/** The sizes a model offers: each aspect at each tier, its own size standing for its own aspect at its usual tier. */
function useSizes() {
  const { current, settled, drafting } = useCurrent();
  // Size & Aspect shows for pictures, never audio.
  const kind = () => (composer.kind === "video" ? "video" : "image");
  const caps = () => current()?.caps ?? { kind: kind() };
  const own = () => ownSize(caps());
  const offered = () => (current()?.cloud ? [] : tiers(kind(), caps()));
  const usual = () => (drafting() ? draftPixels(caps()) : usualPixels(kind(), caps()));
  const tierOf = (pixels: number) =>
    offered().find((t) => t.pixels >= pixels * 0.95)?.name ?? offered().at(-1)?.name;
  const usualTier = () => tierOf(usual());
  const at = (aspect: string, tier?: string) => {
    const o = own();
    if (o && tier === tierOf(o.pixels) && aspect === aspectOf(o.w, o.h)) return `${o.w}x${o.h}`;
    const pixels = offered().find((t) => t.name === tier)?.pixels ?? usual();
    const d = dimensions(aspect, pixels, caps());
    return `${d.w}x${d.h}`;
  };
  // What an unset size gives: a draft's on Fast, else the model's own.
  const standard = () => {
    const d = drafting() ? draftSize(caps()) : own();
    return d ? `${d.w}x${d.h}` : "";
  };
  const size = () => leastSize(draft().size, caps()) || standard();
  // With no size, Radiance frames a video like its first frame and an edit like its last picture.
  const framing = () => {
    if (draft().size || !settled() || current()?.cloud) return 0;
    const roles = slots(caps(), draft().videoMode).map(roleOf);
    const refs = draft().references.slice(0, roles.length);
    if (kind() === "video") return (roles[0] === "start" && refs[0]) || 0;
    return refs.findLast(Boolean) ?? 0;
  };
  const picture = useItem(framing, () => !!framing());
  return {
    aspects: () => aspectsFor(kind(), current()),
    at,
    caps,
    current,
    /** The listed aspect nearest the picture that frames a run with no size. */
    reference: () => {
      const m = framing() ? ready(picture) : undefined;
      return m?.width && m.height ? aspectOf(m.width, m.height) : undefined;
    },
    /** The size a run makes: the draft's, else what an unset one gives where the card names one. */
    size,
    standard,
    tiers: offered,
    /** The tier whose aspects include the size, the usual one where none is set; none for a custom size. */
    tier: () =>
      size()
        ? offered().find((t) => ASPECTS[kind()].some((a) => at(a, t.name) === size()))?.name
        : usualTier(),
  };
}

/** Size & Aspect: a resolution tier, then its aspects with their sizes, or a custom size; unset, Fast drafts at about 1K and any other model draws its own. */
export function SizeChip() {
  const sizes = useSizes();
  // A cloud model with its own resolutions takes one instead of a size; unset, it picks its own.
  const choices = () => (sizes.current()?.cloud ? resolutions(sizes.current()!, draft()) : []);
  const resolution = () =>
    draft().resolution && choices().includes(draft().resolution!) ? draft().resolution : undefined;
  // The chip reads the size's aspect, then its tier where the model offers one, else a clip's short
  // side or a picture's long one; unset, the model's own size's.
  const summary = () => {
    if (sizes.reference()) return `Reference · ${sizes.reference()}`;
    const { w, h } = parse(sizes.size());
    const tier = sizes.current()?.cloud
      ? (resolution() ??
        [`${Math.round(Math.max(w, h) / 1024)}k`, `${Math.min(w, h)}p`].find((t) =>
          choices().includes(t),
        ))
      : w && sizes.tiers().length
        ? sizes.tier()
        : undefined;
    if (!w && !tier) return "Default Size";
    return `${w ? aspectOf(w, h, sizes.current()?.cloud ? sizes.aspects() : undefined) : draft().aspect} · ${tier ? resolutionLabel(tier) : composer.kind === "video" ? `${Math.min(w, h)}p` : Math.max(w, h)}`;
  };
  return (
    <PickerChip
      label="Size & Aspect"
      icon={
        <Shape aspect={sizes.reference() ?? (sizes.size().replace("x", ":") || "1:1")} size={14} />
      }
      text={summary()}
      useDefault={{
        differs: sizes.size() !== sizes.standard() || !!resolution(),
        reset: () => updateDraft({ size: "", resolution: undefined }),
      }}
    >
      {(close) => (
        <SizePicker sizes={sizes} resolutions={choices()} resolution={resolution()} close={close} />
      )}
    </PickerChip>
  );
}

const CUSTOM = "Custom",
  AUTO = "Automatic";

function SizePicker(props: {
  sizes: ReturnType<typeof useSizes>;
  resolutions: string[];
  resolution?: string;
  close: () => void;
}) {
  // The same functions for the chip's life, so reading them once loses nothing.
  const {
    aspects,
    at,
    caps,
    current,
    reference,
    size,
    standard,
    tiers,
    tier: sizeTier,
  } = untrack(() => props.sizes);
  const [custom, setCustom] = createSignal(false);
  // A size no tier makes is custom.
  const tier = () => (custom() || !tiers().length ? CUSTOM : (sizeTier() ?? CUSTOM));
  const aspect = () => {
    const { w, h } = parse(size());
    const near = w ? aspectOf(w, h, current()?.cloud ? aspects() : undefined) : "";
    return aspects().find((a) => a === near) ?? draft().aspect;
  };
  // The model's own size is what an unset one gives.
  const pick = (aspect: string, tier?: string) => {
    const next = at(aspect, tier);
    updateDraft({ aspect, size: next === standard() ? "" : next });
  };
  return (
    <div class="space-y-3">
      <Show when={!current()?.cloud}>
        <Segmented
          label="Resolution"
          class="w-full"
          value={tier()}
          onChange={(t) => {
            setCustom(t === CUSTOM);
            if (t !== CUSTOM) pick(aspect(), t);
          }}
          options={[...tiers().map((t) => t.name), CUSTOM].map((value) => ({
            value,
            label: value,
          }))}
        />
      </Show>
      <Show when={props.resolutions.length}>
        <Segmented
          label="Resolution"
          class="w-full"
          value={props.resolution ?? AUTO}
          onChange={(r) => updateDraft({ resolution: r === AUTO ? undefined : r })}
          options={[
            { value: AUTO, label: AUTO },
            ...props.resolutions.map((value) => ({
              value,
              label: resolutionLabel(value),
            })),
          ]}
        />
      </Show>
      <Show
        when={current()?.cloud || tier() !== CUSTOM}
        fallback={<CustomSize caps={caps()} size={size()} />}
      >
        <div role="group" aria-label="Aspect" class="-mx-3">
          <For each={aspects()}>
            {(a) => {
              const own = () => at(a, current()?.cloud ? undefined : tier());
              return (
                <Choice
                  // A cloud model draws an aspect at its own resolution, so only the shape is matched.
                  on={
                    current()?.cloud ? !!size() && aspect() === a : !reference() && size() === own()
                  }
                  lead={
                    <span class="grid size-5 shrink-0 place-items-center text-muted">
                      <Shape aspect={a} />
                    </span>
                  }
                  // A clip is made at its model's nearest size, whose pixels only the file can tell.
                  hint={
                    current()?.cloud || caps().kind === "video"
                      ? undefined
                      : own().replace("x", " × ")
                  }
                  onClick={() => {
                    pick(a, current()?.cloud ? undefined : tier());
                    props.close();
                  }}
                >
                  {a}
                </Choice>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** A width and height of one's own, applied as typed once both make a size the model takes. */
function CustomSize(props: { caps: CapabilitySet; size: string }) {
  const video = () => props.caps.kind === "video";
  // What is being typed; the size it was rounded to shows once the field is left.
  const [typed, setTyped] = createSignal<{ w?: string; h?: string }>({});
  const now = () => {
    const { w, h } = parse(props.size);
    return {
      w: typed().w ?? (w ? String(w) : ""),
      h: typed().h ?? (h ? String(h) : ""),
    };
  };
  const type = (next: { w?: string; h?: string }) => {
    const both = { ...now(), ...next };
    setTyped({ ...typed(), ...next });
    const size = customSize(Number(both.w), Number(both.h), props.caps);
    if (size) updateDraft({ size });
    return size;
  };
  // Up and Down step a side by the model's multiple, ten of them with Shift.
  const step = (side: "w" | "h", e: KeyboardEvent) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const m = props.caps.sizeMultiple ?? 16,
      by = (e.key === "ArrowUp" ? m : -m) * (e.shiftKey ? 10 : 1),
      next = Math.max(m, Math.round(Number(now()[side]) / m) * m + by);
    if (type({ [side]: String(next) })) setTyped({});
  };
  return (
    <div class="space-y-2">
      <div class="grid grid-cols-2 gap-2">
        <For each={["w", "h"] as const}>
          {(side) => (
            <TextField
              label={side === "w" ? "Width" : "Height"}
              value={now()[side]}
              onChange={(v) => type({ [side]: v.replace(/\D/g, "") })}
              onBlur={() => setTyped({})}
              onKeyDown={(e) => step(side, e)}
              inputmode="numeric"
              placeholder={video() ? "Pixels" : `Multiple of ${props.caps.sizeMultiple ?? 16}`}
            />
          )}
        </For>
      </div>
      <Show when={video()}>
        <p class="text-xs text-muted">Made at the model's nearest size.</p>
      </Show>
    </div>
  );
}
