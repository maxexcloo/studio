import { useNavigate, useParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { ArrowLeft, Ellipsis } from "lucide";
import { createMemo, createSignal, Errored, Loading, Show } from "solid-js";
import type { StoreMedia } from "studio-web/types";

import { count } from "../../lib/format";
import { useShortcuts } from "../../lib/shortcuts";
import { desktop } from "../../lib/viewport";
import { useComparison, usePickWinner, useRetryVariant } from "../../queries/compare";
import { useItems } from "../../queries/media";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { Screen } from "../../ui/screen";
import { Segmented } from "../../ui/segmented";
import { useComparisonMenu } from "./menu";
import { type Side as SideOf, sidesOf } from "./sides";
import { Stage } from "./stage";

export type Layout = "sides" | "split" | "scroll";
const LAYOUT_NAMES: [Layout, string][] = [
  ["sides", "Side by Side"],
  ["split", "Split"],
  ["scroll", "Scroll"],
];
export const LAYOUTS: { value: Layout; label: JSX.Element }[] = LAYOUT_NAMES.map(
  ([value, label]) => ({ value, label: <span class="whitespace-nowrap">{label}</span> }),
);
/** The layout choice as menu rows, for a phone's More menu. */
export const layoutItems = (layout: Layout, set: (l: Layout) => void): MenuItem[] =>
  LAYOUT_NAMES.map(([value, label], i) => ({
    section: i ? undefined : "Layout",
    label,
    checked: layout === value,
    onSelect: () => set(value),
  }));

/** A comparison of variants side by side, split by a divider, or one under another. */
export default function Compare() {
  const params = useParams();
  const navigate = useNavigate();
  const comparison = useComparison(() => Number(params.id));
  const back = () => navigate("/images");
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
    <Screen label="Comparison" onClose={back}>
      <Errored fallback={gone}>
        <Loading fallback={<LoadingState label="Loading Comparison" />}>
          <Show when={comparison.data} fallback={gone}>
            {(c) => <Workspace id={c().id} back={back} />}
          </Show>
        </Loading>
      </Errored>
    </Screen>
  );
}

function Workspace(props: { id: number; back: () => void }) {
  const comparison = useComparison(() => props.id);
  const c = () => comparison.data!;
  const models = useModels();
  const sides = createMemo(() =>
    sidesOf(c(), (id) => modelName(models.isSuccess ? models.data : undefined, id)),
  );
  const media = useItems(() => sides().flatMap((s) => (s.mediaId ? [s.mediaId] : [])));
  const byId = createMemo(() => new Map((media.data ?? []).map((m) => [m.id, m])));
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
      c().title ? c().prompt : "",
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
      .find((m): m is StoreMedia => !!m);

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
        <Show when={desktop()}>
          <Segmented<Layout>
            label="Layout"
            value={layout()}
            onChange={setLayout}
            options={LAYOUTS}
          />
        </Show>
        <Menu
          label="Comparison"
          items={
            desktop()
              ? menu(c(), first(), props.back)
              : [
                  ...layoutItems(layout(), setLayout),
                  ...menu(c(), first(), props.back).map((item, i) =>
                    i ? item : { ...item, divider: true },
                  ),
                ]
          }
          trigger={(p) => (
            <Button {...p} variant="ghost" label="More">
              <Icon of={Ellipsis} />
            </Button>
          )}
        />
      </header>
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
