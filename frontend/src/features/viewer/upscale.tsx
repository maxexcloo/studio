import { createSignal, lazy, Loading, Show } from "solid-js";

import type { StoreMedia, StoreUpscale } from "../../api/types.gen";
import { ago, dateTime } from "../../lib/format";
import { ready } from "../../queries/client";
import { useUpscalers } from "../../queries/edits";
import type { MenuItem } from "../../ui/menu";

const Screen = lazy(() => import("./upscale-compare"));

/**
 * Names each upscale by its upscaler and size, as "RealPLKSR · 4096×4096", with its time when
 * another shares that name, and lists them as menu rows A–Z by upscaler, newest first within one:
 * the upscaler, then its size and age on the line below.
 */
export function useUpscaleNames() {
  const upscalers = useUpscalers();
  const model = (u: StoreUpscale) =>
    ready(upscalers)?.find((e) => e.id === u.model)?.name || u.modelName || "Upscale";
  const size = (u: StoreUpscale) => `${u.width} × ${u.height}`;
  const base = (u: StoreUpscale) => `${model(u)} · ${size(u)}`;
  const name = (u: StoreUpscale, all: StoreUpscale[]) =>
    all.some((o) => o.id !== u.id && base(o) === base(u))
      ? `${base(u)} · ${dateTime(u.createdAt)}`
      : base(u);
  /** An upscale's row in a list of them, in a menu or a dropdown. */
  const row = (u: StoreUpscale) => ({
    label: model(u),
    description: `${size(u)} · ${ago(u.createdAt)}`,
  });
  const sorted = (all: StoreUpscale[]) =>
    [...all].sort((a, b) => model(a).localeCompare(model(b)) || b.createdAt - a.createdAt);
  const rows = (all: StoreUpscale[], pick: (id: number) => void, picked?: number): MenuItem[] =>
    sorted(all).map((u) => ({
      ...row(u),
      checked: picked === undefined ? undefined : u.id === picked,
      onSelect: () => pick(u.id),
    }));
  return { name, row, rows, sorted };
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
