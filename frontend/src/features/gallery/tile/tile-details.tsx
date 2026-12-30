import { Info } from "lucide";
import { createSignal, lazy, Loading, Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import type { Differs } from "./differences";

const DetailsSheet = lazy(() =>
  import("./details-sheet").then((m) => ({ default: m.DetailsSheet })),
);

/**
 * A phone tile's Details, opened from its menu: what the tile leaves off itself (its time, origin
 * and verdict) and every setting it differs in from its run. Its sheet loads when first opened.
 */
export function useTileDetails(differs: () => ReadonlyMap<number, Differs>) {
  const [open, setOpen] = createSignal(false);
  const [item, setItem] = createSignal<StoreMedia>();
  return {
    row: (m: StoreMedia): MenuItem => ({
      label: "Details",
      icon: <Icon of={Info} />,
      onSelect: () => {
        setItem(m);
        setOpen(true);
      },
    }),
    Sheet: () => (
      <Show when={item()}>
        {(m) => (
          <Loading>
            <DetailsSheet
              item={m()}
              parts={differs().get(m().id)?.parts}
              open={open()}
              onOpenChange={setOpen}
            />
          </Loading>
        )}
      </Show>
    ),
  };
}
