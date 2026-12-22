import { createSignal, lazy, Loading, Show } from "solid-js";

import type { StoreMedia, StoreUpscale } from "../../api/types.gen";
import { ago, dateTime } from "../../lib/format";
import { ready } from "../../queries/client";
import { useUpscalers } from "../../queries/edits";
import type { MenuItem } from "../../ui/menu";

const Screen = lazy(() => import("./upscale-compare"));

/**
 * Names each upscale by its upscaler and size, as "RealPLKSR · 4096×4096", with its time when
 * another shares that name, and lists them as menu rows newest first, told apart by their age.
 */
export function useUpscaleNames() {
  const upscalers = useUpscalers();
  const base = (u: StoreUpscale) =>
    `${ready(upscalers)?.find((e) => e.id === u.model)?.name || u.modelName || "Upscale"} · ${u.width}×${u.height}`;
  const name = (u: StoreUpscale, all: StoreUpscale[]) =>
    all.some((o) => o.id !== u.id && base(o) === base(u))
      ? `${base(u)} · ${dateTime(u.createdAt)}`
      : base(u);
  const rows = (all: StoreUpscale[], pick: (id: number) => void, picked?: number): MenuItem[] =>
    all.map((u) => ({
      label: base(u),
      hint: ago(u.createdAt),
      checked: picked === undefined ? undefined : u.id === picked,
      onSelect: () => pick(u.id),
    }));
  return { name, rows };
}

const [shown, setShown] = createSignal<{ original: StoreMedia; upscale: number }>();
/** Compare Upscale: the original and one of its upscales under one divider, the latest unless `upscale` picks another. */
export const openUpscaleCompare = (m: StoreMedia, upscale = m.upscaleId!) =>
  setShown({ original: m, upscale });

export function UpscaleCompare() {
  return (
    <Show when={shown()} keyed>
      {(s) => (
        <Loading>
          <Screen original={s.original} initialUpscale={s.upscale} onClose={() => setShown()} />
        </Loading>
      )}
    </Show>
  );
}
