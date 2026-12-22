import { Maximize2, X } from "lucide";
import { createSignal, Loading, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";
import { ready } from "../../queries/client";
import { useItem, useUpscales } from "../../queries/media";
import { ActionButton } from "../../ui/action-bar";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { closeScreen, Screen } from "../../ui/screen";
import { Select } from "../../ui/select";
import { Split, zoomSplit } from "../compare/split";
import { useOpenViewer } from "./link";
import { useUpscaleNames } from "./upscale";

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
  const openViewer = useOpenViewer();
  const all = () => ready(upscales) ?? [];
  const media = (id: number, item: { data?: StoreMedia }) => (id ? item.data! : props.original);
  const label = (id: number, m: StoreMedia) => {
    const u = all().find((u) => u.id === id);
    return u ? names.name(u, all()) : `${id ? "Upscale" : "Original"} · ${m.width}×${m.height}`;
  };
  /** Every choice for one side, leaving out the other's. */
  const options = (other: number) =>
    [
      { value: "0", label: label(0, props.original) },
      ...all().map((u) => ({ value: String(u.id), label: names.name(u, all()) })),
    ].filter((o) => o.value !== String(other));
  // A screen takes every key, so the viewer beneath answers none.
  useShortcuts("Compare Upscale", [
    { ...SHORTCUTS.Compare.zoomIn, run: () => zoomSplit(1.5) },
    { ...SHORTCUTS.Compare.zoomOut, run: () => zoomSplit(1 / 1.5) },
    { ...SHORTCUTS.Compare.fit, run: () => zoomSplit(0) },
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
        <ActionButton
          label="View Upscale"
          onClick={() => {
            const m = props.original;
            props.onClose();
            openViewer({ id: right() || left(), kind: m.kind });
          }}
        >
          <Icon of={Maximize2} />
        </ActionButton>
        <ActionButton label="Close" onClick={() => closeScreen(props.onClose)}>
          <Icon of={X} />
        </ActionButton>
      </div>
      <Show when={all().length > 1}>
        <div class="flex justify-between gap-2 px-2 pb-2">
          <Select
            label="Left Side"
            class="min-w-0 flex-1 md:max-w-72"
            value={String(left())}
            onChange={(v) => setLeft(Number(v))}
            options={options(right())}
          />
          <Select
            label="Right Side"
            class="min-w-0 flex-1 md:max-w-72"
            value={String(right())}
            onChange={(v) => setRight(Number(v))}
            options={options(left())}
          />
        </div>
      </Show>
      <div class="min-h-0 flex-1 pb-[env(safe-area-inset-bottom)]">
        <Loading fallback={<LoadingState label="Loading Upscale" />}>
          <Split
            left={media(left(), leftItem)}
            right={media(right(), rightItem)}
            labels={
              all().length > 1
                ? undefined
                : [
                    label(left(), media(left(), leftItem)),
                    label(right(), media(right(), rightItem)),
                  ]
            }
          />
        </Loading>
      </div>
    </Screen>
  );
}
