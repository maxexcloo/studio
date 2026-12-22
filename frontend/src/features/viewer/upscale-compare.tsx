import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { createSignal, Loading } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";
import { ready } from "../../queries/client";
import { useItem, useUpscales } from "../../queries/media";
import { ActionButton } from "../../ui/action-bar";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { closeScreen, Screen } from "../../ui/screen";
import { Select } from "../../ui/select";
import { Split, zoomFit, zoomIn, zoomOut } from "../compare/split";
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
  const all = () => ready(upscales) ?? [];
  const media = (id: number, item: { data?: StoreMedia }) => (id ? item.data! : props.original);
  const label = (id: number, m: StoreMedia) => {
    const u = all().find((u) => u.id === id);
    return u ? names.name(u, all()) : `${id ? "Upscale" : "Original"} · ${m.width}×${m.height}`;
  };
  /** Every choice for one side, named as its side is below, leaving out the other's. */
  const options = (other: number) =>
    [
      { value: "0", label: label(0, props.original) },
      ...all().map((u) => ({ value: String(u.id), label: names.name(u, all()) })),
    ].filter((o) => o.value !== String(other));
  /** A side's label: its dropdown, sized to its choice, while there are several upscales. */
  const side = (
    name: string,
    id: () => number,
    set: (v: number) => void,
    other: () => number,
    item: { data?: StoreMedia },
  ): JSX.Element =>
    all().length > 1 ? (
      <Select
        label={name}
        class="max-w-full"
        value={String(id())}
        onChange={(v) => set(Number(v))}
        options={options(other())}
      />
    ) : (
      label(id(), media(id(), item))
    );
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
            left={media(left(), leftItem)}
            right={media(right(), rightItem)}
            leftLabel={side("Left Side", left, setLeft, right, leftItem)}
            rightLabel={side("Right Side", right, setRight, left, rightItem)}
          />
        </Loading>
      </div>
    </Screen>
  );
}
