import { For, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { SHORTCUTS } from "../../lib/shortcuts";
import { sound } from "../../lib/sound";
import { ready } from "../../queries/client";
import { useComparison } from "../../queries/compare";
import { useLoraTitles } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { LoadingState, Spinner } from "../../ui/empty";
import { sidesOf } from "../compare/sides";
import { Fitted } from "../compare/split";
import { bars } from "./layout";
import { showSides } from "./strip";

const sides = () => [...document.querySelectorAll<HTMLButtonElement>("[data-side]")];
const current = () => sides().findIndex((b) => b === document.activeElement || b.ariaCurrent);

/** Moves focus to the neighbouring side; ← and → while the sides show together. */
const stepSide = (by: number) =>
  sides()
    .at(Math.max(0, Math.min(sides().length - 1, current() + by)))
    ?.focus();
/** Shows the nth side alone, as a click on it does. */
const pickSide = (n: number) => sides()[n - 1]?.click();
/** Shows the focused side, or the current one, alone. */
const soloSide = () => sides()[current()]?.click();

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
    run: (e: KeyboardEvent) => together() && pickSide(Number(e.key)),
  },
  {
    ...SHORTCUTS.Viewer.sides,
    run: () => (together() ? soloSide() : offered() && showSides()),
  },
];

/**
 * The item's comparison over the media: its sides side by side at equal height on desktop, a
 * swipe on phones, each named. Choosing a side opens it alone.
 */
export function CompareSides(props: { item: StoreMedia; onPick: (m: StoreMedia) => void }) {
  const models = useModels();
  const loraTitle = useLoraTitles();
  const comparison = useComparison(() => props.item.comparisonId!);
  const sides = () =>
    ready(comparison)
      ? sidesOf(comparison.data!, (id) => modelName(ready(models), id), loraTitle)
      : [];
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
                aria-label={`Show ${s.label}`}
                aria-current={s.media?.id === props.item.id ? "true" : undefined}
                onClick={() => s.media && props.onPick(s.media)}
                class="group flex h-full w-full shrink-0 snap-center flex-col gap-1 rounded-lg p-1 text-on-media outline-none focus-visible:ring-2 focus-visible:ring-on-media md:w-auto md:min-w-0 md:flex-1 md:shrink"
              >
                <span class="self-center truncate rounded-full px-2.5 py-0.5 text-sm font-medium group-aria-[current=true]:bg-on-media/20">
                  {s.label}
                  <span class="font-normal text-on-media/60 md:hidden">
                    {" "}
                    · {i() + 1} / {sides().length}
                  </span>
                </span>
                <span class="grid min-h-0 flex-1 place-items-center">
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
