import { Columns2 } from "lucide";
import { createSignal } from "solid-js";

import type { StoreMedia, StoreUpscale } from "../../../api/types.gen";
import { onAccountReset } from "../../../lib/saved/account-reset";
import { ago, dateTime } from "../../../lib/values/format";
import { ready } from "../../../queries/client/client";
import { fetchUpscales, useCachedUpscales, useShowUpscale } from "../../../queries/media/media";
import { useUpscalers } from "../../../queries/models/models";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";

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

export const [comparingUpscale, setComparingUpscale] = createSignal<{
  original: StoreMedia;
  upscale: number;
}>();
/** Compare Upscale: the original and one of its upscales under one divider, the latest unless `upscale` picks another. */
const openUpscaleCompare = (m: StoreMedia, upscale = m.upscaleId!) =>
  setComparingUpscale({ original: m, upscale });

/** The upscale each item last showed this session, which U shows again. */
const lastShown = new Map<number, number>();
onAccountReset(() => lastShown.clear());

/**
 * An item's versions, one definition for the Upscale menu's Show rows and the viewer's Upscales
 * menu: each upscale A–Z, then the original, the one shown ticked, and Compare on the one shown, else
 * the latest. Picking one shows it in the item's place.
 */
export function useUpscaleVersions() {
  const upscalesOf = useCachedUpscales(),
    names = useUpscaleNames(),
    show = useShowUpscale();
  const all = (m: StoreMedia) => upscalesOf(m.id) ?? [];
  const pick = (m: StoreMedia, upscaleId?: number) => {
    const last = upscaleId ?? m.upscaleId;
    if (last) lastShown.set(m.id, last);
    show.mutate({ id: m.id, upscaleId });
  };
  /** None for an item without upscales; `original` adds to the Original row. */
  const rows = (m: StoreMedia, original?: Partial<MenuItem>): MenuItem[] => {
    const list = all(m);
    if (!list.length) return [];
    // The upscales A–Z, then the original; a section heading heads the first row.
    const [first, ...rest] = names.rows(list, (id) => pick(m, id), m.upscaleId ?? 0);
    const { hint, ...head } = original ?? {};
    return [
      { ...head, ...first! },
      ...rest,
      { hint, label: "Original", checked: !m.upscaleId, onSelect: () => pick(m) },
    ];
  };
  const compare = (m: StoreMedia): MenuItem => {
    const list = all(m);
    const u = list.find((x) => x.id === m.upscaleId) ?? list[0];
    return {
      divider: true,
      label: "Compare",
      icon: <Icon of={Columns2} />,
      disabled: !u,
      onSelect: () => openUpscaleCompare(m, u!.id),
    };
  };
  /**
   * Shows the original in place of an upscale, else the upscale last shown this session or the
   * newest; resolves false for an item with none.
   */
  const flip = async (m: StoreMedia) => {
    if (m.upscaleId) return (pick(m), true);
    const list = await fetchUpscales(m.id);
    const u = list.find((x) => x.id === lastShown.get(m.id)) ?? list[0];
    if (u) pick(m, u.id);
    return !!u;
  };
  return { all, rows, compare, flip };
}
