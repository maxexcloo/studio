import { Portal } from "@solidjs/web";
import { GalleryHorizontal, Info, Maximize, X } from "lucide";
import { createSignal, onCleanup, Show } from "solid-js";

import { shown as variant } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { SHORTCUTS } from "../../lib/shortcuts";
import { saveSound, sound } from "../../lib/sound";
import { desktop } from "../../lib/viewport";
import type { Model } from "../../queries/models";
import { ActionButton } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { NoticeSlot } from "../../ui/notice-slot";
import { Sheet } from "../../ui/sheet";
import { VideoControls } from "../../ui/video-controls";
import type { useItemActions } from "../gallery/actions";
import { AudioPanel } from "./audio";
import { ViewerBar } from "./bar";
import { CompareSides } from "./compare";
import { Details } from "./details";
import { Heading, Position } from "./heading";
import { bars, trackBar } from "./layout";
import { MediaBox } from "./media-box";
import { loadState, zoomed, type zoomShortcuts } from "./slides";
import { Strip, STRIP_HEIGHT, useComparing } from "./strip";
import { Upscales } from "./upscales";
import { ZoomControls } from "./zoom";

export const PANEL = 384;
/**
 * The viewer's solid bars, which the media sits between: the header on top and, at the bottom, the
 * actions, with a video's controls and the strip floating above them. Details sits beside them on
 * desktop.
 */
export function ViewerChrome(props: {
  item: StoreMedia;
  list: StoreMedia[];
  /** The item's place in the list, such as "3 / 804". */
  position: string;
  models: Model[] | undefined;
  actions: ReturnType<typeof useItemActions>;
  video?: HTMLVideoElement;
  ui: boolean;
  /** The opening has ended, so Details and the strip may render. */
  opened: boolean;
  wide: boolean;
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
  // The bars mount hidden and fade in from the next frame, with the opening zoom, rather than
  // painting over the gallery before PhotoSwipe's own transitions start.
  const [shown, setShown] = createSignal(false, { ownedWrite: true });
  let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => setShown(true))));
  onCleanup(() => cancelAnimationFrame(frame));
  // A comparison always shows its sides.
  const stripShown = () => props.opened && (props.strip || comparing(it()));
  const load = () => (props.opened && loadState()?.id === it().id ? loadState() : undefined);
  return (
    <Portal>
      {/* A clip's stage stays between the bars' places in Full Screen too. */}
      <Show when={it().kind === "audio"}>
        <div
          data-theme="dark"
          data-preset={document.documentElement.dataset.preset}
          class="pointer-events-none fixed left-0 z-(--layer-screen) text-on-media"
          style={{
            top: `${bars().top}px`,
            bottom: `${bars().bottom}px`,
            right: props.wide ? `${PANEL}px` : 0,
          }}
        >
          <AudioPanel item={it()} models={props.models} video={props.video} />
        </div>
      </Show>
      {/* A comparison's sides take the media's place, in Full Screen too. */}
      <Show when={props.opened && comparing(it())}>
        <div
          data-theme="dark"
          data-preset={document.documentElement.dataset.preset}
          class="pointer-events-none fixed inset-y-0 left-0 z-(--layer-screen) text-on-media"
          style={{ right: props.wide ? `${PANEL}px` : 0 }}
        >
          <CompareSides item={it()} onPick={props.onPick} />
        </div>
      </Show>
      {/* Media still loading, or that failed, says so over its place, in Full Screen too. */}
      <Show when={comparing(it()) ? undefined : load()}>
        {(state) => (
          <div
            data-theme="dark"
            data-preset={document.documentElement.dataset.preset}
            class="pointer-events-none fixed left-0 z-(--layer-screen) grid place-items-center"
            style={{
              top: `${bars().top}px`,
              bottom: `${bars().bottom}px`,
              right: props.wide ? `${PANEL}px` : 0,
            }}
          >
            <Show
              when={state().retry}
              fallback={
                <LoadingState
                  compact
                  label="Loading Video"
                  class="rounded-xl bg-scrim px-4 text-on-media!"
                />
              }
            >
              <Empty
                compact
                class="pointer-events-auto flex-none rounded-xl bg-scrim"
                action={
                  <Button variant="secondary" onClick={() => state().retry?.()}>
                    Try Again
                  </Button>
                }
              >
                {it().kind === "video" ? "Couldn't load the video." : "Couldn't load the image."}
              </Empty>
            </Show>
          </div>
        )}
      </Show>
      {/* Dark, as the viewer is in either scheme. */}
      <div
        data-theme="dark"
        data-preset={document.documentElement.dataset.preset}
        inert={!props.ui || !shown()}
        class={[
          "pointer-events-none fixed inset-0 z-(--layer-screen) text-on-media transition-opacity duration-(--duration-fast)",
          { "opacity-0 [&_*]:pointer-events-none!": !props.ui || !shown() },
        ]}
      >
        {/* A video's controls sit on its picture, above the strip; a clip plays from its own stage,
            and a comparison's sides loop without them. */}
        <Show when={it().kind !== "audio" && !comparing(it()) && props.video} keyed>
          {(v) => (
            <MediaBox
              width={variant(it()).width}
              height={variant(it()).height}
              right={props.wide ? PANEL : 0}
              foot={stripShown() ? STRIP_HEIGHT : undefined}
            >
              <VideoControls
                video={v}
                muted={sound.muted}
                onMute={(muted) => {
                  saveSound({ muted });
                  // Sound on also plays a video autoplay held back.
                  if (!muted) void v.play().catch(() => {});
                }}
                keys={SHORTCUTS.Viewer.play.keys}
                skipKeys={{
                  back: SHORTCUTS.Viewer.back.keys,
                  forward: SHORTCUTS.Viewer.forward.keys,
                }}
                class="pointer-events-auto right-3 bottom-6"
              />
            </MediaBox>
          )}
        </Show>
        <header
          data-chrome
          ref={trackBar("top")}
          class="pointer-events-auto absolute inset-x-0 top-0 flex items-center gap-0.5 border-b border-border bg-background px-1 pt-[calc(env(safe-area-inset-top)+--spacing(1))] pb-1"
        >
          <NoticeSlot class="min-w-0 flex-1 px-3">
            <Heading item={it()} models={props.models} />
          </NoticeSlot>
          <Position item={it()} position={props.position} />
          {/* A phone's tap on the media is its Full Screen, so its header offers Thumbnails instead,
              out of the way while zoomed in; a comparison always shows its sides. */}
          <Show
            when={desktop()}
            fallback={
              <Show when={props.opened && !comparing(it()) && !zoomed()}>
                <Upscales item={it()} placement="bottom-end" />
                <ActionButton
                  label="Thumbnails"
                  keys={SHORTCUTS.Viewer.strip.keys}
                  on={props.strip}
                  class="aria-pressed:bg-on-media/15"
                  onClick={() => props.onStrip()}
                >
                  <Icon of={GalleryHorizontal} />
                </ActionButton>
              </Show>
            }
          >
            <ActionButton
              label="Full Screen"
              keys={SHORTCUTS.Viewer.alone.keys}
              onClick={() => props.onFullScreen()}
            >
              <Icon of={Maximize} />
            </ActionButton>
          </Show>
          <ActionButton
            label="Details"
            keys={SHORTCUTS.Viewer.details.keys}
            on={desktop() ? props.wide : undefined}
            class="aria-pressed:bg-on-media/15"
            onClick={() => props.onDetails()}
          >
            <Icon of={Info} />
          </ActionButton>
          {/* A phone swipes down or goes back instead. */}
          <Show when={desktop()}>
            <ActionButton label="Close" onClick={() => props.onClose()}>
              <Icon of={X} />
            </ActionButton>
          </Show>
        </header>
        <div
          data-chrome
          class="pointer-events-auto absolute inset-x-0 bottom-0 border-t border-border bg-background"
          style={{ right: props.wide ? `${PANEL}px` : 0 }}
        >
          {/* The strip floats over the media, above the bar. */}
          <div class="pointer-events-none absolute inset-x-0 bottom-full">
            <Show when={stripShown()}>
              <div class="flex justify-center p-2">
                <Strip list={props.list} item={it()} onPick={props.onPick} onRun={props.onRun} />
              </div>
            </Show>
          </div>
          <div
            // Its border sits outside it.
            ref={trackBar("bottom", 1)}
            class="flex flex-col items-center gap-2 pb-[env(safe-area-inset-bottom)]"
          >
            <Show when={props.retry}>
              {(retry) => (
                <Button variant="secondary" class="mt-2" onClick={() => retry()()}>
                  Try Again
                </Button>
              )}
            </Show>
            {/* The actions sit centred while both sides have room; desktop keeps Thumbnails at their left and Upscales and Zoom at their right. */}
            {/* Where the bar is too narrow for both, as beside the panel on a small screen, Zoom goes: keys and pinch still zoom. */}
            <div class="@container/bar w-full">
              <div class="flex w-full items-center px-1 py-1">
                <div class="flex min-w-0 flex-1 basis-0">
                  <Show when={desktop() && props.opened && !comparing(it())}>
                    <ActionButton
                      label="Thumbnails"
                      keys={SHORTCUTS.Viewer.strip.keys}
                      on={props.strip}
                      class="aria-pressed:bg-on-media/15"
                      onClick={() => props.onStrip()}
                    >
                      <Icon of={GalleryHorizontal} />
                    </ActionButton>
                  </Show>
                </div>
                <div class="flex min-w-0 justify-center">
                  <ViewerBar item={it()} actions={props.actions} onStar={() => props.onStar()} />
                </div>
                <div class="flex min-w-fit flex-1 basis-0 items-center justify-end">
                  <Show when={desktop() && !comparing(it())}>
                    <Upscales item={it()} placement="top-end" />
                    <Show when={it().kind === "image"}>
                      <div class="hidden @3xl/bar:contents">
                        <ZoomControls by={props.zoom} />
                      </div>
                    </Show>
                  </Show>
                </div>
              </div>
            </div>
          </div>
        </div>
        <Show when={props.wide}>
          <aside
            aria-label="Details"
            class="pointer-events-auto absolute right-0 bottom-0 animate-view-enter overflow-y-auto border-l border-border bg-background px-4 pt-4 pb-6 text-foreground"
            // Below the header, which spans the whole screen.
            style={{ width: `${PANEL}px`, top: `${bars().top}px` }}
          >
            <Show when={props.opened}>
              <Details item={it()} />
            </Show>
          </aside>
        </Show>
      </div>
    </Portal>
  );
}

/** A phone's Details sit outside the chrome's portal: a portal within it gets no delegated clicks. */
export function DetailsSheet(props: {
  item: StoreMedia;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Show when={!desktop()}>
      <Sheet open={props.open} onOpenChange={props.onOpenChange} title="Details">
        <Details item={props.item} />
      </Sheet>
    </Show>
  );
}
