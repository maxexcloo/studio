import { Portal } from "@solidjs/web";
import { GalleryHorizontal, Info, Maximize, X } from "lucide";
import { createSignal, onCleanup, Show } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { saveSound, sound } from "../../lib/sound";
import { desktop, wide } from "../../lib/viewport";
import { usePreviews } from "../../queries/jobs";
import { modelName } from "../../queries/models";
import { ActionButton } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { GeneratingPreview } from "../../ui/generating-preview";
import { Icon } from "../../ui/icon";
import { NoticeSlot } from "../../ui/notice-slot";
import { Progress } from "../../ui/progress";
import { Sheet } from "../../ui/sheet";
import { VideoControls } from "../../ui/video-controls";
import type { useItemActions } from "../gallery/actions";
import { AudioPanel } from "./audio";
import { ViewerBar } from "./bar";
import { CompareSides } from "./compare";
import { Details, EditDetails } from "./details";
import { Heading, Position } from "./heading";
import { bars, trackBar, VIDEO_CONTROLS } from "./layout";
import { loadState, zoomed, type zoomShortcuts } from "./slides";
import { comparing, Strip } from "./strip";
import { Upscales } from "./upscales";
import { ZoomControls } from "./zoom";

export const PANEL = 384;
/**
 * The viewer's solid bars, which the media sits between: the header on top and, at the bottom, a
 * video's controls, run progress, the strip and the actions. Details sits beside them on desktop.
 */
export function ViewerChrome(props: {
  item: StoreMedia;
  list: StoreMedia[];
  /** The item's place in the list, such as "3 / 804". */
  position: string;
  models: Parameters<typeof modelName>[0];
  actions: ReturnType<typeof useItemActions>;
  job?: StoreJob;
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
  const roomyBar = () => desktop() && (wide() || !props.wide);
  // The bars mount hidden and fade in from the next frame, with the opening zoom, rather than
  // painting over the gallery before PhotoSwipe's own transitions start.
  const [shown, setShown] = createSignal(false, { ownedWrite: true });
  let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => setShown(true))));
  onCleanup(() => cancelAnimationFrame(frame));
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
      {/* Media still loading, or that failed, says so over its place, in Full Screen too. */}
      <Show when={load()}>
        {(state) => (
          <div
            data-theme="dark"
            data-preset={document.documentElement.dataset.preset}
            class="pointer-events-none fixed left-0 z-(--layer-screen) grid place-items-center"
            style={{
              top: `${bars().top}px`,
              bottom: `${bars().bottom + (it().kind === "video" ? VIDEO_CONTROLS : 0)}px`,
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
                title={it().kind === "video" ? "Couldn't Load Video" : "Couldn't Load Image"}
                action={
                  <Button variant="secondary" onClick={() => state().retry?.()}>
                    Try Again
                  </Button>
                }
              />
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
        <Show when={comparing(it())}>
          <div class="absolute inset-y-0 left-0" style={{ right: props.wide ? `${PANEL}px` : 0 }}>
            <CompareSides item={it()} onPick={props.onPick} />
          </div>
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
                  on={props.strip}
                  class="aria-pressed:bg-on-media/15"
                  onClick={() => props.onStrip()}
                >
                  <Icon of={GalleryHorizontal} />
                </ActionButton>
              </Show>
            }
          >
            <ActionButton label="Full Screen" onClick={() => props.onFullScreen()}>
              <Icon of={Maximize} />
            </ActionButton>
          </Show>
          <ActionButton
            label="Details"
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
          {/* A clip plays from its own stage. */}
          <Show when={it().kind !== "audio" && props.video} keyed>
            {(v) => (
              <VideoControls
                video={v}
                muted={sound.muted}
                onMute={(muted) => {
                  saveSound({ muted });
                  // Sound on also plays a video autoplay held back.
                  if (!muted) void v.play().catch(() => {});
                }}
                seek
                class="mx-auto h-[48px] w-full max-w-xl px-1"
              />
            )}
          </Show>
          <div
            // Its border sits outside it.
            ref={trackBar("bottom", 1)}
            class="flex flex-col items-center gap-2 pb-[env(safe-area-inset-bottom)]"
          >
            <Show when={props.job}>
              {(j) => {
                const labels = () => {
                  const job = j();
                  if (job.kind === "upscale")
                    return { noun: "Upscale", active: "Upscaling", failed: "Upscale Failed" };
                  if (job.action === "animate")
                    return { noun: "Animate", active: "Animating", failed: "Animation Failed" };
                  if (job.action === "edit")
                    return { noun: "Edit", active: "Editing", failed: "Edit Failed" };
                  return { noun: "Run Again", active: "Running Again", failed: "Run Failed" };
                };
                // Image runs send partials as they go; videos and upscales send none.
                const previews = usePreviews(() => j().id);
                return (
                  <div class="flex w-full max-w-xl items-center gap-3 px-4 pt-3 text-sm">
                    {/* As tall as the label and bar beside it, so the bar keeps its height. */}
                    <Show when={j().status === "running" && previews()[0]}>
                      {(src) => (
                        <span class="relative size-9 shrink-0 overflow-hidden rounded-sm">
                          <GeneratingPreview src={src()} />
                        </span>
                      )}
                    </Show>
                    <div class="min-w-0 flex-1 space-y-2">
                      <p class="font-medium">
                        {j().status === "failed"
                          ? labels().failed
                          : j().status === "cancelled"
                            ? `${labels().noun} · Stopped`
                            : j().status === "queued"
                              ? j().queuePosition > 0
                                ? `${labels().noun} · Waiting, ${j().queuePosition} in Line`
                                : `${labels().noun} · Waiting`
                              : `${labels().active} · ${Math.round(j().progress)}%`}
                      </p>
                      <Show when={j().status !== "failed"}>
                        <Progress value={Math.round(j().progress)} label={labels().noun} />
                      </Show>
                    </div>
                  </div>
                );
              }}
            </Show>
            <Show when={props.retry}>
              {(retry) => (
                <Button variant="secondary" class="mt-2" onClick={() => retry()()}>
                  Try Again
                </Button>
              )}
            </Show>
            {/* A comparison always shows its sides. */}
            <Show when={props.opened && (props.strip || comparing(it()))}>
              <div class="flex w-full justify-center px-2 pt-2">
                <Strip list={props.list} item={it()} onPick={props.onPick} onRun={props.onRun} />
              </div>
            </Show>
            {/* The actions sit centred; desktop keeps Thumbnails at their left and Upscales and Zoom at their right. */}
            {/* Beside the panel on a tablet the media is too narrow for both: Zoom goes, keys and pinch still zoom. */}
            <div
              class={[
                "relative flex w-full py-1",
                desktop() ? (roomyBar() ? "px-42 has-[[data-upscales]]:px-54" : "px-14") : "px-1",
              ]}
            >
              <Show when={desktop() && props.opened && !comparing(it())}>
                <div class="absolute inset-y-0 left-1 flex items-center">
                  <ActionButton
                    label="Thumbnails"
                    on={props.strip}
                    class="aria-pressed:bg-on-media/15"
                    onClick={() => props.onStrip()}
                  >
                    <Icon of={GalleryHorizontal} />
                  </ActionButton>
                </div>
              </Show>
              {/* The actions' own width decides whether they show by name. */}
              <div class="@container flex min-w-0 flex-1 justify-center">
                <ViewerBar item={it()} actions={props.actions} onStar={() => props.onStar()} />
              </div>
              <Show when={desktop() && !comparing(it())}>
                <div class="absolute inset-y-0 right-1 flex items-center">
                  <Upscales item={it()} placement="top-end" />
                  <Show when={roomyBar() && it().kind === "image"}>
                    <ZoomControls by={props.zoom} />
                  </Show>
                </div>
              </Show>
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
              <div class="-mt-2 -mr-2 flex justify-end">
                <EditDetails item={it()} />
              </div>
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
      <Sheet
        open={props.open}
        onOpenChange={props.onOpenChange}
        title="Details"
        actions={<EditDetails item={props.item} />}
      >
        <Details item={props.item} />
      </Sheet>
    </Show>
  );
}
