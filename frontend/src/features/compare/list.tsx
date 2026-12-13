import { useLocation, useNavigate, useSearchParams } from "@solidjs/router";
import { Ellipsis, Trophy } from "lucide";
import { createEffect, createMemo, For, onCleanup, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { CompareComparison, StoreMedia } from "../../api/types.gen";
import { ago, count } from "../../lib/format";
import { dreamComparison, useComparisonList, useWaitingComparisons } from "../../queries/compare";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Segmented } from "../../ui/segmented";
import { choices, choose, type Kind } from "../gallery/state";
import { useComparisonMenu } from "./menu";

const grid =
  "grid grid-cols-2 gap-3 px-2 md:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] md:px-0";
const SHOWS = [
  { value: "", label: "All" },
  { value: "star", label: "Liked" },
  { value: "hide", label: "Disliked" },
  { value: "archived", label: "Archived" },
];

/** The Comparisons view: Dream's comparisons waiting for a verdict, then a card per saved one. */
export function Comparisons(props: { kind: Kind }) {
  const navigate = useNavigate();
  const me = useMe();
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
  const waiting = useWaitingComparisons(
    () => props.kind === "image" && unfiltered() && hasPlugin(me, "dream"),
  );
  const shown = () =>
    unfiltered() ? (waiting.isSuccess ? (waiting.data ?? []) : []).map(dreamComparison) : [];
  const media = (c: CompareComparison): StoreMedia[] =>
    [...(c.variants ?? [])]
      .sort(
        (a, b) =>
          Number(b.media?.some((m) => m.id === c.winnerId)) -
          Number(a.media?.some((m) => m.id === c.winnerId)),
      )
      .flatMap((v) => v.media ?? []);
  const Card = (p: { c: CompareComparison; dream?: boolean }) => (
    <div class="group relative space-y-2">
      <button
        type="button"
        onClick={() => navigate(p.dream ? `/compare/dream/${p.c.id}` : `/compare/${p.c.id}`)}
        class="block w-full space-y-2 text-left"
      >
        <div class="grid aspect-4/3 grid-flow-col gap-0.5 overflow-hidden rounded-md bg-default">
          <For each={media(p.c).slice(0, 3)}>
            {(m) => <img src={thumbUrl(m)} alt="" loading="lazy" class="size-full object-cover" />}
          </For>
        </div>
        <div class="px-0.5 pr-8">
          <p class="flex items-center gap-1.5 truncate text-sm font-medium group-hover:underline">
            <Show when={p.c.winnerId}>
              <Icon of={Trophy} class="size-3.5 shrink-0 text-muted" />
            </Show>
            {p.c.title || p.c.prompt}
          </p>
          <p class="truncate text-xs text-muted">
            {count(p.c.variants?.length ?? 0, "Variant")} ·{" "}
            {p.c.status === "running" || p.c.status === "queued"
              ? "Running"
              : p.c.status === "failed"
                ? "Failed"
                : ago(p.c.createdAt)}
          </p>
        </div>
      </button>
      <Show when={!p.dream}>
        <div class="absolute right-0 bottom-0">
          <Menu
            label="Comparison"
            items={menu(p.c, media(p.c)[0])}
            trigger={(t) => (
              <Button {...t} variant="ghost" label="More">
                <Icon of={Ellipsis} />
              </Button>
            )}
          />
        </div>
      </Show>
    </div>
  );
  return (
    <div class="flex flex-1 flex-col space-y-4">
      <div class="px-2 md:px-0">
        <Segmented label="Show" value={show()} onChange={setShow} options={SHOWS} />
      </div>
      <Show when={shown().length}>
        <section aria-labelledby="dream-waiting" class="space-y-2">
          <h2 id="dream-waiting" class="px-2 text-sm font-semibold md:px-0">
            Waiting From Dream
          </h2>
          <div class={grid}>
            <For each={shown()}>{(c) => <Card c={c} dream />}</For>
          </div>
        </section>
      </Show>
      <Show
        when={mine().length}
        fallback={
          <Show when={!shown().length}>
            <Empty>
              {unfiltered()
                ? "No comparisons yet. Compare from the composer's Compare chip or an item's Recreate menu."
                : "No comparisons match."}
            </Empty>
          </Show>
        }
      >
        <div class={grid}>
          <For each={mine()}>{(c) => <Card c={c} />}</For>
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
