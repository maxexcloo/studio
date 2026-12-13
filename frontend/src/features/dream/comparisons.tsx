import { For, Show } from "solid-js";

import { dreamComparison, useWaitingComparisons } from "../../queries/compare";
import { Empty } from "../../ui/empty";
import { ComparisonCard, comparisonGrid } from "../compare/card";

/** Comparisons: Dream's cards with more than one result, oldest first, each judged on its own page. */
export function Comparisons() {
  const waiting = useWaitingComparisons(() => true);
  const cards = () => (waiting.isSuccess ? (waiting.data ?? []) : []);
  return (
    <div class="mx-auto flex w-full max-w-5xl flex-1 flex-col px-(--page-inset) pb-8">
      <Show when={cards().length} fallback={<Empty>No comparisons waiting.</Empty>}>
        <div class={comparisonGrid}>
          <For each={cards()}>
            {(c) => <ComparisonCard c={dreamComparison(c)} href={`/compare/dream/${c.id}`} />}
          </For>
        </div>
      </Show>
    </div>
  );
}
