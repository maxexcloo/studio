import { type JSX, Portal } from "@solidjs/web";
import { Info, Maximize, X } from "lucide";
import type PhotoSwipe from "photoswipe";
import { createEffect, Show } from "solid-js";

import { STRIP_HEIGHT } from "../../../app/viewer/strip-row";
import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { saveSound, sound } from "../../../lib/playback/sound";
import { desktop } from "../../../lib/screen/viewport";
import { ActionButton } from "../../../ui/bars/action-bar";
import { Sheet } from "../../../ui/layers/sheet";
import { Icon } from "../../../ui/marks/icon";
import { LoadingSign } from "../../../ui/marks/loading-sign";
import { VideoControls } from "../../../ui/media/video-controls";
import { NoticeSlot } from "../../../ui/notices/notice-slot";
import { bars, trackBar } from "./layout";
import type { zoomShortcuts } from "./slides";
import { ZoomControls } from "./zoom";

export const PANEL = 384;

/** Keeps PhotoSwipe's Next arrow clear of the open desktop Details panel. */
export function placeArrow(viewer: PhotoSwipe | undefined, panel: boolean) {
  const next = viewer?.element?.querySelector<HTMLElement>(".pswp__button--arrow--next");
  if (next) next.style.right = panel ? `${PANEL}px` : "";
}

/** Keeps PhotoSwipe's UI visibility class, slide sizing and Next arrow in sync with chrome state. */
export function useViewerLayout(
  pswp: () => PhotoSwipe | undefined,
  panel: () => boolean,
  ui: () => boolean,
) {
  createEffect(ui, (on) => void pswp()?.element?.classList.toggle("pswp--ui-visible", on));
  createEffect(
    () => [panel(), desktop() && ui(), bars()] as const,
    ([on]) => {
      const viewer = pswp();
      if (viewer?.opener.isOpen) viewer.updateSize(true);
      placeArrow(viewer, on);
    },
  );
}

/**
 * Shared dark chrome over PhotoSwipe for both Studio's viewer and Browse's `ExternalViewer`:
 * top header with `NoticeSlot`, counter over the time made, and Full Screen / Details / Close
 * controls; bottom action bar with optional floating thumbnail strip and `ZoomControls`; `MediaBox`
 * video controls; Full Screen stage and loading overlays; and Details beside the media on desktop
 * or in a `Sheet`.
 */
export function ViewerShell(props: {
  ui: boolean;
  panel: boolean;
  detailsSide?: boolean;
  layer?: string;
  topLayer?: boolean;
  heading: JSX.Element;
  /** Names the media while the bars are hidden, as a comparison's sides are told apart by name. */
  name?: string;
  /** Keeps the header three lines tall, so the media stays put between items with fewer. */
  threeLines?: boolean;
  position?: string;
  /** When the item was made, under its position, or alone in its place for a single item. */
  time?: string;
  phoneHeaderTools?: JSX.Element;
  onFullScreen: () => void;
  onDetails?: () => void;
  onClose: () => void;
  video?: HTMLVideoElement;
  videoSize?: { width: number; height: number };
  stage?: () => JSX.Element;
  fullStage?: () => JSX.Element;
  loading?: boolean;
  error?: () => JSX.Element;
  strip?: () => JSX.Element;
  hideBar?: boolean;
  aboveBar?: JSX.Element;
  barStart?: JSX.Element;
  bar?: JSX.Element;
  barEnd?: JSX.Element;
  zoom?: ReturnType<typeof zoomShortcuts>;
  showZoom?: boolean;
  zoomAt?: "3xl" | "5xl";
  details?: () => JSX.Element;
  detailsReady?: boolean;
  detailActions?: () => JSX.Element;
  sheetOpen?: boolean;
  onSheetOpenChange?: (open: boolean) => void;
}) {
  const layer = () => props.layer ?? "var(--layer-screen)";
  const detailsSide = () => props.detailsSide ?? desktop();
  const topLayer = () => (props.topLayer ? "" : undefined);
  const preset = () => document.documentElement.dataset.preset;
  const position = () => (props.position === "1 / 1" ? undefined : props.position);
  const mediaRight = () => (props.panel ? `${PANEL}px` : "0px");
  const mediaBoxStyle = () => ({
    top: `${bars().top}px`,
    bottom: `${bars().bottom}px`,
    right: mediaRight(),
    "z-index": layer(),
  });
  return (
    <>
      <Portal>
        {/* An audio stage stays between the bars' places in Full Screen too. */}
        <Show when={props.stage}>
          {(render) => (
            <div
              data-theme="dark"
              data-preset={preset()}
              data-viewer
              data-kb-top-layer={topLayer()}
              class="pointer-events-none fixed left-0 text-on-media"
              style={mediaBoxStyle()}
            >
              {render()()}
            </div>
          )}
        </Show>
        {/* Full-height stage (such as a comparison's sides), in Full Screen too. */}
        <Show when={props.fullStage}>
          {(render) => (
            <div
              data-theme="dark"
              data-preset={preset()}
              data-viewer
              data-kb-top-layer={topLayer()}
              class="pointer-events-none fixed inset-y-0 left-0 text-on-media"
              style={{ right: mediaRight(), "z-index": layer() }}
            >
              {render()()}
            </div>
          )}
        </Show>
        {/* Media still loading says so quietly in its place's corner, and media that failed in its middle, in Full Screen too. */}
        <Show when={props.error || props.loading}>
          <div
            data-theme="dark"
            data-preset={preset()}
            data-kb-top-layer={topLayer()}
            class="pointer-events-none fixed left-0 grid place-items-center"
            style={mediaBoxStyle()}
          >
            <Show when={props.error} fallback={<LoadingSign class="top-3 right-3" />}>
              {(render) => render()()}
            </Show>
          </div>
        </Show>
        {/* In the header's place, which a phone's media leaves free. */}
        <Show when={!props.ui && props.name}>
          {(name) => (
            <div
              data-theme="dark"
              data-preset={preset()}
              data-viewer
              data-kb-top-layer={topLayer()}
              class="pointer-events-none fixed top-0 left-0 flex justify-center px-3 pt-[calc(env(safe-area-inset-top)+--spacing(2))] text-on-media"
              style={{ right: mediaRight(), "z-index": layer() }}
            >
              <span class="min-w-0 truncate rounded-full bg-scrim px-3 py-1 text-sm font-medium">
                {name()}
              </span>
            </div>
          )}
        </Show>
        {/* Dark, as the viewer is in either scheme. */}
        <div
          data-theme="dark"
          data-preset={preset()}
          // Its bars belong to the viewer's layer, for what closes on a press outside itself.
          data-viewer
          data-kb-top-layer={topLayer()}
          class={[
            // Hidden once faded, which also takes it from the keyboard and screen readers. Not `inert`,
            // which restyles everything in it.
            "pointer-events-none fixed inset-0 text-on-media transition-[opacity,visibility] duration-(--duration-fast)",
            { "invisible opacity-0 [&_*]:pointer-events-none!": !props.ui },
          ]}
          style={{ "z-index": layer() }}
        >
          {/* A video's controls sit on its picture, above the strip. */}
          <Show when={props.video} keyed>
            {(v) => (
              <MediaBox
                width={props.videoSize?.width ?? 1600}
                height={props.videoSize?.height ?? 900}
                right={props.panel ? PANEL : 0}
                foot={props.strip ? STRIP_HEIGHT : undefined}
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
                  class="pointer-events-auto"
                />
              </MediaBox>
            )}
          </Show>
          <header
            data-chrome
            ref={trackBar("top")}
            class={[
              "pointer-events-auto absolute inset-x-0 top-0 flex items-center gap-0.5 border-b border-border bg-background px-1 pt-[calc(env(safe-area-inset-top)+--spacing(1))] pb-1",
              props.threeLines
                ? "min-h-[calc(env(safe-area-inset-top)+var(--spacing-three-lines)+--spacing(2)+1px)]"
                : "min-h-12",
            ]}
          >
            <NoticeSlot class="min-w-0 flex-1 px-3">
              {props.heading}
              <Show when={position() || props.time}>
                <div class="flex shrink-0 flex-col items-end px-1 text-xs leading-snug whitespace-nowrap opacity-60 tabular-nums">
                  <Show when={position()}>
                    <span role="status" aria-label="Current Result">
                      {position()}
                    </span>
                  </Show>
                  <Show when={props.time}>
                    <span>{props.time}</span>
                  </Show>
                </div>
              </Show>
              {/* A phone's tap on the media is its Full Screen. */}
              <Show when={desktop()} fallback={props.phoneHeaderTools}>
                <ActionButton
                  label="Full Screen"
                  keys={SHORTCUTS.Viewer.alone.keys}
                  onClick={() => props.onFullScreen()}
                >
                  <Icon of={Maximize} />
                </ActionButton>
              </Show>
            </NoticeSlot>
            <Show when={props.onDetails}>
              {(openDetails) => (
                <ActionButton
                  label="Details"
                  keys={SHORTCUTS.Viewer.details.keys}
                  on={detailsSide() ? props.panel : undefined}
                  onClick={() => openDetails()()}
                >
                  <Icon of={Info} />
                </ActionButton>
              )}
            </Show>
            {/* A phone swipes down or goes back instead. */}
            <Show when={desktop()}>
              <ActionButton label="Close" onClick={() => props.onClose()}>
                <Icon of={X} />
              </ActionButton>
            </Show>
          </header>
          <div
            data-chrome
            ref={trackBar("bottom")}
            class={[
              "pointer-events-auto absolute bottom-0 left-0 border-t border-border bg-background pb-[env(safe-area-inset-bottom)]",
              // With no action to hold, the bar goes and the media takes its room.
              { hidden: props.hideBar },
            ]}
            style={{ right: mediaRight() }}
          >
            {/* The strip floats over the media, above the bar. */}
            <Show when={props.strip}>
              {(render) => (
                <div class="pointer-events-none absolute inset-x-0 bottom-full flex justify-center p-2">
                  {render()()}
                </div>
              )}
            </Show>
            <div class="flex flex-col items-center gap-2">
              {props.aboveBar}
              {/* The actions sit centred while both sides have room; where the bar is too narrow, Zoom goes: keys and pinch still zoom. */}
              <div class="@container/bar w-full">
                <div class="flex w-full items-center px-1 py-1">
                  <div class="flex min-w-0 flex-1 basis-0">{props.barStart}</div>
                  <div class="flex min-w-0 justify-center">{props.bar}</div>
                  <div class="flex min-w-fit flex-1 basis-0 items-center justify-end">
                    {props.barEnd}
                    <Show when={desktop() && props.showZoom && props.zoom}>
                      {(by) => (
                        <div
                          class={
                            props.zoomAt === "5xl"
                              ? "hidden @5xl/bar:block"
                              : "hidden @3xl/bar:contents"
                          }
                        >
                          <ZoomControls by={by()} />
                        </div>
                      )}
                    </Show>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <Show when={props.panel && props.details}>
            {(render) => (
              <aside
                aria-label="Details"
                class={[
                  "pointer-events-auto absolute right-0 bottom-0 animate-view-enter border-l border-border bg-background text-foreground",
                  props.detailActions
                    ? "flex flex-col"
                    : "overflow-y-auto px-4 pt-4 pb-6 select-text",
                ]}
                // Below the header, which spans the whole screen.
                style={{ width: `${PANEL}px`, top: `${bars().top}px` }}
              >
                <Show
                  when={props.detailActions}
                  fallback={<Show when={props.detailsReady ?? true}>{render()()}</Show>}
                >
                  {(actions) => (
                    <>
                      <div class="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-6 select-text">
                        <Show when={props.detailsReady ?? true}>{render()()}</Show>
                      </div>
                      <div class="flex shrink-0 gap-2 border-t border-border px-4 py-3 *:min-w-0 *:flex-1 empty:hidden">
                        {actions()()}
                      </div>
                    </>
                  )}
                </Show>
              </aside>
            )}
          </Show>
        </div>
      </Portal>
      {/* Beside the chrome's portal, as a portal within it gets no delegated clicks. */}
      <Show when={!detailsSide() && props.details}>
        {(render) => (
          <Sheet
            open={!!props.sheetOpen}
            onOpenChange={(open) => props.onSheetOpenChange?.(open)}
            title="Details"
            footer={props.detailActions?.()}
          >
            <div class="select-text">{render()()}</div>
          </Sheet>
        )}
      </Show>
    </>
  );
}

/**
 * The box PhotoSwipe fits a slide of this size into: centred between the bars, clear of `right`
 * (the details panel) and never past its own size. What sits on the media, as a video's controls
 * do, goes in it; `foot` keeps its bottom edge above what floats over the media's foot.
 */
function MediaBox(props: {
  width: number;
  height: number;
  right: number;
  foot?: string;
  children: JSX.Element;
}) {
  return (
    <div
      class="pointer-events-none absolute left-0 [container-type:size]"
      style={{ top: `${bars().top}px`, bottom: `${bars().bottom}px`, right: `${props.right}px` }}
    >
      <div
        class="absolute inset-x-0 mx-auto"
        style={{
          "--w": `min(100cqw, 100cqh * ${props.width} / ${props.height}, ${props.width}px)`,
          "--gap": `calc((100cqh - var(--w) * ${props.height} / ${props.width}) / 2)`,
          width: "var(--w)",
          top: "var(--gap)",
          bottom: `max(var(--gap), ${props.foot ?? "0px"})`,
        }}
      >
        {props.children}
      </div>
    </div>
  );
}
