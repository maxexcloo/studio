import { useNavigate } from "@solidjs/router";
import { Ellipsis, EyeOff, RotateCcw, Star, Trophy } from "lucide";
import { createSignal, Show } from "solid-js";
import type { StoreMedia } from "studio-web/types";

import { useRating } from "../../queries/media";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Progress } from "../../ui/progress";
import { Segmented } from "../../ui/segmented";
import { Sheet } from "../../ui/sheet";
import { recreate } from "../composer/draft";
import { Details } from "../viewer/details";
import { viewerPath } from "../viewer/link";
import type { Side as SideOf } from "./sides";
import { Fitted, Split } from "./split";

export function SplitView(props: { items: { label: string; m?: StoreMedia }[] }) {
  const ready = () => props.items.filter((x): x is { label: string; m: StoreMedia } => !!x.m);
  const [a, setA] = createSignal(0),
    [b, setB] = createSignal(1);
  const names = () => ready().map((x) => x.label);
  return (
    <Show when={ready().length > 1} fallback={<Empty>Split needs two finished sides.</Empty>}>
      <div class="flex h-full flex-col gap-2">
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

/** One side: its label, the result or its progress or failure, ratings and Pick Winner. */
export function Side(props: {
  side: SideOf;
  index: number;
  item?: StoreMedia;
  /** Absent where a side can't be retried. */
  onRetry?: () => void;
  winner: boolean;
  tall: boolean;
  /** The side whose sound plays. */
  heard: boolean;
  onHear: () => void;
  onPick: () => void;
}) {
  const [details, setDetails] = createSignal(false);
  const navigate = useNavigate();
  const rating = useRating();
  const v = () => props.side.variant;
  return (
    <section
      class={[
        "flex min-h-0 flex-col overflow-hidden rounded-lg bg-surface",
        { "ring-2 ring-foreground": props.winner, "min-h-64": !props.tall },
      ]}
    >
      <button
        type="button"
        aria-pressed={props.heard ? "true" : "false"}
        title="Play This Side's Sound"
        onClick={() => props.onHear()}
        class="flex items-center gap-2 px-3 py-2 text-left text-sm"
      >
        <span class="grid size-6 shrink-0 place-items-center rounded-full bg-default text-xs tabular-nums">
          {props.index + 1}
        </span>
        <span class="min-w-0 flex-1 truncate font-medium">{props.side.label}</span>
        <Show when={props.winner}>
          <Icon of={Trophy} class="size-4 shrink-0" />
        </Show>
      </button>
      <div class={["relative min-h-0 flex-1 bg-black", { "aspect-square": props.tall }]}>
        <Show
          when={props.item}
          fallback={
            <div class="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-sm text-muted">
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
                <span class="text-foreground">{v().error ?? "Failed"}</span>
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
              aria-label={`Open ${m().title}`}
              class="absolute inset-0"
              onClick={() => navigate(viewerPath(m()))}
            >
              <Fitted item={m()} play sound={props.heard} />
            </button>
          )}
        </Show>
      </div>
      <Show when={props.item}>
        {(m) => (
          <div class="flex items-center gap-1 p-1.5">
            <Button
              variant="ghost"
              label={m().verdict === "like" ? "Unstar" : "Star"}
              onClick={() => rating.star(m())}
            >
              <Icon of={Star} class={{ "pop fill-star text-star": m().verdict === "like" }} />
            </Button>
            <Button
              variant="ghost"
              label={m().verdict === "dislike" ? "Unhide" : "Hide"}
              onClick={() => rating.hide(m())}
            >
              <Icon
                of={EyeOff}
                class={{
                  "text-foreground": m().verdict === "dislike",
                  "opacity-60": m().verdict !== "dislike",
                }}
              />
            </Button>
            <Menu
              label="Side"
              items={[
                { label: "Details", onSelect: () => setDetails(true) },
                { label: "Open", onSelect: () => navigate(viewerPath(m())) },
                {
                  label: "Recreate in Composer",
                  onSelect: () => {
                    recreate(m());
                    navigate("/create");
                  },
                },
              ]}
              trigger={(p) => (
                <Button {...p} variant="ghost" label="More">
                  <Icon of={Ellipsis} />
                </Button>
              )}
            />
            <Sheet open={details()} onOpenChange={setDetails} title="Details" snaps={[0, 0.6]}>
              <Details item={m()} />
            </Sheet>
            <Button
              size="sm"
              variant={props.winner ? "primary" : "secondary"}
              class="ml-auto"
              onClick={() => props.onPick()}
            >
              <Icon of={Trophy} />
              <span class="max-md:sr-only">{props.winner ? "Winner" : "Pick Winner"}</span>
            </Button>
          </div>
        )}
      </Show>
    </section>
  );
}
