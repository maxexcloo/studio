import { Portal } from "@solidjs/web";
import { X } from "lucide";
import { createSignal, Loading, Show } from "solid-js";

import type { Media } from "../../api/media";
import { useShortcuts } from "../../lib/shortcuts";
import { useItem } from "../../queries/media";
import { ActionButton } from "../../ui/action-bar";
import { Loading as Busy } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Split } from "../compare/split";

const [original, setOriginal] = createSignal<Media>();
/** Compare Upscale: the original and its upscale under one divider. */
export const openUpscaleCompare = (m: Media) => setOriginal(m);

export function UpscaleCompare() {
  return <Show when={original()}>{(m) => <Overlay original={m()} />}</Show>;
}

function Overlay(props: { original: Media }) {
  const upscale = useItem(() => props.original.upscaleId!);
  useShortcuts("Compare Upscale", [{ keys: "Escape", label: "Close", run: () => setOriginal() }]);
  return (
    <Portal>
      <div
        role="dialog"
        aria-label="Compare Upscale"
        class="fixed inset-0 z-[60] flex flex-col bg-black text-white"
      >
        <div class="flex items-center gap-2 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
          <ActionButton label="Close" onClick={() => setOriginal()}>
            <Icon of={X} />
          </ActionButton>
          <div class="min-w-0">
            <p class="truncate text-sm font-medium">Compare Upscale</p>
            <p class="truncate text-xs text-white/60">{props.original.title}</p>
          </div>
        </div>
        <div class="min-h-0 flex-1 pb-[env(safe-area-inset-bottom)]">
          <Loading fallback={<Busy label="Loading Upscale" />}>
            <Split
              left={props.original}
              right={upscale.data!}
              leftLabel={`Original · ${props.original.width}×${props.original.height}`}
              rightLabel={`Upscale · ${upscale.data!.width}×${upscale.data!.height}`}
            />
          </Loading>
        </div>
      </div>
    </Portal>
  );
}
