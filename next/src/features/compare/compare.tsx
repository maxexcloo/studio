import { useNavigate, useParams } from "@solidjs/router";
import { Portal, type JSX } from "@solidjs/web";
import { ArrowLeft, Ellipsis } from "lucide";
import { createMemo, createSignal, Errored, Loading, Show } from "solid-js";

import type { Media } from "../../api/media";
import { count } from "../../lib/format";
import { useShortcuts } from "../../lib/shortcuts";
import { desktop } from "../../lib/viewport";
import { useComparison, usePickWinner, useRetryVariant } from "../../queries/compare";
import { useMediaList } from "../../queries/media";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Empty, Loading as Busy } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Segmented } from "../../ui/segmented";
import { useComparisonMenu } from "./menu";
import { type Side as SideOf, sidesOf } from "./sides";
import { Stage } from "./stage";

export type Layout = "sides" | "split" | "scroll";
export const LAYOUTS: { value: Layout; label: JSX.Element }[] = [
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
  const comparison = useComparison(() => props.id);
  const c = () => comparison.data!;
  const models = useModels();
  const sides = createMemo(() =>
    sidesOf(c(), (id) => modelName(models.isSuccess ? models.data : undefined, id)),
  );
  const media = useMediaList(() => ({
    ids:
      sides()
        .flatMap((s) => (s.mediaId ? [s.mediaId] : []))
        .join(",") || "0",
  }));
  const byId = createMemo(
    () => new Map((media.data?.pages.flatMap((p) => p.items ?? []) ?? []).map((m) => [m.id, m])),
  );
  const itemOf = (s: SideOf) => byId().get(s.mediaId ?? -1);
  const winner = usePickWinner(),
    retry = useRetryVariant();
  const menu = useComparisonMenu();
  const [layout, setLayout] = createSignal<Layout>("sides");
  const pick = (s: SideOf) => {
    if (s.mediaId)
      void winner.mutate({
        id: props.id,
        mediaId: c().winnerId === s.mediaId ? undefined : s.mediaId,
      });
  };
  const summary = () =>
    [
      count(c().variants?.length ?? 0, "Variant"),
      c().archivedAt !== undefined
        ? "Archived"
        : c().winnerId
          ? "Winner Picked"
          : c().status === "running"
            ? "Running"
            : "No Winner Yet",
      c().seed ? `Seed ${c().seed}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const first = () =>
    sides()
      .map(itemOf)
      .find((m): m is Media => !!m);

  useShortcuts("Compare", [
    ...Array.from({ length: 9 }, (_, i) => ({
      keys: String(i + 1),
      label: i ? `Pick Side ${i + 1}` : "Pick Side 1 (1–9)",
      run: () => {
        const s = sides()[i];
        if (s) pick(s);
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
          <h1 class="truncate text-base font-medium">{c().title || c().prompt || "Comparison"}</h1>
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
          items={menu(c(), first(), props.back)}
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
      <Stage
        sides={sides()}
        itemOf={itemOf}
        layout={layout()}
        winnerId={c().winnerId}
        onPick={pick}
        onRetry={(s) => void retry.mutate({ id: props.id, position: s.variant.position })}
      />
    </>
  );
}
