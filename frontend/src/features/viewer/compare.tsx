import { For, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { useComparison } from "../../queries/compare";
import { modelName, useModels } from "../../queries/models";
import { Spinner } from "../../ui/empty";
import { sidesOf } from "../compare/sides";
import { Fitted } from "../compare/split";
import { ready } from "./rows";

/**
 * The item's comparison over the media: its sides side by side at equal height on desktop, a
 * swipe on phones, each named. Choosing a side opens it alone.
 */
export function CompareSides(props: { item: StoreMedia; onPick: (m: StoreMedia) => void }) {
  const models = useModels();
  const comparison = useComparison(() => props.item.comparisonId!);
  const sides = () =>
    ready(comparison) ? sidesOf(comparison.data!, (id) => modelName(ready(models), id)) : [];
  return (
    <div class="pointer-events-auto size-full bg-black pt-[calc(3.5rem+env(safe-area-inset-top))] pb-32 md:pt-16 md:pb-36">
      <Show when={sides().length} fallback={<Spinner class="mx-auto mt-24" />}>
        <div class="flex size-full snap-x snap-mandatory gap-2 overflow-x-auto px-2 [scrollbar-width:none] md:snap-none md:overflow-hidden md:px-4">
          <For each={sides()}>
            {(s, i) => (
              <button
                type="button"
                disabled={!s.media}
                aria-label={`Show ${s.label}`}
                aria-current={s.media?.id === props.item.id ? "true" : undefined}
                onClick={() => s.media && props.onPick(s.media)}
                class="group flex h-full w-full shrink-0 snap-center flex-col gap-1 rounded-lg p-1 text-white outline-none focus-visible:ring-2 focus-visible:ring-white md:w-auto md:min-w-0 md:flex-1 md:shrink"
              >
                <span class="self-center truncate rounded-full px-2.5 py-0.5 text-sm font-medium group-aria-[current=true]:bg-white/20">
                  {s.label}
                  <span class="font-normal text-white/60 md:hidden">
                    {" "}
                    · {i() + 1} / {sides().length}
                  </span>
                </span>
                <span class="grid min-h-0 flex-1 place-items-center">
                  <Show when={s.media} fallback={<Spinner />}>
                    {(m) => <Fitted item={m()} play />}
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
