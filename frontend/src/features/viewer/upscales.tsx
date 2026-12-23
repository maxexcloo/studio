import { Columns2 } from "lucide";
import { createEffect, createSignal, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { fetchUpscales, useCachedUpscales, useShowUpscale } from "../../queries/media";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { PREPARE_AFTER } from "../gallery/action-menus";
import { openUpscaleCompare, useUpscaleNames } from "./upscale";

/** The upscale each item last showed this session, which U shows again. */
const lastShown = new Map<number, number>();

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
    // The upscales A–Z, then the original after a divider; a section heading heads the first row.
    const [first, ...rest] = names.rows(list, (id) => pick(m, id), m.upscaleId ?? 0);
    const { hint, ...head } = original ?? {};
    return [
      { ...head, ...first! },
      ...rest,
      { hint, label: "Original", divider: true, checked: !m.upscaleId, onSelect: () => pick(m) },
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

/** The viewer's Upscales dropdown, there once the item has upscales and named for the version shown. */
export function Upscales(props: { item: StoreMedia; placement: "top-end" | "bottom-end" }) {
  const versions = useUpscaleVersions(),
    names = useUpscaleNames();
  const shown = () => {
    if (!props.item.upscaleId) return "Original";
    const u = versions.all(props.item).find((x) => x.id === props.item.upscaleId);
    return u ? names.row(u).label : "Upscale";
  };
  // An item showing its original is asked about once it has shown for a moment, so paging past
  // one asks nothing.
  const [settled, setSettled] = createSignal<number>();
  createEffect(
    () => props.item.id,
    (id) => {
      const t = setTimeout(() => setSettled(id), PREPARE_AFTER);
      return () => clearTimeout(t);
    },
  );
  const has = () =>
    !!props.item.upscaleId ||
    (props.item.kind !== "audio" &&
      settled() === props.item.id &&
      versions.all(props.item).length > 0);
  return (
    <Show when={has()}>
      <Menu
        label="Upscales"
        placement={props.placement}
        items={() => [...versions.rows(props.item), versions.compare(props.item)]}
        trigger={(trigger) => (
          <Button
            {...trigger}
            data-upscales
            variant="ghost"
            size={desktop() ? "md" : "sm"}
            menu
            aria-label={`Upscales: ${shown()}`}
            title="Upscales"
            class="max-w-28 gap-1 md:max-w-44 px-2.5 text-sm text-current hover:bg-current/10 md:h-12! [&_svg]:size-3.5!"
          >
            <span class="truncate">{shown()}</span>
          </Button>
        )}
      />
    </Show>
  );
}
