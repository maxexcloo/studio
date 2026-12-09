import { useNavigate, useParams } from "@solidjs/router";
import { Portal, type JSX } from "@solidjs/web";
import { ArrowLeft, Ellipsis } from "lucide";
import { createMemo, createSignal, Errored, For, Loading, Show } from "solid-js";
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
} from "../../queries/compare";
import { useMediaList } from "../../queries/media";
import { Button } from "../../ui/button";
import { Empty, Loading as Busy } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Segmented } from "../../ui/segmented";
import { recreate } from "../composer/draft";
import { noop } from "../gallery/actions";
import { askText, confirmAction } from "../gallery/dialogs";
import { Side, SplitView } from "./side";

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
  const gone = (
    <Empty
      action={
        <Button variant="secondary" onClick={back}>
          Back
        </Button>
      }
    >
      This comparison no longer exists.
    </Empty>
  );
  return (
    <Portal>
      <div
        role="dialog"
        aria-label="Comparison"
        class="fixed inset-0 z-[45] flex flex-col bg-background pt-[env(safe-area-inset-top)] text-foreground"
      >
        <Errored fallback={gone}>
          <Loading fallback={<Busy label="Loading Comparison" />}>
            <Show when={comparison.data} fallback={gone}>
              {(c) => <Workspace id={c().id} back={back} />}
            </Show>
          </Loading>
        </Errored>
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
