import { X } from "lucide";
import { createSignal, Loading } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { useShortcuts } from "../../../lib/keys/shortcuts";
import { desktop } from "../../../lib/screen/viewport";
import { ready } from "../../../queries/client/client";
import { useItem } from "../../../queries/media/media";
import { ActionButton } from "../../../ui/bars/action-bar";
import { closeScreen, Screen } from "../../../ui/layers/screen";
import { LoadingState } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { useUpscaleNames } from "../../items/menus/upscales";
import { Split, zoomFit, zoomIn, zoomOut } from "../compare/compare-split";
import { useUpscales } from "../details/queries";

/** Compare Upscale's screen, loaded when it first opens. */
export default function UpscaleCompareScreen(props: {
  original: StoreMedia;
  initialUpscale: number;
  onClose: () => void;
}) {
  // A side is an upscale's id, or 0 for the original.
  const [left, setLeft] = createSignal(0);
  const [right, setRight] = createSignal(props.initialUpscale);
  const leftItem = useItem(left, () => left() > 0);
  const rightItem = useItem(right, () => right() > 0);
  const upscales = useUpscales(() => props.original.id);
  const names = useUpscaleNames();
  const all = () => ready(upscales) ?? [];
  const media = (id: number, item: { data?: StoreMedia }) => (id ? item.data! : props.original);
  // A phone's two sides have no room for a size beside the name, so it goes on the option's second line.
  const side = (id: number, name: string, size: string, full = `${name} · ${size}`) =>
    desktop()
      ? { value: String(id), label: full }
      : { value: String(id), label: name, description: size };
  const sized = (id: number, m: StoreMedia) =>
    side(id, id ? "Upscale" : "Original", `${m.width} × ${m.height}`);
  /** Every side, named as the upscale's own menu names it, ending with Original; the opened upscale by its size until the list lands. */
  const sides = () => [
    ...names.sorted(all()).map((u) => {
      const row = names.row(u);
      return side(u.id, row.label, row.description, names.name(u, all()));
    }),
    ...(all().some((u) => u.id === right()) || !right()
      ? []
      : [sized(right(), media(right(), rightItem))]),
    sized(0, props.original),
  ];
  // A screen takes every key, so the viewer beneath answers none.
  useShortcuts("Compare Upscale", [
    { ...SHORTCUTS["Compare Upscale"].zoomIn, run: zoomIn },
    { ...SHORTCUTS["Compare Upscale"].zoomOut, run: zoomOut },
    { ...SHORTCUTS["Compare Upscale"].fit, run: zoomFit },
  ]);
  return (
    <Screen
      label="Compare Upscale"
      onClose={props.onClose}
      class="inset-x-0! z-(--layer-overlay)! bg-shade! text-on-media!"
    >
      <div class="flex items-center gap-2 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
        <div class="min-w-0 flex-1 pl-2">
          <p class="truncate text-sm font-medium">Compare Upscale</p>
          <p class="truncate text-xs text-on-media/60">{props.original.title}</p>
        </div>
        <ActionButton label="Close" onClick={() => closeScreen(props.onClose)}>
          <Icon of={X} />
        </ActionButton>
      </div>
      <div class="min-h-0 flex-1 pb-[env(safe-area-inset-bottom)]">
        <Loading fallback={<LoadingState label="Loading Upscale" />}>
          <Split
            sides={sides()}
            left={String(left())}
            right={String(right())}
            onLeft={(v) => setLeft(Number(v))}
            onRight={(v) => setRight(Number(v))}
            leftItem={media(left(), leftItem)}
            rightItem={media(right(), rightItem)}
          />
        </Loading>
      </div>
    </Screen>
  );
}
