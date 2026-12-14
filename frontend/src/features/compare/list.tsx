import { useLocation, useSearchParams } from "@solidjs/router";
import { Ellipsis } from "lucide";
import { createEffect, createMemo, For, onCleanup, Show } from "solid-js";

import { useComparisonList } from "../../queries/compare";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Segmented } from "../../ui/segmented";
import { choices, choose, type Kind, RATING_OPTIONS } from "../gallery/state";
import { ComparisonCard, comparisonGrid, comparisonMedia } from "./card";
import { useComparisonMenu } from "./menu";

// A comparison has no Unrated filter: it is Liked, Disliked or neither.
const SHOWS = [
  { value: "", label: "Any" },
  ...RATING_OPTIONS.filter((o) => o.value !== "neutral"),
  { value: "archived", label: "Archived" },
];

/** The Comparisons view: a card per saved comparison. */
export function Comparisons(props: { kind: Kind }) {
  const menu = useComparisonMenu();
  // The search and the Show choice live in the address, so a reload or link keeps them.
  const [params, setParams] = useSearchParams<{ q?: string; show?: string }>();
  const location = useLocation();
  const show = () => params.show ?? "";
  const setShow = (v: string) => setParams({ show: v || undefined }, { replace: true });
  let first = true;
  createEffect(
    () => choices(props.kind).q.trim(),
    (q) => {
      const linked = first && params.q;
      first = false;
      if (linked) choose(props.kind, { q: linked });
      else if (q !== (params.q ?? "")) setParams({ q: q || undefined }, { replace: true });
    },
  );
  const path = location.pathname;
  onCleanup(() => {
    if (location.pathname === path) setParams({ q: undefined, show: undefined }, { replace: true });
  });
  const q = () => choices(props.kind).q.trim();
  const list = useComparisonList(() => ({
    q: q() || undefined,
    sort: choices(props.kind).runSort === "newest" ? undefined : choices(props.kind).runSort,
    verdict: show() === "star" || show() === "hide" ? show() : undefined,
    archived: show() === "archived" ? "true" : undefined,
    kind: props.kind,
  }));
  const mine = createMemo(() => list.data?.pages.flatMap((p) => p.comparisons ?? []) ?? []);
  const unfiltered = () => !q() && !show();
  return (
    <div class="flex flex-1 flex-col space-y-4">
      <div class="px-2 md:px-0">
        <Segmented label="Show" value={show()} onChange={setShow} options={SHOWS} />
      </div>
      <Show
        when={mine().length}
        fallback={
          <Empty>
            {unfiltered()
              ? "No comparisons yet. Compare from the composer's Compare chip or an item's Recreate menu."
              : "No comparisons match."}
          </Empty>
        }
      >
        <div class={`${comparisonGrid} px-2 md:px-0`}>
          <For each={mine()}>
            {(c) => (
              <ComparisonCard
                c={c}
                href={`/compare/${c.id}`}
                menu={
                  <Menu
                    label="Comparison"
                    items={menu(c, comparisonMedia(c)[0])}
                    trigger={(t) => (
                      <Button {...t} variant="ghost" label="More">
                        <Icon of={Ellipsis} />
                      </Button>
                    )}
                  />
                }
              />
            )}
          </For>
        </div>
      </Show>
      <Show when={list.hasNextPage}>
        <div class="flex justify-center">
          <Button
            variant="secondary"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            Load More
          </Button>
        </div>
      </Show>
    </div>
  );
}
