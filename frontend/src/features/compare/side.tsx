import { useNavigate } from "@solidjs/router";
import { Ellipsis, RotateCcw, Trophy } from "lucide";
import { createSignal, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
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
import { Details, EditDetails } from "../viewer/details";
import { useOpenViewer } from "../viewer/link";
import type { Side as SideOf } from "./sides";
import { Fitted, Split } from "./split";

/** Two sides over each other; with more than two, pickers choose which. */
export function SplitView(props: { items: { label: string; m?: StoreMedia }[] }) {
  const ready = () => props.items.filter((x): x is { label: string; m: StoreMedia } => !!x.m);
  const [a, setA] = createSignal(0),
    [b, setB] = createSignal(1);
  const names = () => ready().map((x) => x.label);
  return (
    <Show when={ready().length > 1} fallback={<Empty>Split needs two finished sides.</Empty>}>
      <div class="flex h-full flex-col gap-2">
        <Show when={ready().length > 2}>
          <div class="flex flex-wrap justify-between gap-2">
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
        <div class="min-h-0 flex-1 overflow-hidden rounded-lg bg-black">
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

/** One side: the result or its progress or failure, named over it. A tap selects it; a tap on the selected side opens it. */
export function Side(props: {
  side: SideOf;
  item?: StoreMedia;
  /** The sides' items, which its viewer pages through. */
  ids: number[];
  /** Absent where a side can't be retried. */
  onRetry?: () => void;
  winner: boolean;
  selected: boolean;
  tall: boolean;
  /** Plays the side's sound. */
  heard: boolean;
  onSelect: () => void;
}) {
  const openViewer = useOpenViewer();
  const v = () => props.side.variant;
  return (
    <section
      aria-label={props.side.label}
      class={[
        "relative min-h-0 overflow-hidden rounded-lg bg-black",
        props.tall ? "aspect-square" : "min-h-64",
        { "ring-2 ring-foreground ring-offset-2 ring-offset-background": props.selected },
      ]}
    >
      <Show
        when={props.item}
        fallback={
          <div class="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-sm text-white/70">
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
              <span class="text-white">{v().error ?? "Failed"}</span>
              <Show when={props.onRetry}>
                <Button size="sm" variant="secondary" onClick={() => props.onRetry!()}>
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
            aria-label={props.selected ? `Open ${props.side.label}` : `Select ${props.side.label}`}
            class="absolute inset-0"
            onClick={() => (props.selected ? openViewer(m(), props.ids) : props.onSelect())}
          >
            <Fitted item={m()} play sound={props.heard} />
          </button>
        )}
      </Show>
      <span class="pointer-events-none absolute top-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-full bg-scrim px-2.5 py-1 text-xs font-medium text-white">
        <Show when={props.winner}>
          <Icon of={Trophy} class="size-3.5 shrink-0" />
          <span class="sr-only">Winner:</span>
        </Show>
        <span class="truncate">{props.side.label}</span>
      </span>
    </section>
  );
}

/** The selected side's actions: Like, Dislike, Pick Winner and More. */
export function SideBar(props: {
  item?: StoreMedia;
  /** The sides' items, which its viewer pages through. */
  ids: number[];
  winner: boolean;
  onPick: () => void;
}) {
  const [details, setDetails] = createSignal(false);
  const navigate = useNavigate();
  const openViewer = useOpenViewer();
  const rating = useRating();
  return (
    <Show when={props.item}>
      {(m) => (
        <ActionBar dock>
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
          <ActionButton
            label={props.winner ? "Winner" : "Pick Winner"}
            on={props.winner}
            onClick={() => props.onPick()}
          >
            <Icon of={Trophy} class={{ "fill-current": props.winner }} />
          </ActionButton>
          <Menu
            label="Side"
            items={[
              { label: "Details", onSelect: () => setDetails(true) },
              { label: "Open", onSelect: () => openViewer(m(), props.ids) },
              {
                label: "Recreate in Composer",
                onSelect: () => {
                  recreate(m());
                  navigate("/create");
                },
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
            snaps={[0, 0.6]}
          >
            <Details item={m()} />
          </Sheet>
        </ActionBar>
      )}
    </Show>
  );
}
