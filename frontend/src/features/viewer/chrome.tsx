import { Portal } from "@solidjs/web";
import { ChevronDown, ChevronUp, Info, Keyboard, X } from "lucide";
import { Show } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { modelName } from "../../queries/models";
import { ActionButton } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Progress } from "../../ui/progress";
import { Sheet } from "../../ui/sheet";
import { VideoControls } from "../../ui/video-controls";
import type { useItemActions } from "../gallery/actions";
import { openShortcuts } from "../shell/sheets";
import { ViewerBar } from "./bar";
import { CompareSides } from "./compare";
import { Details, EditDetails } from "./details";
import { Heading } from "./heading";
import { zoomed, type zoomShortcuts } from "./slides";
import { comparing, showResults, Strip } from "./strip";
import { sound, saveSound } from "./video";
import { ZoomControls } from "./zoom";

export const PANEL = 384;
// The header's raised controls, one height and surface with the action bar.
const BAR = "pointer-events-auto nest-bar border-white/10 bg-chrome text-white";
// Icon bars are pills, so their buttons stay round within them.
const PILL = { "--nest-radius": "9999px" };
/** The viewer's controls over the media: header, run progress, strip, actions and details. */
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
          data-chrome
          class="absolute inset-x-0 top-0 flex items-start gap-2 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:px-4 md:pt-4"
          style={{ right: props.wide ? `${PANEL}px` : 0 }}
        >
          <div class={BAR} style={PILL}>
            <ActionButton label="Close" onClick={() => props.onClose()}>
              <Icon of={X} />
            </ActionButton>
          </div>
          <Show when={!props.wide}>
            <div class={[BAR, "min-w-0"]}>
              <Heading
                item={it()}
                list={props.list}
                position={props.position}
                models={props.models}
              />
            </div>
          </Show>
          <div class={[BAR, "ml-auto"]} style={PILL}>
            <Show when={desktop()}>
              <ActionButton label="Keyboard Shortcuts" onClick={openShortcuts}>
                <Icon of={Keyboard} />
              </ActionButton>
            </Show>
            <ActionButton
              label="Details"
              on={desktop() ? props.wide : undefined}
              class="aria-pressed:bg-white/15"
              onClick={() => props.onDetails()}
            >
              <Icon of={Info} />
            </ActionButton>
          </div>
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
          data-chrome
          class="@container absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 dock-area"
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
          {/* Phones keep it out of the way while zoomed in. A comparison always shows its sides. */}
          <Show when={props.opened && (desktop() || !zoomed())}>
            <Show when={!comparing(it())}>
              <button
                type="button"
                aria-label="Thumbnails"
                aria-pressed={props.strip ? "true" : "false"}
                // 44 px to tap, drawn in the 24 px row it had.
                class="pointer-events-auto -my-2.5 grid size-11 place-items-center text-white/70 drop-shadow hover:text-white"
                onClick={() => props.onStrip()}
              >
                <Icon of={props.strip ? ChevronDown : ChevronUp} class="size-4" />
              </button>
            </Show>
            <Show when={props.strip || comparing(it())}>
              <Strip list={props.list} item={it()} onPick={props.onPick} onRun={props.onRun} />
            </Show>
          </Show>
          {/* Desktop centres the actions with Zoom at the right. */}
          <div class="grid w-full grid-cols-[1fr_auto_1fr] items-end max-md:flex max-md:justify-center">
            <span />
            <ViewerBar item={it()} actions={props.actions} onStar={() => props.onStar()} />
            <Show when={desktop() && it().kind === "image"}>
              <ZoomControls
                by={props.zoom}
                class={[BAR, "justify-self-end"].join(" ")}
                style={PILL}
              />
            </Show>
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
                <Heading
                  item={it()}
                  list={props.list}
                  position={props.position}
                  models={props.models}
                  panel
                />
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
