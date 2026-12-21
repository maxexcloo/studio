import { useNavigate, useParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { ArrowLeft, Ellipsis } from "lucide";
import { createMemo, Loading, Show } from "solid-js";

import { leave } from "../../lib/back";
import { count } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";
import { desktop } from "../../lib/viewport";
import { useComparison, useRetryVariant } from "../../queries/compare";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { Screen } from "../../ui/screen";
import { Segmented } from "../../ui/segmented";
import { contrast } from "../gallery/differences";
import { page } from "../shell/pages";
import { openShortcuts } from "../shell/sheets";
import { useComparisonMenu } from "./menu";
import { firstResults, sidesOf } from "./sides";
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
  const back = () => leave(() => navigate(`/${page()}`, { replace: true }));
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
    <Screen label="Comparison" routed onClose={back}>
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
  const sides = createMemo(() =>
    sidesOf(c(), (id) => modelName(models.isSuccess ? models.data : undefined, id)),
  );
  const retry = useRetryVariant();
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
      c().archivedAt !== undefined ? "Archived" : c().status === "running" ? "Running" : "",
      c().seed ? `Seed ${c().seed}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const first = () => sides().find((s) => s.media)?.media;

  const k = SHORTCUTS.Compare;
  // A screen takes every key, so it answers ? itself.
  useShortcuts("Compare", [
    { ...k.back, run: () => props.back() },
    { ...SHORTCUTS.Studio.help, run: openShortcuts },
  ]);

  return (
    <>
      <header class="flex shrink-0 items-center gap-2 px-2 py-2 md:px-4">
        <Button variant="ghost" label="Back" onClick={() => props.back()}>
          <Icon of={ArrowLeft} />
        </Button>
        <div class="min-w-0 flex-1">
          <h1 class="truncate text-base font-medium">
            {c().title || (differs().includes("Prompt") ? "" : c().prompt) || "Comparison"}
          </h1>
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
        layout={layout()}
        onRetry={(s) => void retry.mutate({ id: props.id, position: s.variant.position })}
      />
    </>
  );
}
