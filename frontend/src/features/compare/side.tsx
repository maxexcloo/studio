import { ArrowUpRight, Ellipsis, Info, RotateCcw, Trophy, Volume2, VolumeX } from "lucide";
import { createSignal, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { useOpenViewer } from "../../app/viewer/viewer-link";
import { saveSound, sound } from "../../lib/playback/sound";
import { ready } from "../../queries/client/client";
import { usePreviews, useQueueJobs } from "../../queries/jobs/jobs";
import { useRating } from "../../queries/media/media";
import { ActionBar, ActionButton } from "../../ui/bars/action-bar";
import { Button } from "../../ui/buttons/button";
import { Sheet } from "../../ui/layers/sheet";
import { GeneratingPreview } from "../../ui/marks/generating-preview";
import { DISLIKE, LIKE, Icon } from "../../ui/marks/icon";
import { Progress } from "../../ui/marks/progress";
import { Menu } from "../../ui/menus/menu";
import { divide, useItemActions } from "../items/menus/actions";
import type { Side as SideOf } from "../viewer/compare/compare-sides";
import { Fitted, LABEL, SideFacts } from "../viewer/compare/compare-split";
import { Details } from "../viewer/details/details";

/** Marks the selected side, tight around its media. */
const RING = "ring-2 ring-accent ring-offset-2 ring-offset-background";

/** One side: the result or its progress or failure, named above it. A tap selects it; a tap on the selected side opens it. */
export function Side(props: {
  side: SideOf;
  item?: StoreMedia;
  /** The sides' items, which its viewer pages through. */
  ids: number[];
  /** Absent where a side can't be retried. */
  onRetry?: () => Promise<unknown>;
  selected: boolean;
  winner: boolean;
  /** The media box's width over its height. */
  aspect: number;
  /** Plays the side's sound. */
  heard: boolean;
  onSelect: () => void;
}) {
  const openViewer = useOpenViewer();
  const [retrying, setRetrying] = createSignal(false);
  const v = () => props.side.variant;
  // The queue's job is live; the comparison is read again only once it settles.
  const jobs = useQueueJobs(
    (jobs) => jobs.find((j) => j.id === v().jobId),
    () => !props.item,
  );
  const job = () => ready(jobs);
  const status = () => job()?.status ?? v().status;
  const progress = () => Math.round(job()?.progress ?? v().progress);
  const shape = (m: StoreMedia) => m.width / m.height || props.aspect;
  const previews = usePreviews(() => v().jobId ?? 0);
  return (
    // Media ends its row's cells, so a name that takes more lines never moves its picture off the others' line.
    <section aria-label={props.side.label} class="flex min-w-0 flex-col justify-between">
      <div class={[LABEL, { "font-semibold": props.selected }]}>
        {/* Its facts follow its name where the line has room, else take their own. */}
        <div class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <div class="flex min-w-0 items-start gap-1">
            <span class="line-clamp-2 min-w-0 break-words">{props.side.label}</span>
            <Show when={props.winner}>
              <Icon of={Trophy} class="mt-0.5 shrink-0 text-star" />
              <span class="sr-only">Winner</span>
            </Show>
          </div>
          <Show when={props.side.facts}>
            {(facts) => (
              <span class="line-clamp-2 text-[11px] font-normal wrap-anywhere text-muted">
                {facts()}
              </span>
            )}
          </Show>
        </div>
        <SideFacts side={props.side} timeOnly class="ml-auto shrink-0 font-normal text-muted" />
      </div>
      <div
        class={[
          "relative",
          // Only a side still to come is a box; a result stands on the page.
          !props.item && ["overflow-hidden bg-shade", props.selected && RING],
        ]}
        style={{ "aspect-ratio": props.aspect }}
      >
        <Show
          when={props.item}
          fallback={
            <div class="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-sm text-on-media/70">
              <Show
                when={["failed", "cancelled", "cleared"].includes(status())}
                fallback={
                  <>
                    <Show when={status() !== "held"}>
                      <GeneratingPreview src={previews()[0]} showSpinner={false} />
                    </Show>
                    <span class="relative">
                      {status() === "running"
                        ? `Running · ${progress()}%`
                        : status() === "cancelling"
                          ? "Stopping"
                          : status() === "held"
                            ? "Waits for Your Pick"
                            : "Waiting"}
                    </span>
                    <Show when={status() === "running"}>
                      <Progress value={progress()} label="Progress" class="relative w-40" />
                    </Show>
                  </>
                }
              >
                <span class="text-on-media">
                  {status() === "failed"
                    ? v().error
                    : status() === "cancelled"
                      ? "Stopped"
                      : "Cleared From Activity"}
                </span>
                <Show when={props.onRetry}>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={retrying()}
                    onClick={() => {
                      setRetrying(true);
                      void props.onRetry!()
                        .catch(() => {})
                        .finally(() => setRetrying(false));
                    }}
                  >
                    <Icon of={RotateCcw} />
                    Retry
                  </Button>
                </Show>
              </Show>
            </div>
          }
        >
          {(m) => (
            <button
              type="button"
              aria-label={
                props.selected ? `Open ${props.side.label}` : `Select ${props.side.label}`
              }
              // As large as fits the box in its own shape, from the box's top, so the ring hugs the picture.
              class={["absolute inset-x-0 top-0 mx-auto", props.selected && RING]}
              style={{
                "aspect-ratio": shape(m()),
                width: `${Math.min(1, shape(m()) / props.aspect) * 100}%`,
              }}
              onClick={() => (props.selected ? openViewer(m(), props.ids) : props.onSelect())}
            >
              <Fitted item={m()} play sound={props.heard} />
            </button>
          )}
        </Show>
      </div>
    </section>
  );
}

/** The selected side's actions: Like, Dislike, Pick Winner (Clear Winner on the winner) and the item's menu. */
export function SideBar(props: {
  item?: StoreMedia;
  /** The sides' items, which its viewer pages through. */
  ids: number[];
  winner: boolean;
  /** Absent where no winner can be picked. */
  onPick?: (m: StoreMedia) => void;
}) {
  const [details, setDetails] = createSignal(false);
  const actions = useItemActions();
  const openViewer = useOpenViewer();
  const rating = useRating();
  return (
    <Show when={props.item}>
      {(m) => (
        <ActionBar dock page>
          <ActionButton
            label={m().verdict === "star" ? "Undo Like" : "Like"}
            on={m().verdict === "star"}
            mark
            disabled={rating.held(m())}
            onClick={() => rating.star(m())}
          >
            <Icon of={LIKE} class={{ "pop fill-star text-star": m().verdict === "star" }} />
          </ActionButton>
          <ActionButton
            label={m().verdict === "hide" ? "Undo Dislike" : "Dislike"}
            on={m().verdict === "hide"}
            mark
            disabled={rating.held(m())}
            onClick={() => rating.hide(m())}
          >
            <Icon of={DISLIKE} class={{ "pop fill-danger text-danger": m().verdict === "hide" }} />
          </ActionButton>
          <Show when={props.onPick}>
            <ActionButton
              label={props.winner ? "Clear Winner" : "Pick Winner"}
              on={props.winner}
              onClick={() => props.onPick!(m())}
            >
              <Icon of={Trophy} class={{ "pop text-star": props.winner }} />
            </ActionButton>
          </Show>
          <Show when={m().kind === "video"}>
            <ActionButton
              label={sound.muted ? "Unmute" : "Mute"}
              on={!sound.muted}
              onClick={() => saveSound({ muted: !sound.muted })}
            >
              <Icon of={sound.muted ? VolumeX : Volume2} />
            </ActionButton>
          </Show>
          <Menu
            label="More"
            placement="top-end"
            items={() =>
              // The bar has the ratings.
              divide(
                actions
                  .context(m(), {
                    open: [
                      {
                        label: "Details",
                        icon: <Icon of={Info} />,
                        onSelect: () => setDetails(true),
                      },
                      {
                        label: "Open",
                        icon: <Icon of={ArrowUpRight} />,
                        onSelect: () => openViewer(m(), props.ids),
                      },
                    ],
                    href: openViewer.href(m(), props.ids),
                  })
                  .filter((a) => a.group !== "rate"),
              )
            }
            trigger={(p) => (
              <ActionButton {...p} label="More">
                <Icon of={Ellipsis} />
              </ActionButton>
            )}
          />
          <Sheet open={details()} onOpenChange={setDetails} title="Details" placement="right">
            <Details item={m()} />
          </Sheet>
        </ActionBar>
      )}
    </Show>
  );
}
