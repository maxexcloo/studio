import { Layers, Maximize2, X } from "lucide";
import { createSignal, Loading, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";
import { ready } from "../../queries/client";
import { useItem, useUpscales } from "../../queries/media";
import { ActionButton } from "../../ui/action-bar";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { closeScreen, Screen } from "../../ui/screen";
import { Split, zoomSplit } from "../compare/split";
import { useOpenViewer } from "./link";
import { useUpscaleNames } from "./upscale";

/** Compare Upscale's screen, loaded when it first opens. */
export default function UpscaleCompareScreen(props: {
  original: StoreMedia;
  initialUpscale: number;
  onClose: () => void;
}) {
  const [picked, setPicked] = createSignal(props.initialUpscale);
  const upscale = useItem(picked);
  const upscales = useUpscales(() => props.original.id);
  const names = useUpscaleNames();
  const openViewer = useOpenViewer();
  const all = () => ready(upscales) ?? [];
  const current = () => all().find((u) => u.id === picked());
  // A screen takes every key, so the viewer beneath answers none.
  useShortcuts("Compare Upscale", [
    { ...SHORTCUTS.Viewer.zoomIn, run: () => zoomSplit(1.5) },
    { ...SHORTCUTS.Viewer.zoomOut, run: () => zoomSplit(1 / 1.5) },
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
        <Show when={all().length > 1}>
          <Menu
            label="Upscales"
            placement="bottom-end"
            trigger={(trigger) => (
              <ActionButton label="Choose Upscale" {...trigger}>
                <Icon of={Layers} />
              </ActionButton>
            )}
            items={() => names.rows(all(), setPicked, picked())}
          />
        </Show>
        <ActionButton
          label="View Upscale"
          onClick={() => {
            const m = props.original;
            props.onClose();
            openViewer({ id: picked(), kind: m.kind });
          }}
        >
          <Icon of={Maximize2} />
        </ActionButton>
        <ActionButton label="Close" onClick={() => closeScreen(props.onClose)}>
          <Icon of={X} />
        </ActionButton>
      </div>
      <div class="min-h-0 flex-1 pb-[env(safe-area-inset-bottom)]">
        <Loading fallback={<LoadingState label="Loading Upscale" />}>
          <Split
            left={props.original}
            right={upscale.data!}
            leftLabel={`Original · ${props.original.width}×${props.original.height}`}
            rightLabel={
              current()
                ? names.name(current()!, all())
                : `Upscale · ${upscale.data!.width}×${upscale.data!.height}`
            }
          />
        </Loading>
      </div>
    </Screen>
  );
}
