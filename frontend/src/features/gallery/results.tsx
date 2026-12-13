import { createEffect, createMemo, lazy, Loading, Match, Show, Switch } from "solid-js";

import { warmPlaceholders } from "../../api/media";
import type { StoreJob } from "../../api/types.gen";
import { dayLabel } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { useQueueJobs, usePreviews } from "../../queries/jobs";
import { useItems, useMediaList } from "../../queries/media";
import { useModels } from "../../queries/models";
import { hasPlugin, useMe, usePreferences } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { stale } from "../queue/model";
import { page } from "../shell/pages";
import { warmPages } from "../shell/warm";
import { differences } from "./differences";
import { Grid } from "./grid";
import { GalleryKeys } from "./keys";
import type { Cell } from "./layout";
import { NothingYet } from "./nothing-yet";
import { Scrubber } from "./scrubber";
import { selecting } from "./selection-state";
import {
  activeCount,
  choices,
  clearFilters,
  filterOf,
  listsWork,
  setTransient,
  transient,
  type Kind,
} from "./state";

const SelectionBar = lazy(() => import("./selection").then((m) => ({ default: m.SelectionBar })));
const Review = lazy(() => import("../dream/review").then((m) => ({ default: m.Review })));
const ACTIVE = ["queued", "running", "cancelling", "failed"];
const upscaling = (j: StoreJob) => j.action === "upscale" && j.status !== "failed";

/** The grid of results, with work tiles leading Today, the date scrubber and the selection bar. */
export function Results(props: {
  kind: Kind;
  scroller: HTMLElement;
  search: () => HTMLInputElement | undefined;
  days: { period: string; items: number }[];
}) {
  const c = () => choices(props.kind);
  const ids = () => (transient(props.kind).ids ?? "").split(",").map(Number).filter(Boolean);
  const list = useMediaList(() => filterOf(props.kind, c(), transient(props.kind)));
  const listed = useItems(ids);
  const jumped = () => transient(props.kind).jump;
  // Items newer than a date jump, oldest first from the jump; without a jump this is the main list's own (cached) query.
  const newer = useMediaList(() => {
    const t = transient(props.kind);
    return t.jump
      ? {
          ...filterOf(props.kind, c(), { ...t, jump: undefined }),
          from: String(t.jump.until + 1),
          sort: "oldest",
        }
      : filterOf(props.kind, c(), t);
  });
  const me = useMe();
  // Once this page has settled and the browser is idle, the other pages' data is fetched.
  createEffect(
    () => list.isSuccess && me.isSuccess,
    (ready) => (ready ? warmPages(hasPlugin(me, "dream")) : undefined),
  );
  const jobs = useQueueJobs(),
    previews = usePreviews(),
    prefs = usePreferences(),
    models = useModels();
  const trash = () => c().view === "trash";
  const items = createMemo(() =>
    (ids().length
      ? (listed.data ?? [])
      : [
          ...(jumped() ? (newer.data?.pages.flatMap((p) => p.items ?? []) ?? []).reverse() : []),
          ...(list.data?.pages.flatMap((p) => p.items ?? []) ?? []),
        ]
    ).filter((m) => (trash() ? !!m.deletedAt : !m.deletedAt)),
  );
  createEffect(items, warmPlaceholders);
  // Dream's own work stays in Dream: its results join the gallery only once kept.
  const work = createMemo(() =>
    (listsWork(props.kind) ? (jobs.isSuccess ? (jobs.data ?? []) : []) : []).filter(
      (j) =>
        j.kind === props.kind &&
        j.origin !== "dream" &&
        ACTIVE.includes(j.status) &&
        !upscaling(j) &&
        !stale(j) &&
        (c().generating || j.status === "failed"),
    ),
  );
  // An upscale shows on the tile it upscales, not as a tile of its own.
  const upscales = createMemo(
    () =>
      new Map(
        (jobs.isSuccess ? (jobs.data ?? []) : [])
          .filter((j) => upscaling(j) && j.parentId && ACTIVE.includes(j.status))
          .map((j) => [j.parentId!, j]),
      ),
  );
  const cells = createMemo((): Cell[] => [
    ...work().flatMap((job) => {
      const [w, h] = (job.requestSummary?.aspectRatio || "1:1").split(":").map(Number);
      // A job shows a tile per result it will make; a failed one, a single tile.
      return Array.from(
        {
          length:
            job.kind === "video" || job.status === "failed" ? 1 : (job.requestSummary?.count ?? 1),
        },
        (_, index) => ({
          type: "work" as const,
          job,
          index,
          ratio: w / h || 1,
        }),
      );
    }),
    ...items().map((item) => ({ type: "media" as const, item })),
  ]);
  const lines = createMemo(() => differences(cells(), models.isSuccess ? models.data : undefined));
  let grid: { scrollToDay: (day: string) => boolean } | undefined;
  const more = () => {
    if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
  };
  const moreNewer = () => {
    if (jumped() && newer.hasNextPage && !newer.isFetchingNextPage) void newer.fetchNextPage();
  };
  // A day not yet loaded restarts the list there, with newer items paging in above.
  const jump = (day: string) => {
    if (grid?.scrollToDay(day)) return;
    if (c().sort !== "newest") return;
    const [y, m, d] = day.split("-").map(Number);
    setTransient(props.kind, {
      ...transient(props.kind),
      jump: {
        day,
        until: new Date(y, m - 1, d + 1).getTime() - 1,
        label: dayLabel(new Date(y, m - 1, d).getTime()),
      },
    });
    props.scroller.scrollTo({ top: 0 });
  };
  return (
    <Show
      when={c().view !== "review"}
      fallback={
        <div class="flex h-[calc(100dvh-6rem)] min-h-96 md:h-[calc(100dvh-8rem)] flex-col">
          <Loading fallback={<LoadingState label="Loading Review" />}>
            <Review
              items={items()}
              page={props.kind === "video" ? "videos" : "images"}
              empty={
                list.hasNextPage ? (
                  <LoadingState label="Loading Review" />
                ) : (
                  <Empty>All caught up: nothing left to review.</Empty>
                )
              }
              onLow={more}
            />
          </Loading>
        </div>
      }
    >
      <Show
        when={cells().length}
        fallback={
          <Switch
            fallback={
              <Empty
                action={
                  <Button
                    variant="secondary"
                    onClick={() => {
                      clearFilters(props.kind);
                      setTransient(props.kind, {});
                    }}
                  >
                    Clear Filters
                  </Button>
                }
              >
                No matches for these filters.
              </Empty>
            }
          >
            <Match when={trash()}>
              <Empty>Trash is empty.</Empty>
            </Match>
            <Match when={c().view === "uploads"}>
              <Empty>No uploads yet. Drop files here or use Import.</Empty>
            </Match>
            <Match when={c().view === "review"}>
              <Empty>All caught up: nothing left to review.</Empty>
            </Match>
            <Match when={!activeCount(c()) && !c().q}>
              <NothingYet noun={props.kind === "video" ? "videos" : "images"} />
            </Match>
          </Switch>
        }
      >
        <Show when={trash()}>
          <p class="pb-3 text-sm text-muted">
            Items in Trash can be restored until you delete them permanently.
          </p>
        </Show>
        <div
          class={{
            "opacity-60 transition-opacity":
              list.isFetching && !list.isFetchingNextPage && list.isPlaceholderData,
          }}
        >
          <Grid
            kind={props.kind}
            cells={cells()}
            days={c().sort === "newest" || c().sort === "oldest"}
            tile={c().tile}
            captions={!desktop() && prefs.data?.tileCaptions === true}
            models={models.isSuccess ? models.data : undefined}
            lines={lines()}
            upscaling={upscales()}
            previews={previews}
            scroller={props.scroller}
            onEnd={more}
            onStart={moreNewer}
            holdTop={!!jumped()}
            ref={(g) => (grid = g)}
          />
        </div>
        <Show when={list.isFetchingNextPage}>
          <LoadingState label="Loading More" />
        </Show>
        <Show when={list.isFetchNextPageError}>
          <Empty
            class="py-6"
            action={
              <Button variant="secondary" onClick={() => void list.fetchNextPage()}>
                Retry
              </Button>
            }
          >
            Couldn't load more.
          </Empty>
        </Show>
      </Show>
      <Show when={props.days.length > 3 && (c().sort === "newest" || c().sort === "oldest")}>
        <Scrubber
          days={c().sort === "oldest" ? [...props.days].reverse() : props.days}
          scroller={props.scroller}
          jump={jump}
        />
      </Show>
      <Show when={selecting(props.kind)}>
        <SelectionBar kind={props.kind} items={items()} jobs={work()} trash={trash()} />
      </Show>
      <Show when={page() === (props.kind === "video" ? "videos" : "images")}>
        <GalleryKeys kind={props.kind} search={props.search} />
      </Show>
    </Show>
  );
}
