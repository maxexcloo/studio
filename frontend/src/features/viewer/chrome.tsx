import { GalleryHorizontal } from "lucide";
import { createSignal, onCleanup, Show } from "solid-js";

import { shown as variant } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { SHORTCUTS } from "../../lib/keys/shortcut-keys";
import { desktop } from "../../lib/screen/viewport";
import { compactDateTime } from "../../lib/values/format";
import type { Model } from "../../queries/models/models";
import { ActionButton } from "../../ui/bars/action-bar";
import { Button } from "../../ui/buttons/button";
import { Empty } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import type { useItemActions } from "../items/menus/actions";
import { ViewerBar } from "./bars/bar";
import { Heading } from "./bars/heading";
import { Strip, useComparing, useRunPosition } from "./bars/strip";
import { Upscales } from "./bars/upscales";
import { CompareSides } from "./compare/compare";
import { Details } from "./details/details";
import { AudioPanel } from "./stage/audio";
import { ViewerShell } from "./stage/shell";
import { loadState, sharpening, zoomed, type zoomShortcuts } from "./stage/slides";

/**
 * The viewer's solid bars, which the media sits between: the header on top and, at the bottom, the
 * actions, with a video's controls and the strip floating above them. Details sits beside them on
 * desktop and in a sheet on phones.
 */
export function ViewerChrome(props: {
  item: StoreMedia;
  list: StoreMedia[];
  /** What the item's comparison calls it, which stays on screen in Full Screen too. */
  side?: string;
  /** The item's place in the list, such as "3 / 804". */
  position: string;
  models: Model[] | undefined;
  actions: ReturnType<typeof useItemActions>;
  video?: HTMLVideoElement;
  ui: boolean;
  /** The opening has ended, so Details and the strip may render. */
  opened: boolean;
  wide: boolean;
  sheet: boolean;
  onSheet: (open: boolean) => void;
  strip: boolean;
  onStrip: () => void;
  zoom: ReturnType<typeof zoomShortcuts>;
  onFullScreen: () => void;
  onPick: (m: StoreMedia) => void;
  onRun: (j: StoreJob) => void;
  onStar: () => void;
  onDetails: () => void;
  onClose: () => void;
  /** Set at the last item when paging more in failed. */
  retry?: () => void;
}) {
  const it = () => props.item;
  const comparing = useComparing();
  const runPosition = useRunPosition(it);
  // The bars mount hidden and fade in from the next frame, with the opening zoom, rather than
  // painting over the gallery before PhotoSwipe's own transitions start.
  const [shown, setShown] = createSignal(false);
  let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => setShown(true))));
  onCleanup(() => cancelAnimationFrame(frame));
  // A comparison always shows its sides.
  const stripShown = () => props.opened && (props.strip || comparing(it()));
  const load = () => {
    if (comparing(it()) || !props.opened) return undefined;
    if (loadState()?.id === it().id) return loadState();
    if (sharpening() === it().id) return { id: it().id };
    return undefined;
  };
  const loadError = () => {
    if (!load()?.retry) return undefined;
    return () => (
      <Empty
        compact
        class="pointer-events-auto flex-none rounded-xl bg-scrim"
        action={
          <Button variant="secondary" onClick={() => load()?.retry?.()}>
            Try Again
          </Button>
        }
      >
        {it().kind === "video" ? "Couldn't load the video." : "Couldn't load the image."}
      </Empty>
    );
  };
  return (
    <ViewerShell
      ui={props.ui && shown()}
      panel={props.wide}
      heading={<Heading item={it()} models={props.models} side={props.side} />}
      name={props.opened ? props.side : undefined}
      threeLines
      position={runPosition() ?? props.position}
      time={compactDateTime(it().createdAt)}
      phoneHeaderTools={
        // A phone's tap on the media is its Full Screen, so its header offers Thumbnails instead,
        // out of the way while zoomed in; a comparison always shows its sides.
        <Show when={props.opened && !comparing(it()) && !zoomed()}>
          <Upscales item={it()} placement="bottom-end" />
          <ActionButton
            label="Thumbnails"
            keys={SHORTCUTS.Viewer.strip.keys}
            on={props.strip}
            onClick={() => props.onStrip()}
          >
            <Icon of={GalleryHorizontal} />
          </ActionButton>
        </Show>
      }
      onFullScreen={() => props.onFullScreen()}
      onDetails={() => props.onDetails()}
      onClose={() => props.onClose()}
      video={it().kind !== "audio" && !comparing(it()) ? props.video : undefined}
      videoSize={{ width: variant(it()).width, height: variant(it()).height }}
      stage={
        it().kind === "audio"
          ? () => <AudioPanel item={it()} models={props.models} video={props.video} />
          : undefined
      }
      fullStage={
        props.opened && comparing(it())
          ? () => <CompareSides item={it()} onPick={props.onPick} />
          : undefined
      }
      loading={!!load() && !load()!.retry}
      error={loadError()}
      strip={
        stripShown()
          ? () => <Strip list={props.list} item={it()} onPick={props.onPick} onRun={props.onRun} />
          : undefined
      }
      aboveBar={
        <Show when={props.retry}>
          {(retry) => (
            <Button variant="secondary" class="mt-2" onClick={() => retry()()}>
              Try Again
            </Button>
          )}
        </Show>
      }
      barStart={
        <Show when={desktop() && props.opened && !comparing(it())}>
          <ActionButton
            label="Thumbnails"
            keys={SHORTCUTS.Viewer.strip.keys}
            on={props.strip}
            onClick={() => props.onStrip()}
          >
            <Icon of={GalleryHorizontal} />
          </ActionButton>
        </Show>
      }
      bar={<ViewerBar item={it()} actions={props.actions} onStar={() => props.onStar()} />}
      barEnd={
        <Show when={desktop() && !comparing(it())}>
          <Upscales item={it()} placement="top-end" />
        </Show>
      }
      zoom={props.zoom}
      showZoom={!comparing(it()) && it().kind === "image"}
      details={() => <Details item={it()} />}
      detailsReady={props.opened}
      sheetOpen={props.sheet}
      onSheetOpenChange={(open) => props.onSheet(open)}
    />
  );
}
