import { useNavigate } from "@solidjs/router";
import {
  Ellipsis,
  ExternalLink,
  Info,
  IterationCw,
  Repeat2,
  RotateCcw,
  Trophy,
  Volume2,
  VolumeX,
} from "lucide";
import { createSignal, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { saveSound, sound } from "../../lib/sound";
import { useRating } from "../../queries/media";
import { ActionBar, ActionButton } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Progress } from "../../ui/progress";
import { Segmented } from "../../ui/segmented";
import { Sheet } from "../../ui/sheet";
import { recreate } from "../composer/draft";
import { newTrail } from "../iterate/trail";
import { failure } from "../queue/model";
import { Details, EditDetails } from "../viewer/details";
import { useOpenViewer } from "../viewer/link";
import type { Side as SideOf } from "./sides";
import { Fitted, LABEL, Split } from "./split";

/** Two sides over each other; with more than two, pickers choose which. */
export function SplitView(props: { items: { label: string; m?: StoreMedia }[] }) {
  const ready = () => props.items.filter((x): x is { label: string; m: StoreMedia } => !!x.m);
  const [a, setA] = createSignal(0),
    [b, setB] = createSignal(1);
  const names = () => ready().map((x) => x.label);
  return (
    <Show when={ready().length > 1} fallback={<Empty>Split needs two finished sides.</Empty>}>
      <div class="flex h-full flex-col">
        <Show when={ready().length > 2}>
          <div class="flex flex-wrap justify-between gap-2 pb-2">
            <Segmented
              label="Left Side"
              value={String(a())}
              onChange={(v) => setA(Number(v))}
              options={names().map((n, i) => ({
                value: String(i),
                label: <span class="whitespace-nowrap">{n}</span>,
              }))}
            />
            <Segmented
              label="Right Side"
              value={String(b())}
              onChange={(v) => setB(Number(v))}
              options={names().map((n, i) => ({
                value: String(i),
                label: <span class="whitespace-nowrap">{n}</span>,
              }))}
            />
          </div>
        </Show>
        <div class="min-h-0 flex-1">
          <Split
            left={ready()[a()].m}
            right={ready()[b()]?.m ?? ready()[0].m}
            leftLabel={ready()[a()].label}
            rightLabel={ready()[b()]?.label ?? ""}
          />
        </div>
      </div>
    </Show>
  );
}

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
  tall: boolean;
  /** Plays the side's sound. */
  heard: boolean;
  onSelect: () => void;
}) {
  const openViewer = useOpenViewer();
  const [retrying, setRetrying] = createSignal(false);
  const v = () => props.side.variant;
  return (
    <section aria-label={props.side.label} class="flex min-h-0 flex-col">
      <div class={[LABEL, { "font-semibold": props.selected }]}>
        <span class="truncate">{props.side.label}</span>
        <Show when={props.winner}>
          <Icon of={Trophy} class="shrink-0 text-star" />
          <span class="sr-only">Winner</span>
        </Show>
      </div>
      <div
        class={[
          "relative min-h-0 flex-1 overflow-hidden bg-shade",
          props.tall ? "aspect-square" : "min-h-64",
          {
            "ring-2 ring-foreground ring-offset-2 ring-offset-background": props.selected,
          },
        ]}
      >
        <Show
          when={props.item}
          fallback={
            <div class="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-sm text-on-media/70">
              <Show
                when={v().status === "failed"}
                fallback={
                  <>
                    <span>
                      {v().status === "running"
                        ? `Running · ${Math.round(v().progress)}%`
                        : "Unavailable"}
                    </span>
                    <Show when={v().status === "running"}>
                      <Progress value={Math.round(v().progress)} label="Progress" class="w-40" />
                    </Show>
                  </>
                }
              >
                <span class="text-on-media">{failure(v())}</span>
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
              class="absolute inset-0"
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

/** The selected side's actions: Like, Dislike, Pick Winner and More. */
export function SideBar(props: {
  item?: StoreMedia;
  /** The sides' items, which its viewer pages through. */
  ids: number[];
  winner: boolean;
  /** Absent where no winner can be picked. */
  onPick?: (m: StoreMedia) => void;
}) {
  const [details, setDetails] = createSignal(false);
  const continueIn = useContinue();
  const openViewer = useOpenViewer();
  const rating = useRating();
  return (
    <Show when={props.item}>
      {(m) => (
        <ActionBar dock page>
          <ActionButton
            label={m().verdict === "star" ? "Undo Like" : "Like"}
            on={m().verdict === "star"}
            onClick={() => rating.star(m())}
          >
            <Icon of={LIKE} class={{ "pop fill-star text-star": m().verdict === "star" }} />
          </ActionButton>
          <ActionButton
            label={m().verdict === "hide" ? "Undo Dislike" : "Dislike"}
            on={m().verdict === "hide"}
            onClick={() => rating.hide(m())}
          >
            <Icon
              of={DISLIKE}
              class={m().verdict === "hide" ? "pop fill-danger text-danger" : "opacity-60"}
            />
          </ActionButton>
          <Show when={props.onPick}>
            <ActionButton label="Pick Winner" on={props.winner} onClick={() => props.onPick!(m())}>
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
            label="Side"
            items={[
              ...(m().kind === "image"
                ? [
                    {
                      label: "Continue in Iterate",
                      icon: <Icon of={IterationCw} />,
                      onSelect: () => continueIn("iterate", m()),
                    },
                  ]
                : []),
              {
                label: "Details",
                icon: <Icon of={Info} />,
                onSelect: () => setDetails(true),
              },
              {
                label: "Open",
                icon: <Icon of={ExternalLink} />,
                onSelect: () => openViewer(m(), props.ids),
              },
              {
                label: "Recreate in Composer",
                icon: <Icon of={Repeat2} />,
                onSelect: () => continueIn("create", m()),
              },
            ]}
            trigger={(p) => (
              <ActionButton {...p} label="More">
                <Icon of={Ellipsis} />
              </ActionButton>
            )}
          />
          <Sheet
            open={details()}
            onOpenChange={setDetails}
            title="Details"
            actions={<EditDetails item={m()} />}
          >
            <Details item={m()} />
          </Sheet>
        </ActionBar>
      )}
    </Show>
  );
}

/** Carries on from a side: a new Iterate trail from it, or the composer with its settings. */
export function useContinue() {
  const navigate = useNavigate();
  return (to: "iterate" | "create", m: StoreMedia) => {
    if (to === "iterate") newTrail(m.id);
    else recreate(m);
    navigate(`/${to}`);
  };
}
