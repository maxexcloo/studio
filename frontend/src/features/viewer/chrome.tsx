import { Portal } from "@solidjs/web";
import { GalleryThumbnails, X } from "lucide";
import { Show } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { dayLabel, duration, stepsLabel, timeLabel } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { modelName } from "../../queries/models";
import { ActionButton } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Progress } from "../../ui/progress";
import { Sheet } from "../../ui/sheet";
import { VideoControls } from "../../ui/video-controls";
import type { useItemActions } from "../gallery/actions";
import { ViewerBar } from "./bar";
import { CompareSides } from "./compare";
import { Details, EditDetails } from "./details";
import { ORIGINS, useOriginThread } from "./origin";
import { PromptField } from "./prompt";
import type { zoomShortcuts } from "./slides";
import { comparing, runPosition, showResults, Strip } from "./strip";
import { sound, saveSound } from "./video";
import { ZoomControls } from "./zoom";

export const PANEL = 384;
// The header's raised controls, one height and surface with the action bar.
const BAR = "pointer-events-auto nest-bar border border-white/10 bg-chrome text-white";
const meta = (m: StoreMedia, models: Parameters<typeof modelName>[0]) =>
  [
    m.model && modelName(models, m.model),
    stepsLabel(m.settings.steps, m.model ? modelName(models, m.model) : ""),
    `${m.width}×${m.height}`,
    m.duration ? duration(m.duration) : "",
  ]
    .filter(Boolean)
    .join(" · ");

/** The viewer's controls over the media: header, run progress, strip, actions and details. */
export function ViewerChrome(props: {
  item: StoreMedia;
  list: StoreMedia[];
  /** "3 / 804" for screen readers, as React announces it. */
  position: string;
  models: Parameters<typeof modelName>[0];
  actions: ReturnType<typeof useItemActions>;
  job?: StoreJob;
  video?: HTMLVideoElement;
  ui: boolean;
  wide: boolean;
  strip: boolean;
  onStrip: () => void;
  zoom: ReturnType<typeof zoomShortcuts>;
  onClose: () => void;
  onPick: (m: StoreMedia) => void;
  onRun: (j: StoreJob) => void;
  onStar: () => void;
  onDetails: () => void;
  prompting: boolean;
  /** Set at the last item when paging more in failed. */
  retry?: () => void;
  onPrompt: (on: boolean) => void;
}) {
  const it = () => props.item;
  const thread = useOriginThread();
  const origin = () => (it().origin === "composer" ? "" : (ORIGINS[it().origin] ?? ""));
  return (
    <Portal>
      <div
        class={[
          "pointer-events-none fixed inset-0 z-[45] text-white transition-opacity duration-(--duration-fast)",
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
        <div
          class="absolute inset-x-0 top-0 flex items-start gap-2 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:px-4 md:pt-4"
          style={{ right: props.wide ? `${PANEL}px` : 0 }}
        >
          {/* A pill, so Close stays round within it. */}
          <div class={BAR} style={{ "--nest-radius": "9999px" }}>
            <ActionButton label="Close" onClick={() => props.onClose()}>
              <Icon of={X} />
            </ActionButton>
          </div>
          <div class={[BAR, "min-w-0"]}>
            <div class="flex min-h-12 flex-col justify-center px-3">
              <p class="truncate text-sm font-medium">
                {it().title}
                <span class="font-normal text-white/60">
                  {it().title ? " · " : ""}
                  {timeLabel(it().createdAt)}, {dayLabel(it().createdAt)}
                </span>
              </p>
              <p class="flex gap-2 text-xs text-white/60 tabular-nums">
                <span class="min-w-0 flex-1 truncate">
                  <Show when={origin()}>
                    <Show when={thread(it())} fallback={<>{origin()} · </>}>
                      {(t) => (
                        <>
                          <Show
                            when={t().href}
                            fallback={
                              <button
                                type="button"
                                title={t().label}
                                class="underline underline-offset-2"
                                onClick={() => t().open?.()}
                              >
                                {origin()}
                              </button>
                            }
                          >
                            <a
                              href={t().href}
                              target="_blank"
                              rel="noreferrer"
                              title={t().label}
                              class="underline underline-offset-2"
                            >
                              {origin()}
                            </a>
                          </Show>
                          {" · "}
                        </>
                      )}
                    </Show>
                  </Show>
                  {meta(it(), props.models)}
                </span>
                <span role="status" aria-label="Current Result" class="shrink-0">
                  {runPosition(props.list, it()) ?? props.position}
                </span>
              </p>
            </div>
          </div>
          <div class={[BAR, "ml-auto"]}>
            <ActionButton
              label="Thumbnails"
              on={props.strip}
              class="aria-pressed:bg-white/15"
              onClick={() => props.onStrip()}
            >
              <Icon of={GalleryThumbnails} />
            </ActionButton>
          </div>
          <Show when={desktop() && it().kind === "image"}>
            <ZoomControls by={props.zoom} class={BAR} />
          </Show>
        </div>
        <Show when={props.retry}>
          {(retry) => (
            <Button
              variant="secondary"
              class="pointer-events-auto absolute top-1/2 -translate-y-1/2 max-md:bottom-40 max-md:top-auto max-md:translate-y-0"
              style={{ right: `${props.wide ? PANEL + 16 : 16}px` }}
              onClick={() => retry()()}
            >
              Retry Loading
            </Button>
          )}
        </Show>
        <Show when={props.job}>
          {(j) => (
            <div
              class="pointer-events-auto absolute top-1/2 left-1/2 w-64 -translate-1/2 space-y-2 rounded-xl bg-chrome p-4 text-sm"
              style={{ "margin-left": props.wide ? `-${PANEL / 2}px` : 0 }}
            >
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
        <div
          class="@container absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 px-2 pb-(--safe-bottom) md:pb-4"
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
                class="w-full max-w-xl"
              />
            )}
          </Show>
          <Show when={props.strip || comparing(it())}>
            <Strip list={props.list} item={it()} onPick={props.onPick} onRun={props.onRun} />
          </Show>
          <Show when={props.prompting ? it() : undefined} keyed>
            {(m) => (
              <PromptField item={m} actions={props.actions} onDone={() => props.onPrompt(false)} />
            )}
          </Show>
          <ViewerBar
            prompting={props.prompting}
            onPrompt={() => props.onPrompt(!props.prompting)}
            item={it()}
            actions={props.actions}
            onStar={() => props.onStar()}
            onDetails={() => props.onDetails()}
            details={props.wide}
          />
        </div>
        <Show when={props.wide}>
          <aside
            aria-label="Details"
            class="pointer-events-auto absolute inset-y-0 right-0 flex flex-col border-l border-border bg-surface text-foreground"
            style={{ width: `${PANEL}px` }}
          >
            <div class="flex h-12 shrink-0 items-center justify-between px-4 text-sm font-medium">
              Details
              <span class="flex items-center">
                <EditDetails item={it()} />
              </span>
            </div>
            <div class="min-h-0 overflow-y-auto px-4 pb-6">
              <Details item={it()} />
            </div>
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
        snaps={[0, 0.45]}
      >
        <Details item={props.item} />
      </Sheet>
    </Show>
  );
}
