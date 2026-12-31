import type { JSX } from "@solidjs/web";
import { ListOrdered, Square } from "lucide";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  Show,
  Switch,
  untrack,
} from "solid-js";

import { displayUrl, mediaLabel, thumbUrl, warmedPlaceholderOf } from "../../../api/media";
import type { StoreJob, StoreMedia } from "../../../api/types.gen";
import { choices, type Kind } from "../../../app/gallery/gallery-state";
import { listing, opening, useOpenViewer, viewerPath } from "../../../app/viewer/viewer-link";
import { keys } from "../../../data/cache/queries";
import { cachedJob } from "../../../data/items/jobs";
import { follow, ownControls } from "../../../lib/history/link";
import { desktop, sideways } from "../../../lib/screen/viewport";
import { duration } from "../../../lib/values/format";
import { queryClient } from "../../../queries/client/client";
import { useObserved } from "../../../queries/client/observed";
import { same, useJobs } from "../../../queries/jobs/job-batch";
import { useCancel } from "../../../queries/jobs/jobs";
import { cachedMedia, readMedia, useItems } from "../../../queries/media/media";
import { tileGap } from "../../../theme/presets";
import { Icon } from "../../../ui/marks/icon";
import { LoadingSign, useLoading } from "../../../ui/marks/loading-sign";
import { PILL, TileFoot, TileHead } from "../../../ui/media/tile-corners";
import { HoverClip, useHoverPlay } from "../../../ui/media/tile-media";
import { ContextMenu } from "../../../ui/menus/context-menu";
import { openActivity } from "../../activity/activity";
import { TilePlay, TileThumbs } from "../../gallery/tile/tile-actions";
import { useItemActions } from "../../items/menus/actions";
import { ratio } from "../../models/profile";
import { CardActions, without } from "./card-actions";
import { eachFrame } from "./each-frame";
import { menuOpen } from "./menu-open";
import { Pending, pendingCount } from "./pending";
import { useShownItem } from "./queries";
import { hasWork, RunControls } from "./run-controls";
import { placed } from "./tiles";

/** The open chat's address, which a viewer over one of its items is opened from. */
const chatPage = () => listing()?.from;

const ratioOf = (w = 1, h = 1) => w / h || 1;
// Tiles a card mounts at a turn; every card's tiles share each frame's turns and the rest hold their
// place, so a thread mounting many cards at once never makes a long frame.
const STEP = 4;

async function fetchMediaBatch(ids: number[]) {
  await readMedia(ids);
  const found = new Set<number>();
  for (const id of ids) if (cachedMedia(id)) found.add(id);
  return { attempted: new Set(ids), found };
}

/** What holds a place in a card: an item made, a job's result still to come, or a job being read. */
type Tile = { key: string; ratio: number } & (
  | { made: { id: number; kind: string }; order: number }
  | { made?: undefined; job?: StoreJob; index: number }
);

/** Batch-hydrates missing media items into TanStack Query's item cache so tiles avoid N+1 reads. */
function useBatchMedia(ids: () => number[]) {
  const missing = createMemo(() => [...new Set(ids())].filter((id) => !cachedMedia(id)), {
    equals: same,
  });
  const batch = useObserved(() => {
    const initial = missing();
    return {
      queryKey: keys.mediaBatch(initial),
      enabled: initial.length > 0,
      queryFn: () => fetchMediaBatch(initial),
    };
  });
  return (id: number) => {
    if (cachedMedia(id)) return true;
    if (!batch.isSuccess) return false;
    // Do not fire an individual 404 request for an item already confirmed absent by the batch response.
    return !batch.data.attempted.has(id) || batch.data.found.has(id);
  };
}

/**
 * A tool call's results as the gallery lays them out, a lone one as a compact tile: each made item
 * opens the viewer over all its chat shows and holds the gallery's item menu, and each result still
 * to come shows its progress and opens Activity, giving its place to what it makes. Over them, their
 * run's controls; below, the actions for the tile last pointed at, else the first; runs they queue
 * join the grid. Small, for what a call found, is even squares without either.
 */
export function Results(props: {
  media: StoreMedia[];
  jobs: number[];
  /** Already-resolved jobs from a parent Generation card, avoiding duplicate job queries. */
  resolvedJobs?: () => (StoreJob | undefined)[];
  /** Whether those jobs are still being read, and the shape they were asked for: each holds a tile's place until then. */
  reading?: () => boolean;
  aspect?: string;
  /** Follow-up job IDs started from items in this card (hoisted from Messages). */
  followUps?: () => StoreJob[];
  /** Shared item actions from Messages, avoiding per-card action/menu observer trees. */
  itemActions?: ReturnType<typeof useItemActions>;
  small?: boolean;
  /** False hides the actions, as a message's own hide until it is tapped. */
  actions?: boolean;
  /** What these are of the card's results, beside their run's controls. */
  heading?: string;
  /** What leads the actions' row and always shows, such as a call's Details. */
  lead?: JSX.Element;
}) {
  const openViewer = useOpenViewer();
  const [queued, setQueued] = createSignal<number[]>([]);
  const actions =
    untrack(() => props.itemActions) ??
    useItemActions({
      onJob: (j) => setQueued((q) => [...q, j.id]),
    });
  const ownJobs = useJobs(() => (props.resolvedJobs ? queued() : [...props.jobs, ...queued()]));
  const baseJobs = createMemo(
    () => (props.resolvedJobs ? [...props.resolvedJobs(), ...ownJobs.list()] : ownJobs.list()),
    { equals: same },
  );
  const baseMadeIds = createMemo(
    () => {
      const ids = new Set<number>(props.media.map((m) => m.id));
      for (const j of baseJobs())
        if (j?.status === "done") for (const r of j.results ?? []) ids.add(r.id);
      return ids;
    },
    { equals: (a, b) => a.size === b.size && [...a].every((id) => b.has(id)) },
  );
  const extraIds = createMemo(
    () => {
      const candidates = props.followUps?.() ?? [];
      if (!candidates.length) return [];
      const seenMedia = new Set(baseMadeIds());
      const picked: number[] = [];
      const pickedSet = new Set<number>();
      let added = true;
      // Transitive closure so follow-ups of follow-ups join the same card grid.
      while (added) {
        added = false;
        for (const j of candidates) {
          if (pickedSet.has(j.id) || !j.parentId || !seenMedia.has(j.parentId)) continue;
          pickedSet.add(j.id);
          picked.push(j.id);
          added = true;
          const full = cachedJob(queryClient, j.id) ?? j;
          if (full.status === "done") for (const r of full.results ?? []) seenMedia.add(r.id);
        }
      }
      return picked;
    },
    { equals: same },
  );
  const followUpJobs = useJobs(extraIds);
  const jobs = createMemo(() => [...baseJobs(), ...followUpJobs.list()], { equals: same });
  const reading = () => (props.resolvedJobs ? !!props.reading?.() : ownJobs.loading());
  const made = createMemo(
    () => [
      ...props.media.map((m) => ({
        id: m.id,
        kind: m.kind,
        width: m.width,
        height: m.height,
        ratio: ratioOf(m.width, m.height),
      })),
      ...jobs().flatMap((j) =>
        j?.status === "done"
          ? (j.results ?? []).map((r) => ({
              id: r.id,
              kind: r.kind,
              width: r.width,
              height: r.height,
              ratio: ratioOf(r.width, r.height),
            }))
          : [],
      ),
    ],
    { equals: (a, b) => a.length === b.length && a.every((m, i) => m.id === b[i]!.id) },
  );
  const hydrated = useBatchMedia(() => made().map((m) => m.id));
  const [mounted, setMounted] = createSignal(0);
  createEffect(
    () => mounted() < made().length,
    (more) => (more ? eachFrame(() => setMounted((n) => n + STEP)) : undefined),
  );
  // The viewer steps from a card's items on through all its chat shows; what a call found steps
  // through itself alone, unless the chat made all of that too.
  const ids = createMemo(() => made().map((m) => m.id), { equals: same });
  const from = createMemo(() => {
    if (!props.small) return chatPage();
    const all = new Set(listing()?.ids());
    return ids().every((id) => all.has(id)) ? chatPage() : undefined;
  });
  // Its chat's address, not the page's, so a tile's link stays as it was while the address moves.
  const href = (m: Pick<StoreMedia, "id" | "kind">) =>
    from() ? viewerPath(m, { from: from()! }) : openViewer.href(m, ids());
  const tiles = createMemo<Tile[]>((was) => {
    const kept = new Map(was?.map((t) => [t.key, t]));
    let order = 0;
    // A tile that stays as it was keeps its record, so a job's progress wakes its own tiles alone.
    const done = (m: { id: number; kind: string; width?: number; height?: number }): Tile => {
      const key = `m${m.id}`;
      const old = kept.get(key);
      const at = order++;
      return old?.made && old.order === at
        ? old
        : { key, ratio: ratioOf(m.width, m.height), made: { id: m.id, kind: m.kind }, order: at };
    };
    const waiting = (
      job: StoreJob | undefined,
      key: string,
      shape: string,
      index: number,
    ): Tile => {
      const old = kept.get(key);
      return old && !old.made && old.job === job ? old : { key, ratio: ratio(shape), job, index };
    };
    return [
      ...props.media.map(done),
      ...jobs().flatMap((j, at) =>
        j?.status === "done"
          ? (j.results ?? []).map(done)
          : j
            ? Array.from({ length: pendingCount(j) }, (_, i) =>
                waiting(j, `j${j.id}:${i}`, j.requestSummary?.aspectRatio ?? "1:1", i),
              )
            : // A thread scrolled back through would otherwise grow as each card's jobs arrive.
              reading()
              ? [waiting(undefined, `r${at}`, props.aspect || "1:1", 0)]
              : [],
      ),
    ];
  });
  const ratios = createMemo(() => tiles().map((t) => t.ratio), { equals: same });
  // Several tiles take the gallery's layout, or its even squares where that is the one chosen.
  const grid = createMemo(() =>
    props.small || ratios().length < 2
      ? undefined
      : placed(ratios(), {
          large: desktop() || sideways(),
          even: choices((made()[0]?.kind ?? jobs()[0]?.kind ?? "image") as Kind).layout === "grid",
          gap: tileGap(),
        }),
  );
  const [menuFor, setMenuFor] = createSignal<StoreMedia>();
  const [jobFor, setJobFor] = createSignal<number>();
  const cancel = useCancel();
  const stop = { label: "Stop", icon: <Icon of={Square} class="fill-current" />, danger: true };
  /** The card's jobs still waiting or running. */
  const live = () =>
    jobs().filter((j) => j?.status === "queued" || j?.status === "running") as StoreJob[];
  const [menuShows, watch] = menuOpen();
  const [pointed, setPointed] = createSignal<number>();
  const target = () =>
    made().find((m) => m.id === pointed())?.id ??
    made()[0]?.id ??
    (undefined as number | undefined);
  const tile = (e: Event) =>
    made().find(
      (m) =>
        m.id === Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id),
    );
  const at = (e: Event) => cachedMedia(tile(e)?.id ?? NaN);
  const point = (e: Event) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id;
    if (id) setPointed(Number(id));
  };
  return (
    <div class="space-y-1.5">
      {/* Over the results, so a long batch stops without scrolling past it. */}
      <div class={["flex items-center gap-2 empty:hidden", props.heading && "min-h-8 pt-1"]}>
        <Show when={props.heading}>
          {(heading) => (
            <h3 class="min-w-0 truncate text-xs font-medium text-muted" title={heading()}>
              {heading()}
            </h3>
          )}
        </Show>
        <Show when={!props.small && hasWork(jobs())}>
          <RunControls jobs={jobs()} />
        </Show>
      </div>
      <ContextMenu
        items={() =>
          menuFor()
            ? without(
                actions.context(menuFor()!, { href: href(menuFor()!) }),
                (i) => i.label === "Chat About This",
              )
            : jobFor()
              ? [
                  {
                    label: "Show in Activity",
                    icon: <Icon of={ListOrdered} />,
                    onSelect: () => openActivity(jobFor()!),
                  },
                  { ...stop, divider: true, onSelect: () => cancel.mutate(jobFor()!) },
                ]
              : []
        }
      >
        <div
          class={[
            "no-callout",
            {
              // What a call found is one even grid of square tiles across the card.
              "grid grid-cols-[repeat(auto-fill,minmax(4rem,1fr))] gap-1": props.small,
              // Its tiles' places are shares of its width.
              "max-w-full [container-type:inline-size]": !!grid(),
            },
          ]}
          style={{ width: grid()?.width }}
          onPointerOver={point}
          onFocusIn={point}
          onClick={(e) => {
            if ((e.target as Element).closest("button")) return;
            // A tile opens from what the card knows, before its item's record has arrived.
            const m = tile(e);
            if (m)
              return follow(
                e,
                () => (opening.set(m.id, m), openViewer(m, from() ? undefined : ids())),
              );
            const job = (e.target as HTMLElement).closest<HTMLElement>("[data-job]")?.dataset.job;
            if (job) openActivity(Number(job));
          }}
          onKeyDown={(e) => {
            const el = e.target as HTMLElement;
            if ((e.key === "Enter" || e.key === " ") && (el.dataset.id || el.dataset.job)) {
              e.preventDefault();
              el.click();
            }
          }}
          onContextMenu={(e) => {
            const m = at(e);
            const job = (e.target as HTMLElement).closest<HTMLElement>("[data-job]")?.dataset.job;
            const waiting = live().find((j) => j.id === Number(job))?.id;
            if (!m && !waiting) return e.preventDefault();
            setMenuFor(m);
            setJobFor(waiting);
          }}
        >
          <div class={grid() ? "relative" : "contents"} style={{ height: grid()?.height }}>
            <For each={tiles()} keyed={(t) => t.key}>
              {(t, i) => (
                <div
                  class={
                    grid()
                      ? "absolute"
                      : props.small
                        ? "relative aspect-square"
                        : "relative max-w-full"
                  }
                  style={grid()?.boxes[i()] ?? (props.small ? {} : alone(t().ratio))}
                >
                  <Switch fallback={<div class="size-full rounded-tile bg-default" />}>
                    <Match when={madeOf(t(), mounted())}>
                      {(m) => (
                        <Made
                          id={m().id}
                          kind={m().kind}
                          small={props.small}
                          ready={hydrated(m().id)}
                          marked={!props.small && made().length > 1 && target() === m().id}
                          star={actions.star}
                          hide={actions.hide}
                          href={href(m())}
                        />
                      )}
                    </Match>
                    <Match when={jobOf(t())}>
                      {(job) => (
                        <Pending
                          job={job()}
                          index={indexOf(t())}
                          // A lone tile's Stop is the card's.
                          onStop={
                            !props.small && tiles().length > 1
                              ? () => cancel.mutate(job().id)
                              : undefined
                          }
                        />
                      )}
                    </Match>
                  </Switch>
                </div>
              )}
            </For>
          </div>
        </div>
      </ContextMenu>
      {/* What leads the row always shows, so the actions, which wait for a hover, never leave it empty. */}
      <div class="flex flex-wrap items-center gap-x-2 empty:hidden">
        <Show when={props.lead}>
          {/* Its text lines up with the card's. */}
          <div class="-ml-3 flex">{props.lead}</div>
        </Show>
        <Show when={!props.small && props.actions !== false && target()}>
          {(id) => (
            <div
              class={[
                "md:group-hover:opacity-100 md:focus-within:opacity-100",
                { "md:[@media(hover:hover)]:opacity-0": !menuShows() },
              ]}
            >
              <CardActions
                id={id()}
                actions={actions}
                watch={watch}
                ready={hydrated(id())}
                all={() => made().map((m) => m.id)}
              />
            </div>
          )}
        </Show>
      </div>
    </div>
  );
}

const madeOf = (t: Tile, mounted: number) => (t.made && t.order < mounted ? t.made : undefined);
const jobOf = (t: Tile) => (t.made ? undefined : t.job);
const indexOf = (t: Tile) => (t.made ? 0 : t.index);
/** A lone result's compact tile, at its own shape. */
const alone = (shape: number) => ({
  height: desktop() ? "10rem" : "7.5rem",
  "aspect-ratio": String(shape),
});

/**
 * A made item as a compact tile: its thumbnail and, for a video, its length. The thumbnail and the
 * tap need only its ID, so they start at once; its record adds the blurred stand-in, the label
 * and Like and Dislike as it arrives.
 */
function Made(props: {
  id: number;
  kind: string;
  small?: boolean;
  ready: boolean;
  marked: boolean;
  star: (m: StoreMedia) => void;
  hide: (m: StoreMedia) => void;
  /** Its viewer's address. */
  href: string;
}) {
  const item = useShownItem(
    () => props.id,
    () => !!cachedMedia(props.id) || props.ready,
  );
  const m = () => (item.isSuccess ? item.data : undefined);
  const audio = () => props.kind === "audio";
  const clip = useHoverPlay(() => props.kind === "video");
  const load = useLoading();
  return (
    <a
      href={props.href}
      ref={ownControls}
      data-id={props.id}
      draggable="false"
      aria-label={mediaLabel(m() ?? { kind: props.kind, prompt: "", title: "" })}
      class={[
        "group absolute inset-0 cursor-pointer overflow-hidden rounded-tile bg-default outline-none focus-visible:status-focused-field",
        props.marked ? "ring-2 ring-accent" : audio() && "ring-1 ring-border ring-inset",
      ]}
      style={{ background: audio() ? undefined : m() && warmedPlaceholderOf(m()!) }}
      onPointerEnter={clip.enter}
      onPointerLeave={clip.leave}
    >
      <img
        src={thumbUrl(props)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable="false"
        {...load.image}
        class={["size-full object-cover select-none", { "opacity-40": m()?.verdict === "hide" }]}
      />
      <HoverClip src={displayUrl(props)} playing={clip.playing()} />
      <Show when={load.loading() && !audio()}>
        <LoadingSign class="top-2 right-2" />
      </Show>
      <Show when={m()}>
        {(m) => (
          <>
            <TileHead
              shown="always"
              actions="never"
              badges={
                <Show when={m().duration}>
                  <span class={PILL}>{duration(m().duration)}</span>
                </Show>
              }
            />
            <Show when={!props.small || audio()}>
              <TileFoot
                caption={audio() ? "always" : "never"}
                plain={audio()}
                title={audio() ? m().title || mediaLabel(m()) : undefined}
                control={
                  <Show when={audio()}>
                    <TilePlay item={m()} />
                  </Show>
                }
                buttons={
                  <Show when={!props.small}>
                    <TileThumbs item={m()} onStar={props.star} onHide={props.hide} quiet />
                  </Show>
                }
              />
            </Show>
          </>
        )}
      </Show>
    </a>
  );
}

/** What a call found, read in full, in the order it found them. */
export function Found(props: {
  ids: number[];
  itemActions?: ReturnType<typeof useItemActions>;
  followUps?: () => StoreJob[];
}) {
  const items = useItems(() => props.ids);
  return (
    <Show when={items.data}>
      {(media) => (
        <Results
          media={media()}
          jobs={[]}
          itemActions={props.itemActions}
          followUps={props.followUps}
          small
        />
      )}
    </Show>
  );
}
