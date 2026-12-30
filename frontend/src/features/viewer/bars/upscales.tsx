import { createEffect, createSignal, Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { desktop } from "../../../lib/screen/viewport";
import { Button } from "../../../ui/buttons/button";
import { Menu } from "../../../ui/menus/menu";
import { PREPARE_AFTER } from "../../items/menus/action-menus";
import { useUpscaleNames, useUpscaleVersions } from "../../items/menus/upscales";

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
            class="min-w-0 max-w-24 gap-1 px-2.5 text-sm hover:bg-current/10 md:h-12! md:max-w-44 [&_svg]:size-3.5!"
            tone="current"
          >
            <span class="truncate">{shown()}</span>
          </Button>
        )}
      />
    </Show>
  );
}
