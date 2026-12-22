import { Layers, Maximize2, X } from "lucide";
import { createSignal, Loading, Show } from "solid-js";

import type { StoreMedia, StoreUpscale } from "../../api/types.gen";
import { ago, dateTime } from "../../lib/format";
import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";
import { ready } from "../../queries/client";
import { useUpscalers } from "../../queries/edits";
import { useItem, useUpscales } from "../../queries/media";
import { ActionButton } from "../../ui/action-bar";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { closeScreen, Screen } from "../../ui/screen";
import { Split, zoomSplit } from "../compare/split";
import { useOpenViewer } from "./link";

/**
 * Names each upscale by its upscaler and size, as "RealPLKSR · 4096×4096", with its time when
 * another shares that name, and lists them as menu rows newest first, told apart by their age.
 */
export function useUpscaleNames() {
  const upscalers = useUpscalers();
  const base = (u: StoreUpscale) =>
    `${ready(upscalers)?.find((e) => e.id === u.model)?.name || u.modelName || "Upscale"} · ${u.width}×${u.height}`;
  const name = (u: StoreUpscale, all: StoreUpscale[]) =>
    all.some((o) => o.id !== u.id && base(o) === base(u))
      ? `${base(u)} · ${dateTime(u.createdAt)}`
      : base(u);
  const rows = (all: StoreUpscale[], pick: (id: number) => void, picked?: number): MenuItem[] =>
    all.map((u) => ({
      label: base(u),
      hint: ago(u.createdAt),
      checked: picked === undefined ? undefined : u.id === picked,
      onSelect: () => pick(u.id),
    }));
  return { name, rows };
}

const [shown, setShown] = createSignal<{ original: StoreMedia; upscale: number }>();
/** Compare Upscale: the original and one of its upscales under one divider, the latest unless `upscale` picks another. */
export const openUpscaleCompare = (m: StoreMedia, upscale = m.upscaleId!) =>
  setShown({ original: m, upscale });

export function UpscaleCompare() {
  return (
    <Show when={shown()} keyed>
      {(s) => <Overlay original={s.original} initialUpscale={s.upscale} />}
    </Show>
  );
}

function Overlay(props: { original: StoreMedia; initialUpscale: number }) {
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
      onClose={() => setShown()}
      class="inset-x-0! z-(--layer-overlay)! bg-shade! text-on-media!"
    >
      <div class="flex items-center gap-2 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
        <ActionButton label="Close" onClick={() => closeScreen(() => setShown())}>
          <Icon of={X} />
        </ActionButton>
        <div class="min-w-0 flex-1">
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
            setShown();
            openViewer({ id: picked(), kind: m.kind });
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
