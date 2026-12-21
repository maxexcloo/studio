import { Maximize2, X } from "lucide";
import { createSignal, Loading, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { useItem } from "../../queries/media";
import { ActionButton } from "../../ui/action-bar";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { closeScreen, Screen } from "../../ui/screen";
import { Split } from "../compare/split";
import { useOpenViewer } from "./link";

const [original, setOriginal] = createSignal<StoreMedia>();
/** Compare Upscale: the original and its upscale under one divider, with the upscale a tap away on its own. */
export const openUpscaleCompare = (m: StoreMedia) => setOriginal(m);

export function UpscaleCompare() {
  return <Show when={original()}>{(m) => <Overlay original={m()} />}</Show>;
}

function Overlay(props: { original: StoreMedia }) {
  const upscale = useItem(() => props.original.upscaleId!);
  const openViewer = useOpenViewer();
  return (
    <Screen
      label="Compare Upscale"
      onClose={() => setOriginal()}
      class="inset-x-0! z-(--layer-overlay)! bg-shade! text-on-media!"
    >
      <div class="flex items-center gap-2 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
        <ActionButton label="Close" onClick={() => closeScreen(() => setOriginal())}>
          <Icon of={X} />
        </ActionButton>
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium">Compare Upscale</p>
          <p class="truncate text-xs text-on-media/60">{props.original.title}</p>
        </div>
        <ActionButton
          label="View Upscale"
          onClick={() => {
            const m = props.original;
            setOriginal();
            openViewer({ id: m.upscaleId!, kind: m.kind });
          }}
        >
          <Icon of={Maximize2} />
        </ActionButton>
      </div>
      <div class="min-h-0 flex-1 pb-[env(safe-area-inset-bottom)]">
        <Loading fallback={<LoadingState label="Loading Upscale" />}>
          <Split
            left={props.original}
            right={upscale.data!}
            leftLabel={`Original · ${props.original.width}×${props.original.height}`}
            rightLabel={`Upscale · ${upscale.data!.width}×${upscale.data!.height}`}
          />
        </Loading>
      </div>
    </Screen>
  );
}
