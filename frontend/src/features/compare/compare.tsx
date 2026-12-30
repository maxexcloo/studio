import { useNavigate, useParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { Save, X } from "lucide";
import { createMemo, Loading, Show } from "solid-js";

import type { CompareComparison, StoreMedia } from "../../api/types.gen";
import { newTrailPath } from "../../app/openers/trails";
import { Guard } from "../../app/pages/guard";
import { page } from "../../app/pages/pages";
import { openShortcuts } from "../../app/pages/sheets";
import { useOpenComposer } from "../../app/viewer/over";
import { leave } from "../../lib/history/back";
import { SHORTCUTS } from "../../lib/keys/shortcut-keys";
import { useShortcuts } from "../../lib/keys/shortcuts";
import { persisted } from "../../lib/saved/persisted";
import { desktop } from "../../lib/screen/viewport";
import { count } from "../../lib/values/format";
import { isAdmin, useMe } from "../../queries/account/settings";
import { noop } from "../../queries/client/client";
import { useLoraTitles } from "../../queries/library/library";
import { useModelName } from "../../queries/models/models";
import { useComparison } from "../../queries/plugins/compare";
import { Button } from "../../ui/buttons/button";
import { Segmented } from "../../ui/buttons/segmented";
import { closeScreen, Screen } from "../../ui/layers/screen";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { Menu, type MenuItem, MoreButton } from "../../ui/menus/menu";
import { group } from "../../ui/menus/menu-items";
import { NoticeSlot } from "../../ui/notices/notice-slot";
import { toast } from "../../ui/notices/toast";
import { recreate } from "../composer/draft/draft";
import { contrast } from "../gallery/tile/contrast";
import { firstResults, sidesOf, strengthOf } from "../viewer/compare/compare-sides";
import { zoomFit, zoomIn, zoomOut } from "../viewer/compare/compare-split";
import { matrixOf } from "./grid";
import { useComparisonMenu } from "./menu";
import { useContinueComparison, usePickWinner, useRetryVariant, useSaveStrength } from "./queries";
import { Stage } from "./stage";

const list = (labels: string[]) => new Intl.ListFormat("en-AU").format(labels);

export type Layout = "grid" | "split";
const LAYOUT_NAMES: [Layout, string][] = [
  ["grid", "Grid"],
  ["split", "Split"],
];
const LAYOUTS: { value: Layout; label: JSX.Element }[] = LAYOUT_NAMES.map(([value, label]) => ({
  value,
  label: <span class="whitespace-nowrap">{label}</span>,
}));
const [prefs, savePrefs] = persisted("compare", { layout: "grid" as Layout });

/** The layout choice as menu rows, for a phone's More menu. */
const layoutItems = (layout: Layout, set: (l: Layout) => void): MenuItem[] =>
  LAYOUT_NAMES.map(([value, label], i) => ({
    section: i ? undefined : "Layout",
    label,
    checked: layout === value,
    onSelect: () => set(value),
  }));

/** Saves a winning side's strength as its LoRA's default, for an administrator; nothing for any other side. */
function useSaveDefault() {
  const me = useMe(),
    titleOf = useLoraTitles(),
    save = useSaveStrength();
  return (c: CompareComparison, mediaId = c.winnerId) => {
    const won = strengthOf(c, mediaId),
      title = won && titleOf(won.name);
    if (!won || !title || !isAdmin(me)) return undefined;
    return () =>
      void save.mutate(won).then(
        () => toast.success(`${title} now starts at ${won.strength}`),
        () => {},
      );
  };
}

/** A comparison of variants, all in a grid or two split by a divider. */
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
          Close
        </Button>
      }
    >
      Comparison Not Found
    </Empty>
  );
  return (
    <Screen label="Comparison" routed place={params.id} onClose={exit}>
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
  const modelName = useModelName();
  const loraTitle = useLoraTitles();
  const sides = createMemo(() => sidesOf(c(), modelName, loraTitle));
  const matrix = createMemo(() => matrixOf(c(), sides()));
  const held = () => (c().variants ?? []).filter((v) => v.status === "held").length;
  const retry = useRetryVariant();
  const resume = useContinueComparison();
  const pick = usePickWinner();
  const navigate = useNavigate();
  const openComposer = useOpenComposer();
  const menu = useComparisonMenu();
  const saveDefault = useSaveDefault();
  const items = (): MenuItem[] => {
    const save = saveDefault(c());
    return menu(
      c(),
      first(),
      props.back,
      save
        ? [
            {
              label: "Save Default Strength",
              description: "Sets everyone's to the winner's.",
              icon: <Icon of={Save} />,
              onSelect: save,
            },
          ]
        : [],
    );
  };
  // Any other saved layout is one the grid replaced.
  const layout = (): Layout => (prefs.layout === "split" ? "split" : "grid"),
    setLayout = (layout: Layout) => savePrefs({ layout });
  // What the sides differ in, which says more than one side's prompt where prompts differ.
  const differs = createMemo(() => {
    const results = firstResults(c());
    return results ? contrast(results).labels : [];
  });
  const summary = () =>
    [
      differs().length ? `Differs in ${list(differs())}` : "",
      count(c().variants?.length ?? 0, "Variant"),
      held() ? `${held()} Waiting for Your Pick` : "",
      c().winnerId ? "Winner Picked" : "",
      c().archivedAt !== undefined ? "Archived" : c().status === "running" ? "Running" : "",
      c().seed ? `Seed ${c().seed}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const first = () => sides().find((s) => s.media)?.media;
  // Picking a winner offers to keep its LoRA's strength, else to carry on from it.
  const pickWinner = (m: StoreMedia) => {
    const save = saveDefault(c(), m.id);
    void pick.mutate({ id: props.id, mediaId: m.id }).then(
      () =>
        toast.success("Winner picked", {
          action: save
            ? { label: "Save Default Strength", onClick: save }
            : m.kind === "image"
              ? {
                  label: "Continue in Iterate",
                  onClick: () => navigate(newTrailPath(m.id)),
                }
              : {
                  label: "Recreate in Composer",
                  onClick: () => {
                    recreate(m);
                    openComposer();
                  },
                },
        }),
      noop,
    );
  };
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
    // One key: Split's Fit, as the viewer's, and Grid's Clear Winner.
    {
      ...k.clear,
      run: () => (layout() === "split" ? zoomFit() : c().winnerId && canPick() && clearWinner()),
    },
    // Listed only: the row above answers the key.
    k.fit,
    { ...k.zoomIn, run: zoomIn },
    { ...k.zoomOut, run: zoomOut },
    { ...k.back, run: () => props.back() },
    { ...SHORTCUTS.Studio.help, run: openShortcuts },
  ]);

  return (
    <>
      <header class="flex shrink-0 items-center gap-2 py-2 ps-4 pe-2 md:px-4">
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
          items={desktop() ? items() : [...layoutItems(layout(), setLayout), ...group(items())]}
          trigger={(p) => <MoreButton {...p} />}
        />
        <Button variant="ghost" label="Close" onClick={() => props.back()}>
          <Icon of={X} />
        </Button>
      </header>
      <Stage
        sides={sides()}
        layout={layout()}
        matrix={matrix()}
        onContinue={
          c().archivedAt === undefined
            ? (models) =>
                resume.mutate({ id: props.id, models }).catch((e: Error) => {
                  toast.error(e.message);
                })
            : undefined
        }
        winnerId={c().winnerId}
        onPick={canPick() ? toggleWinner : undefined}
        onRetry={(s) => retry.mutate({ id: props.id, position: s.variant.position })}
      />
    </>
  );
}
