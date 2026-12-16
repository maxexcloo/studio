import { Portal } from "@solidjs/web";
import { GalleryHorizontal, Info, Keyboard, X } from "lucide";
import { Show } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { modelName } from "../../queries/models";
import { ActionButton } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { NoticeSlot } from "../../ui/notice-slot";
import { Progress } from "../../ui/progress";
import { Sheet } from "../../ui/sheet";
import { VideoControls } from "../../ui/video-controls";
import type { useItemActions } from "../gallery/actions";
import { openShortcuts } from "../shell/sheets";
import { ViewerBar } from "./bar";
import { CompareSides } from "./compare";
import { Details, EditDetails } from "./details";
import { Heading } from "./heading";
import { setBars } from "./layout";
import { zoomed, type zoomShortcuts } from "./slides";
import { comparing, showResults, Strip } from "./strip";
import { sound, saveSound } from "./video";
import { ZoomControls } from "./zoom";

export const PANEL = 384;
const measure = (el: HTMLElement, edge: "top" | "bottom") =>
  // The bottom bar's border sits outside the part measured.
  setBars((b) => ({ ...b, [edge]: el.offsetHeight + (edge === "bottom" ? 1 : 0) }));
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
  onClose: () => void;
  onPick: (m: StoreMedia) => void;
  onRun: (j: StoreJob) => void;
  onStar: () => void;
  onDetails: () => void;
  /** Set at the last item when paging more in failed. */
  retry?: () => void;
}) {
  const it = () => props.item;
  return (
    <Portal>
      {/* Dark, as the viewer is in either scheme. */}
      <div
        data-theme="dark"
        data-preset={document.documentElement.dataset.preset}
        class={[
          "pointer-events-none fixed inset-0 z-(--layer-screen) text-on-media transition-opacity duration-(--duration-fast)",
          { "opacity-0 [&_*]:pointer-events-none!": !props.ui },
        ]}
      >
        <Show when={comparing(it())}>
          <div class="absolute inset-y-0 left-0" style={{ right: props.wide ? `${PANEL}px` : 0 }}>
            <CompareSides
              item={it()}
              onPick={(m) => {
                showResults();
                props.onPick(m);
              }}
            />
          </div>
        </Show>
        <header
          data-chrome
          ref={(el) => new ResizeObserver(() => measure(el, "top")).observe(el)}
          class="pointer-events-auto absolute inset-x-0 top-0 flex min-h-14 items-center gap-1 border-b border-border bg-background px-1 pt-[env(safe-area-inset-top)] md:px-2"
          style={{ right: props.wide ? `${PANEL}px` : 0 }}
        >
          <ActionButton label="Close" onClick={() => props.onClose()}>
            <Icon of={X} />
          </ActionButton>
          <NoticeSlot class="flex-1 px-2">
            <Show when={!props.wide}>
              <Heading item={it()} position={props.position} models={props.models} />
            </Show>
          </NoticeSlot>
          <div class="ml-auto flex">
            <Show when={desktop()}>
              <ActionButton label="Keyboard Shortcuts" onClick={openShortcuts}>
                <Icon of={Keyboard} />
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
          </div>
        </header>
        <div
          data-chrome
          class="pointer-events-auto absolute inset-x-0 bottom-0 border-t border-border bg-background"
          style={{ right: props.wide ? `${PANEL}px` : 0 }}
        >
          <Show when={props.video} keyed>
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
                class="mx-auto h-14 w-full max-w-xl px-1"
              />
            )}
          </Show>
          <div
            ref={(el) => new ResizeObserver(() => measure(el, "bottom")).observe(el)}
            class="flex flex-col items-center gap-2 pb-(--safe-bottom)"
          >
            <Show when={props.job}>
              {(j) => (
                <div class="w-full max-w-xl space-y-2 px-4 pt-3 text-sm">
                  <p class="font-medium">
                    {j().status === "failed"
                      ? "Run Failed"
                      : j().status === "queued"
                        ? `Run Again · Waiting, ${j().queuePosition || 1} in Line`
                        : `Running Again · ${Math.round(j().progress)}%`}
                  </p>
                  <Progress value={Math.round(j().progress)} label="Run Again" />
                </div>
              )}
            </Show>
            <Show when={props.retry}>
              {(retry) => (
                <Button variant="secondary" class="mt-2" onClick={() => retry()()}>
                  Retry Loading
                </Button>
              )}
            </Show>
            {/* A comparison always shows its sides. */}
            <Show when={props.opened && (props.strip || comparing(it()))}>
              <div class="flex w-full justify-center px-2 pt-2">
                <Strip list={props.list} item={it()} onPick={props.onPick} onRun={props.onRun} />
              </div>
            </Show>
            {/* The actions sit centred between Thumbnails and, on desktop, Zoom. */}
            <div class="flex w-full items-center px-1">
              {/* Phones keep it out of the way while zoomed in. */}
              <Show
                when={props.opened && !comparing(it()) && (desktop() || !zoomed())}
                fallback={<span />}
              >
                <ActionButton
                  label="Thumbnails"
                  on={props.strip}
                  class="aria-pressed:bg-on-media/15"
                  onClick={() => props.onStrip()}
                >
                  <Icon of={GalleryHorizontal} />
                </ActionButton>
              </Show>
              {/* The actions' own width decides whether they show by name. */}
              <div class="@container flex min-w-0 flex-1 justify-center">
                <ViewerBar item={it()} actions={props.actions} onStar={() => props.onStar()} />
              </div>
              <Show when={desktop() && it().kind === "image"}>
                <ZoomControls by={props.zoom} />
              </Show>
            </div>
          </div>
        </div>
        <Show when={props.wide}>
          <aside
            aria-label="Details"
            class="pointer-events-auto absolute inset-y-0 right-0 flex flex-col border-l border-border bg-background text-foreground"
            style={{ width: `${PANEL}px` }}
          >
            <Show when={props.opened}>
              <div class="flex shrink-0 items-center gap-1 pt-2 pr-2 pl-1">
                <Heading item={it()} position={props.position} models={props.models} panel />
                <EditDetails item={it()} />
              </div>
              <div class="min-h-0 overflow-y-auto px-4 pt-2 pb-6">
                <Details item={it()} />
              </div>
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
