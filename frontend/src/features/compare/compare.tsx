import { useNavigate, useParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { ArrowLeft, Ellipsis } from "lucide";
import { createMemo, Loading, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { leave } from "../../lib/back";
import { count } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";
import { desktop } from "../../lib/viewport";
import { useComparison, usePickWinner, useRetryVariant } from "../../queries/compare";
import { useLoraTitles } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { NoticeSlot } from "../../ui/notice-slot";
import { closeScreen, Screen } from "../../ui/screen";
import { Segmented } from "../../ui/segmented";
import { toast } from "../../ui/toast";
import { noop } from "../gallery/actions";
import { contrast } from "../gallery/differences";
import { page } from "../shell/pages";
import { openShortcuts } from "../shell/sheets";
import { useComparisonMenu } from "./menu";
import { useContinue } from "./side";
import { firstResults, sidesOf } from "./sides";
import { zoomSplit } from "./split";
import { Stage } from "./stage";

const list = (labels: string[]) => new Intl.ListFormat("en-AU").format(labels);

export type Layout = "sides" | "split" | "scroll";
const LAYOUT_NAMES: [Layout, string][] = [
  ["sides", "Side by Side"],
  ["split", "Split"],
  ["scroll", "Scroll"],
];
const LAYOUTS: { value: Layout; label: JSX.Element }[] = LAYOUT_NAMES.map(([value, label]) => ({
  value,
  label: <span class="whitespace-nowrap">{label}</span>,
}));
const [prefs, savePrefs] = persisted("compare", { layout: "sides" as Layout });

/** The layout choice as menu rows, for a phone's More menu. */
const layoutItems = (layout: Layout, set: (l: Layout) => void): MenuItem[] =>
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
  // Back to where it opened from, else the page beneath it.
  const exit = () => leave(() => navigate(`/${page()}`, { replace: true }));
  const back = () => closeScreen(exit);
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
    <Screen label="Comparison" routed onClose={exit}>
      <Guard what="the comparison" gone={gone}>
        <Loading fallback={<LoadingState label="Loading Comparison" />}>
          <Show when={comparison.data} fallback={gone}>
            {(c) => <Workspace id={c().id} back={back} />}
          </Show>
        </Loading>
      </Guard>
    </Screen>
  );
}

function Workspace(props: { id: number; back: () => void }) {
  const comparison = useComparison(() => props.id);
  const c = () => comparison.data!;
  const models = useModels();
  const loraTitle = useLoraTitles();
  const sides = createMemo(() =>
    sidesOf(c(), (id) => modelName(models.isSuccess ? models.data : undefined, id), loraTitle),
  );
  const retry = useRetryVariant();
  const pick = usePickWinner();
  const continueIn = useContinue();
  const menu = useComparisonMenu();
  const layout = () => prefs.layout,
    setLayout = (layout: Layout) => savePrefs({ layout });
  // What the sides differ in, which says more than one side's prompt where prompts differ.
  const differs = createMemo(() => {
    const results = firstResults(c());
    return results ? contrast(results).labels : [];
  });
  const summary = () =>
    [
      differs().length ? `Differs in ${list(differs())}` : "",
      c().title && !differs().includes("Prompt") ? c().prompt : "",
      count(c().variants?.length ?? 0, "Variant"),
      c().winnerId ? "Winner Picked" : "",
      c().archivedAt !== undefined ? "Archived" : c().status === "running" ? "Running" : "",
      c().seed ? `Seed ${c().seed}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const first = () => sides().find((s) => s.media)?.media;
  // Picking a winner offers to carry on from it.
  const pickWinner = (m: StoreMedia) =>
    void pick.mutate({ id: props.id, mediaId: m.id }).then(
      () =>
        toast.success("Winner picked", {
          action:
            m.kind === "image"
              ? { label: "Continue in Iterate", onClick: () => continueIn("iterate", m) }
              : { label: "Recreate in Composer", onClick: () => continueIn("create", m) },
        }),
      noop,
    );
  const canPick = () => c().archivedAt === undefined && sides().filter((s) => s.media).length > 1;
  const clearWinner = () => void pick.mutate({ id: props.id }).catch(noop);
  // Picking the winner again clears it.
  const toggleWinner = (m: StoreMedia) => (m.id === c().winnerId ? clearWinner() : pickWinner(m));

  const k = SHORTCUTS.Compare;
  // A screen takes every key, so it answers ? itself.
  useShortcuts("Compare", [
    {
      ...k.pick,
      run: (e) => {
        const m = sides()[Number(e.key) - 1]?.media;
        if (m && canPick()) toggleWinner(m);
      },
    },
    { ...k.clear, run: () => c().winnerId && canPick() && clearWinner() },
    { ...k.zoomIn, run: () => zoomSplit(1.5) },
    { ...k.zoomOut, run: () => zoomSplit(1 / 1.5) },
    { ...k.fit, run: () => zoomSplit(0) },
    { ...k.back, run: () => props.back() },
    { ...SHORTCUTS.Studio.help, run: openShortcuts },
  ]);

  return (
    <>
      <header class="flex shrink-0 items-center gap-2 px-2 py-2 md:px-4">
        <Button variant="ghost" label="Back" onClick={() => props.back()}>
          <Icon of={ArrowLeft} />
        </Button>
        <NoticeSlot class="flex-1">
          <div class="min-w-0 flex-1">
            <h1 class="truncate text-base font-medium">
              {c().title || (differs().includes("Prompt") ? "" : c().prompt) || "Comparison"}
            </h1>
            <p class="truncate text-xs text-muted tabular-nums">{summary()}</p>
          </div>
        </NoticeSlot>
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
          lone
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
        layout={layout()}
        winnerId={c().winnerId}
        onPick={canPick() ? toggleWinner : undefined}
        onRetry={(s) => retry.mutate({ id: props.id, position: s.variant.position })}
      />
    </>
  );
}
