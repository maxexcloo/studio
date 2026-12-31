import { createMemo, For, Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { comparisonAt, sideNames } from "../../../app/viewer/viewer-link";
import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { sound } from "../../../lib/playback/sound";
import { ready } from "../../../queries/client/client";
import { useLoraTitles } from "../../../queries/library/library";
import { useModelName } from "../../../queries/models/models";
import { useComparison } from "../../../queries/plugins/compare";
import { LoadingState, Spinner } from "../../../ui/marks/empty";
import { showResults, showSides } from "../bars/strip";
import { bars } from "../stage/layout";
import { sidesOf } from "./compare-sides";
import { Fitted, SideFacts } from "./compare-split";

/**
 * What the comparison at the address `from`, which a viewer opened over, calls the side an item is;
 * a card in Dream names its own.
 */
export function useSideName(from: string | undefined) {
  const id = comparisonAt(from);
  if (!id) return (item: number) => (from?.startsWith("/dream") ? sideNames()?.(item) : undefined);
  const modelName = useModelName();
  const loraTitle = useLoraTitles();
  const comparison = useComparison(() => id);
  const named = createMemo(() => {
    const c = ready(comparison);
    return new Map(
      c ? sidesOf(c, modelName, loraTitle).map((side) => [side.media?.id, side.label]) : [],
    );
  });
  return (item: number) => named().get(item);
}

const sides = () => [...document.querySelectorAll<HTMLButtonElement>("[data-side]")];

/** Picks the nth side, as a click on it does; focus resting on a side follows the pick. */
const pickSide = (n: number) => {
  const side = sides()[n];
  side?.click();
  if (document.activeElement?.matches("[data-side]")) side?.focus();
};
/** Picks the neighbouring side; ← and → while the sides show together. */
const stepSide = (by: number) => pickSide(sides().findIndex((b) => b.ariaCurrent) + by);

/** The sides' keys: ← →, 1 – 9 and Z while the item has a comparison, else paging by `step`. */
export const sideShortcuts = (
  together: () => boolean,
  offered: () => boolean,
  step: (by: number) => void,
) => [
  {
    ...SHORTCUTS.Viewer.previous,
    run: () => (together() ? stepSide(-1) : step(-1)),
  },
  {
    ...SHORTCUTS.Viewer.next,
    run: () => (together() ? stepSide(1) : step(1)),
  },
  {
    ...SHORTCUTS.Viewer.side,
    run: (e: KeyboardEvent) => together() && pickSide(Number(e.key) - 1),
  },
  {
    ...SHORTCUTS.Viewer.sides,
    run: () => (together() ? showResults() : offered() && showSides()),
  },
];

/**
 * The item's comparison over the media: its sides side by side at equal height on desktop, a
 * swipe on phones, each named. A click picks a side, which the actions and Details then follow; a
 * double click shows it alone.
 */
export function CompareSides(props: { item: StoreMedia; onPick: (m: StoreMedia) => void }) {
  const modelName = useModelName();
  const loraTitle = useLoraTitles();
  const comparison = useComparison(() => props.item.comparisonId!);
  const sides = () => (ready(comparison) ? sidesOf(comparison.data!, modelName, loraTitle) : []);
  return (
    <div
      class="pointer-events-auto size-full bg-shade py-2"
      style={{
        "margin-top": `${bars().top}px`,
        height: `calc(100% - ${bars().top + bars().bottom}px)`,
      }}
    >
      <Show when={sides().length} fallback={<LoadingState label="Loading Comparison" />}>
        <div class="flex size-full snap-x snap-mandatory gap-2 no-scrollbar overflow-x-auto px-2 md:snap-none md:overflow-hidden md:px-4">
          <For each={sides()}>
            {(s, i) => (
              <button
                type="button"
                data-side
                disabled={!s.media}
                aria-label={`Pick ${s.label}`}
                aria-current={s.media?.id === props.item.id ? "true" : undefined}
                onClick={() => s.media && props.onPick(s.media)}
                onDblClick={showResults}
                class="group flex h-full w-full shrink-0 snap-center flex-col gap-1 rounded-lg p-1 text-on-media outline-none focus-visible:ring-2 focus-visible:ring-on-media md:w-auto md:min-w-0 md:flex-1 md:shrink"
              >
                <span class="flex max-w-full items-center self-center rounded-full px-2.5 py-0.5 text-sm font-medium group-aria-[current=true]:bg-on-media/20">
                  <span class="min-w-0 truncate">{s.label}</span>
                  <span class="shrink-0 font-normal whitespace-nowrap text-on-media/60 md:hidden">
                    {" "}
                    · {i() + 1} / {sides().length}
                  </span>
                </span>
                <SideFacts side={s} class="self-center text-xs text-on-media/60" />
                <span class="relative grid min-h-0 flex-1 place-items-center">
                  <Show when={s.media} fallback={<Spinner />}>
                    {(m) => (
                      <Fitted item={m()} play sound={!sound.muted && m().id === props.item.id} />
                    )}
                  </Show>
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
