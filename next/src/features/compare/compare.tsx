import { useNavigate, useParams } from "@solidjs/router";
import { Portal, type JSX } from "@solidjs/web";
import { ArrowLeft, Ellipsis, EyeOff, RotateCcw, Star, Trophy } from "lucide";
import { createMemo, createSignal, For, Loading, Show } from "solid-js";
import type { CompareVariant } from "studio-web/types";

import type { Media } from "../../api/media";
import { count } from "../../lib/format";
import { useShortcuts } from "../../lib/shortcuts";
import { desktop } from "../../lib/viewport";
import {
  useCompareAgain,
  useComparison,
  useDeleteComparison,
  usePickWinner,
  useRenameComparison,
  useRetryVariant,
} from "../../queries/compare";
import { useMediaList, useRating } from "../../queries/media";
import { Button } from "../../ui/button";
import { Empty, Loading as Busy } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Progress } from "../../ui/progress";
import { Segmented } from "../../ui/segmented";
import { recreate } from "../composer/draft";
import { noop } from "../gallery/actions";
import { askText, confirmAction } from "../gallery/dialogs";
import { viewerPath } from "../viewer/link";
import { Fitted, Split } from "./split";

type Layout = "sides" | "split" | "scroll";
const LAYOUTS: { value: Layout; label: JSX.Element }[] = [
  { value: "sides", label: <span class="whitespace-nowrap">Side by Side</span> },
  { value: "split", label: "Split" },
  { value: "scroll", label: "Scroll" },
];

/** A comparison of variants side by side, split by a divider, or one under another. */
export default function Compare() {
  const params = useParams();
  const navigate = useNavigate();
  const comparison = useComparison(() => Number(params.id));
  const back = () => navigate("/images");
  useShortcuts("Compare", [{ keys: "Escape", label: "Back", run: back }]);
  return (
    <Portal>
      <div
        role="dialog"
        aria-label="Comparison"
        class="fixed inset-0 z-[45] flex flex-col bg-background pt-[env(safe-area-inset-top)] text-foreground"
      >
        <Loading fallback={<Busy label="Loading Comparison" />}>
          <Show
            when={comparison.data}
            fallback={
              <Empty
                action={
                  <Button variant="secondary" onClick={back}>
                    Back
                  </Button>
                }
              >
                This comparison no longer exists.
              </Empty>
            }
          >
            {(c) => <Workspace id={c().id} back={back} />}
          </Show>
        </Loading>
      </div>
    </Portal>
  );
}

function Workspace(props: { id: number; back: () => void }) {
  const navigate = useNavigate();
  const comparison = useComparison(() => props.id);
  const c = () => comparison.data!;
  const variants = () => c().variants ?? [];
  const media = useMediaList(() => ({
    ids:
      variants()
        .flatMap((v) => v.mediaIds ?? [])
        .join(",") || "0",
  }));
  const byId = createMemo(
    () => new Map((media.data?.pages.flatMap((p) => p.items ?? []) ?? []).map((m) => [m.id, m])),
  );
  const itemOf = (v: CompareVariant) => byId().get(v.mediaIds?.[0] ?? -1);
  const winner = usePickWinner(),
    again = useCompareAgain(),
    rename = useRenameComparison(),
    remove = useDeleteComparison();
  const [layout, setLayout] = createSignal<Layout>("sides");
  const pick = (v: CompareVariant) => {
    const m = itemOf(v);
    if (m) void winner.mutate({ id: props.id, mediaId: c().winnerId === m.id ? undefined : m.id });
  };
  const summary = () =>
    [
      count(variants().length, "Variant"),
      c().winnerId ? "Winner Picked" : c().status === "running" ? "Running" : "No Winner Yet",
      c().seed ? `Seed ${c().seed}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const first = () =>
    variants()
      .map(itemOf)
      .find((m): m is Media => !!m);

  useShortcuts("Compare", [
    ...Array.from({ length: 9 }, (_, i) => ({
      keys: String(i + 1),
      label: i ? `Pick Side ${i + 1}` : "Pick Side 1 (1–9)",
      run: () => {
        const v = variants()[i];
        if (v) pick(v);
      },
    })),
    {
      keys: "0",
      label: "Clear Winner",
      run: () => void winner.mutate({ id: props.id, mediaId: undefined }),
    },
    { keys: "Escape", label: "Back", run: () => props.back() },
  ]);

  return (
    <>
      <header class="flex shrink-0 items-center gap-2 px-2 py-2 md:px-4">
        <Button variant="ghost" label="Back" onClick={() => props.back()}>
          <Icon of={ArrowLeft} />
        </Button>
        <div class="min-w-0 flex-1">
          <h1 class="truncate text-base font-medium">{c().title}</h1>
          <p class="truncate text-xs text-muted tabular-nums">{summary()}</p>
        </div>
        <div class="max-md:hidden">
          <Segmented<Layout>
            label="Layout"
            value={layout()}
            onChange={setLayout}
            options={LAYOUTS}
          />
        </div>
        <Menu
          label="Comparison"
          items={[
            {
              label: "Compare Again",
              onSelect: () =>
                void again.mutate(props.id).then((r) => navigate(`/compare/${r.id}`), noop),
            },
            {
              label: "Recreate in Composer",
              disabled: !first(),
              onSelect: () => {
                recreate(first()!);
                navigate("/create");
              },
            },
            {
              label: "Rename…",
              onSelect: () =>
                askText({
                  title: "Rename Comparison",
                  label: "Title",
                  action: "Rename",
                  initial: c().title,
                  run: (title) => void rename.mutate({ id: props.id, title }),
                }),
            },
            {
              divider: true,
              label: "Delete…",
              danger: true,
              onSelect: () =>
                confirmAction({
                  title: "Delete Comparison",
                  action: "Delete",
                  danger: true,
                  body: "Its results stay in the gallery.",
                  run: () => void remove.mutate(props.id).then(props.back, noop),
                }),
            },
          ]}
          trigger={(p) => (
            <Button {...p} variant="ghost" label="More">
              <Icon of={Ellipsis} />
            </Button>
          )}
        />
      </header>
      <Show when={!desktop()}>
        <div class="px-2 pb-2">
          <Segmented<Layout>
            label="Layout"
            class="w-full"
            value={layout()}
            onChange={setLayout}
            options={LAYOUTS}
          />
        </div>
      </Show>
      <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-4">
        <Show
          when={layout() === "split"}
          fallback={
            <div
              class={
                layout() === "scroll"
                  ? "mx-auto flex max-w-3xl flex-col gap-4"
                  : [
                      "grid h-full gap-2",
                      variants().length > 2
                        ? "grid-cols-2 md:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]"
                        : "grid-cols-1 md:grid-cols-2",
                    ]
              }
            >
              <For each={variants()}>
                {(v, i) => (
                  <Side
                    variant={v}
                    index={i()}
                    item={itemOf(v)}
                    id={props.id}
                    winner={!!c().winnerId && v.mediaIds?.includes(c().winnerId!) === true}
                    tall={layout() === "scroll"}
                    onPick={() => pick(v)}
                  />
                )}
              </For>
            </div>
          }
        >
          <SplitView items={variants().map((v) => ({ v, m: itemOf(v) }))} />
        </Show>
      </div>
    </>
  );
}

function SplitView(props: { items: { v: CompareVariant; m?: Media }[] }) {
  const ready = () => props.items.filter((x): x is { v: CompareVariant; m: Media } => !!x.m);
  const [a, setA] = createSignal(0),
    [b, setB] = createSignal(1);
  const names = () => ready().map((x) => x.v.label);
  return (
    <Show when={ready().length > 1} fallback={<Empty>Split needs two finished sides.</Empty>}>
      <div class="flex h-full flex-col gap-2">
        <div class="flex justify-between gap-2">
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
            leftLabel={ready()[a()].v.label}
            rightLabel={ready()[b()]?.v.label ?? ""}
          />
        </div>
      </div>
    </Show>
  );
}

/** One side: its label, the result or its progress or failure, ratings and Pick Winner. */
function Side(props: {
  variant: CompareVariant;
  index: number;
  item?: Media;
  id: number;
  winner: boolean;
  tall: boolean;
  onPick: () => void;
}) {
  const navigate = useNavigate();
  const rating = useRating(),
    retry = useRetryVariant();
  const v = () => props.variant;
  return (
    <section
      class={[
        "flex min-h-0 flex-col overflow-hidden rounded-lg bg-surface",
        { "ring-2 ring-foreground": props.winner, "min-h-64": !props.tall },
      ]}
    >
      <div class="flex items-center gap-2 px-3 py-2 text-sm">
        <span class="grid size-6 shrink-0 place-items-center rounded-full bg-default text-xs tabular-nums">
          {props.index + 1}
        </span>
        <span class="min-w-0 flex-1 truncate font-medium">{v().label}</span>
        <Show when={props.winner}>
          <Icon of={Trophy} class="size-4 shrink-0" />
        </Show>
      </div>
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
                        ? `Running · ${Math.round(v().progress * 100)}%`
                        : "Unavailable"}
                    </span>
                    <Show when={v().status === "running"}>
                      <Progress
                        value={Math.round(v().progress * 100)}
                        label="Progress"
                        class="w-40"
                      />
                    </Show>
                  </>
                }
              >
                <span class="text-foreground">{v().error ?? "Failed"}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void retry.mutate({ id: props.id, position: v().position })}
                >
                  <Icon of={RotateCcw} />
                  Retry
                </Button>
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
              <Fitted item={m()} play />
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
