import type { JSX } from "@solidjs/web";
import { useQuery } from "@tanstack/solid-query";
import { ListOrdered, Square } from "lucide";
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";

import { api } from "../../api/client";
import { displayUrl, mediaLabel, thumbUrl, warmedPlaceholderOf } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { cachedJob, keys, queries, upsertJob } from "../../data/core";
import { duration } from "../../lib/format";
import { follow, ownControls } from "../../lib/link";
import { desktop } from "../../lib/viewport";
import { chatResults } from "../../queries/chat";
import { queryClient, ready } from "../../queries/client";
import { useCancel, usePreviews } from "../../queries/jobs";
import { cachedMedia, useShownItem } from "../../queries/media";
import { useObserved } from "../../queries/observed";
import { ContextMenu } from "../../ui/context-menu";
import { Spinner } from "../../ui/empty";
import { GeneratingPreview } from "../../ui/generating-preview";
import { Icon } from "../../ui/icon";
import { LoadingSign, useLoading } from "../../ui/loading-sign";
import { newTab } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import { PILL, TileFoot, TileHead } from "../../ui/tile-corners";
import { HoverClip, useHoverPlay } from "../../ui/tile-media";
import { openActivity } from "../activity/activity";
import { failure } from "../activity/model";
import { ratio } from "../composer/profile";
import { useItemActions } from "../gallery/actions";
import { TileThumbs } from "../gallery/tile-actions";
import { pagePlace } from "../shell/pages";
import { opening, useExtendViewer, useOpenViewer } from "../viewer/link";
import { Act, CardActions, without } from "./card-actions";
import { newest } from "./lineage";

const height = () => (desktop() ? 160 : 120);
const ratioOf = (w = 1, h = 1) => w / h || 1;
const CHUNK = 100;
// Tiles a card mounts a frame; the rest hold their place until their turn, so a run of many never
// makes a long frame.
const STEP = 8;
// A failed job may yet run again, by itself or by Retry in Activity, as a new job that names it.
const settled = (job: StoreJob) => job.status === "done" || job.status === "cancelled";

/** Each asked job as it stands now, by the ID asked for: its newest retry where it ran again. */
async function fetchJobsBatch(ids: number[]) {
  const out: Record<number, StoreJob> = {};
  const missing: number[] = [];
  for (const id of ids) {
    const known = cachedJob(queryClient, id);
    const invalidated = queryClient.getQueryState(keys.job(id))?.isInvalidated;
    if (known && settled(known) && !invalidated) out[id] = known;
    else missing.push(id);
  }
  for (let i = 0; i < missing.length; i += CHUNK) {
    const part = missing.slice(i, i + CHUNK);
    const page = await api.request("GET /api/jobs", {
      query: { id: part.map(String) },
    });
    for (const job of page.items ?? []) upsertJob(queryClient, job);
    for (const [id, job] of newest(page.items ?? [])) out[id] = job;
  }
  return out;
}

async function fetchMediaBatch(ids: number[]) {
  const found = new Set<number>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const page = await api.request("GET /api/media", {
      query: { id: part.map(String), limit: String(CHUNK) },
    });
    for (const item of page.items ?? []) {
      queryClient.setQueryData(keys.item(item.id), item);
      found.add(item.id);
    }
  }
  return { attempted: new Set(ids), found };
}

/**
 * Fetches missing jobs in batched `GET /api/jobs?id=...` calls and subscribes to `queueJobs` only
 * while at least one requested job is still unsettled, so historical cards incur zero SSE churn.
 */
export function useJobs(ids: () => number[]) {
  const unique = createMemo(() => [...new Set(ids())]);
  const batch = useObserved(() => {
    const initial = unique();
    return {
      queryKey: [...keys.jobBatches, ...initial],
      enabled: initial.length > 0,
      queryFn: () => fetchJobsBatch(initial),
    };
  });
  const [liveDone, setLiveDone] = createSignal(false);
  createEffect(unique, () => void setLiveDone(false));
  // Disable queueJobs subscription once every job in this batch is finished (done/cancelled/failed without retry) or absent after batch load.
  const needsLive = createMemo(() => {
    const list = unique();
    if (!list.length) return false;
    if (!batch.isSuccess) return true;
    if (liveDone()) return false;
    const loaded = batch.data;
    return list.some((id) => {
      const job = cachedJob(queryClient, loaded?.[id]?.id ?? id) ?? loaded?.[id];
      return !!job && !settled(job);
    });
  });
  const queue = useObserved(() => {
    const initial = new Set(unique());
    return {
      ...queries.queueJobs(),
      enabled: needsLive(),
      select: (list: StoreJob[]) => list.filter((x) => initial.has(x.retryOf ?? x.id)),
    };
  });
  const resolved = createMemo(() => {
    const live = newest(queue.isSuccess ? queue.data : []);
    const loaded = batch.isSuccess ? batch.data : undefined;
    return ids().map((id) => {
      const known = [live.get(id), loaded?.[id]].filter((j) => !!j);
      const now = known.reduce<StoreJob | undefined>(
        (a, b) => (a && a.id > b.id ? a : b),
        undefined,
      );
      // The cache holds its latest state once it has left the queue's list.
      return cachedJob(queryClient, now?.id ?? id) ?? now;
    });
  });
  createEffect(
    () =>
      needsLive() &&
      batch.isSuccess &&
      queue.isSuccess &&
      (queue.data?.length ?? 0) === 0 &&
      resolved().every((j) => !j || settled(j)),
    (done) => {
      if (done) setLiveDone(true);
    },
  );
  return {
    list: resolved,
    loading: () => unique().length > 0 && batch.isPending,
  };
}

/** Batch-hydrates missing media items into TanStack Query's item cache so tiles avoid N+1 reads. */
function useBatchMedia(ids: () => number[]) {
  const missing = createMemo(() => [...new Set(ids())].filter((id) => !cachedMedia(id)));
  const batch = useObserved(() => {
    const initial = missing();
    return {
      queryKey: ["media-batch", ...initial] as const,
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
 * A tool call's results in one wrapping grid: each made item as a compact tile that opens the
 * viewer over the call's results and holds the gallery's item menu, and each result still to come
 * as a tile with its progress that opens Activity. Below them, the actions for the tile last
 * pointed at, else the first; runs they queue join the grid. Small, for what a call found, has no
 * actions row.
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
  /** What follows the actions on their row, such as a call's Details. */
  end?: JSX.Element;
}) {
  const openViewer = useOpenViewer();
  const [queued, setQueued] = createSignal<number[]>([]);
  const actions =
    untrack(() => props.itemActions) ??
    useItemActions({
      onJob: (j) => setQueued((q) => [...q, j.id]),
    });
  const ownJobs = useJobs(() => (props.resolvedJobs ? queued() : [...props.jobs, ...queued()]));
  const baseJobs = createMemo(() =>
    props.resolvedJobs ? [...props.resolvedJobs(), ...ownJobs.list()] : ownJobs.list(),
  );
  const baseMadeIds = createMemo(() => {
    const ids = new Set<number>(props.media.map((m) => m.id));
    for (const j of baseJobs())
      if (j?.status === "done") for (const r of j.results ?? []) ids.add(r.id);
    return ids;
  });
  const extraIds = createMemo(() => {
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
  });
  const followUpJobs = useJobs(extraIds);
  const jobs = createMemo(() => [...baseJobs(), ...followUpJobs.list()]);
  const reading = () => (props.resolvedJobs ? !!props.reading?.() : ownJobs.loading());
  const made = createMemo(() => [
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
  ]);
  const hydrated = useBatchMedia(() => made().map((m) => m.id));
  const [mounted, setMounted] = createSignal(STEP, { ownedWrite: true });
  createEffect(
    () => mounted() < made().length,
    (more) => {
      if (!more) return;
      const frame = requestAnimationFrame(() => setMounted((n) => n + STEP));
      return () => cancelAnimationFrame(frame);
    },
  );
  // The viewer steps from a card's items on through the chat's other results, oldest first; what a
  // call found steps through itself alone.
  const chat = () => (props.small ? undefined : /^\/chat\/([^/]+)/.exec(pagePlace())?.[1]);
  const others = useQuery(() => ({
    ...chatResults(chat() ?? "new"),
    enabled: !!chat() && chat() !== "new",
  }));
  const sequence = createMemo(() => {
    const own = made().map((m) => m.id);
    const rest = (chat() && ready(others)?.ids) || [];
    return rest.length ? [...new Set([...rest, ...own])].sort((a, b) => a - b) : own;
  });
  useExtendViewer(sequence);
  const [menuFor, setMenuFor] = createSignal<StoreMedia>();
  const [jobFor, setJobFor] = createSignal<number>();
  const cancel = useCancel();
  const stop = { label: "Stop", icon: <Icon of={Square} class="fill-current" />, danger: true };
  /** The card's jobs still waiting or running, which Stop ends as Activity's does. */
  const live = () =>
    jobs().filter((j) => j?.status === "queued" || j?.status === "running") as StoreJob[];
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
      <ContextMenu
        items={() =>
          menuFor()
            ? [
                ...newTab(openViewer.href(menuFor()!, sequence())),
                ...group(
                  without(actions.context(menuFor()!), (i) => i.label === "Chat About This"),
                ),
              ]
            : jobFor()
              ? [
                  { ...stop, onSelect: () => cancel.mutate(jobFor()!) },
                  {
                    label: "Show in Activity",
                    icon: <Icon of={ListOrdered} />,
                    onSelect: () => openActivity(jobFor()!),
                  },
                ]
              : []
        }
      >
        <div
          class={[
            "gap-1 no-callout",
            // What a call found is one even grid of square tiles across the card.
            props.small ? "grid grid-cols-[repeat(auto-fill,minmax(4rem,1fr))]" : "flex flex-wrap",
          ]}
          onPointerOver={point}
          onFocusIn={point}
          onClick={(e) => {
            // A tile opens from what the card knows, before its item's record has arrived.
            const m = tile(e);
            if (m) return follow(e, () => (opening.set(m.id, m), openViewer(m, sequence())));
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
          <For each={made()} keyed={(m) => m.id}>
            {(m, i) => (
              <Show
                when={i() < mounted()}
                fallback={
                  <Slot ratio={m().ratio} small={props.small}>
                    <div class="size-full rounded-tile bg-default" />
                  </Slot>
                }
              >
                <Made
                  id={m().id}
                  kind={m().kind}
                  ratio={m().ratio}
                  small={props.small}
                  ready={hydrated(m().id)}
                  marked={!props.small && made().length > 1 && target() === m().id}
                  star={actions.star}
                  hide={actions.hide}
                  href={openViewer.href(m(), sequence())}
                />
              </Show>
            )}
          </For>
          <For each={jobs()} keyed={false}>
            {(j) => (
              <Show
                when={j()?.status !== "done" && j()}
                fallback={
                  // A thread scrolled back through would otherwise grow as each card's jobs arrive.
                  <Show when={!j() && reading()}>
                    <Slot ratio={ratio(props.aspect || "1:1")} small={props.small}>
                      <div class="size-full rounded-tile bg-default" />
                    </Slot>
                  </Show>
                }
              >
                {(x) => (
                  <For each={pendingOf(x())}>{(index) => <Pending job={x()} index={index} />}</For>
                )}
              </Show>
            )}
          </For>
        </div>
      </ContextMenu>
      <Show when={!props.small && live().length}>
        <div role="toolbar" aria-label="Run Actions" class="-ml-2 flex">
          <Act
            label={live().length > 1 ? "Stop All" : "Stop"}
            icon={stop.icon}
            onClick={() => live().forEach((j) => cancel.mutate(j.id))}
          />
        </div>
      </Show>
      {/* Without an action row (still running, or nothing made), what follows it stands alone. */}
      <Show
        when={!props.small && props.actions !== false && target()}
        // Its text lines up with the card's.
        fallback={<div class="-ml-3 flex empty:hidden">{props.end}</div>}
      >
        {(id) => (
          <div class="md:[@media(hover:hover)]:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 md:has-aria-expanded:opacity-100">
            <CardActions
              id={id()}
              actions={actions}
              ready={hydrated(id())}
              all={() => made().map((m) => m.id)}
              end={props.end}
            />
          </div>
        )}
      </Show>
    </div>
  );
}

/** A result still to come per image a waiting or running run makes; one for a video or a run that ended. */
const pendingOf = (x: StoreJob) =>
  Array.from(
    {
      length:
        x.kind === "video" || (x.status !== "queued" && x.status !== "running")
          ? 1
          : (x.requestSummary?.count ?? 1),
    },
    (_, i) => i,
  );

/** A tile's place in the grid: the row's height at the tile's own shape, or a square in the small grid. */
function Slot(props: { ratio: number; small?: boolean; children: JSX.Element }) {
  return (
    <div
      class={props.small ? "relative aspect-square" : "relative shrink-0"}
      style={
        props.small
          ? undefined
          : {
              width: `${Math.round(height() * props.ratio)}px`,
              height: `${height()}px`,
            }
      }
    >
      {props.children}
    </div>
  );
}

/**
 * A made item as a compact tile: its thumbnail and, for a video, its length. The thumbnail and the
 * tap need only its ID, so they start at once; its record adds the blurred stand-in, the label
 * and Like and Dislike as it arrives.
 */
function Made(props: {
  id: number;
  kind: string;
  ratio: number;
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
  const clip = useHoverPlay(() => props.kind === "video");
  const load = useLoading();
  return (
    <Slot ratio={props.ratio} small={props.small}>
      <a
        href={props.href}
        ref={ownControls}
        data-id={props.id}
        draggable="false"
        aria-label={mediaLabel(m() ?? { kind: props.kind, prompt: "", title: "" })}
        class={[
          "group absolute inset-0 cursor-pointer overflow-hidden rounded-tile bg-default outline-none focus-visible:ring-2 focus-visible:ring-focus",
          { "ring-2 ring-foreground/40": props.marked },
        ]}
        style={{ background: m() && warmedPlaceholderOf(m()!) }}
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
        <Show when={load.loading()}>
          <LoadingSign class="top-2 right-2" />
        </Show>
        <Show when={m()}>
          {(m) => (
            <>
              <TileHead
                shown="always"
                actions="never"
                badges={
                  <Show when={m().kind === "video"}>
                    <span class={PILL}>{duration(m().duration)}</span>
                  </Show>
                }
              />
              <Show when={!props.small}>
                <TileFoot
                  caption="never"
                  buttons={<TileThumbs item={m()} onStar={props.star} onHide={props.hide} quiet />}
                />
              </Show>
            </>
          )}
        </Show>
      </a>
    </Slot>
  );
}

const statusLabel = (job: StoreJob) => {
  const { progress, queuePosition, retryAt, status, waiting } = job;
  if (status === "failed") return retryAt ? "Retrying…" : "Failed";
  if (status === "cancelled") return "Stopped";
  if (status === "cancelling") return "Stopping";
  if (status === "running")
    return progress >= 100
      ? "Finishing"
      : progress > 0
        ? `${Math.round(progress)}%`
        : waiting || "Starting…";
  return queuePosition > 0
    ? `${waiting || "Waiting"} · ${queuePosition} in Line`
    : waiting || "Waiting";
};

/** One result still to come: its partial preview, status and progress; it opens Activity, which holds Stop and Retry. */
function Pending(props: { job: StoreJob; index: number }) {
  const previews = usePreviews(() => props.job.id);
  const failed = () => props.job.status === "failed";
  const active = () => props.job.status !== "failed" && props.job.status !== "cancelled";
  const preview = () => (props.job.status === "running" ? previews()[props.index] : undefined);
  return (
    <Slot ratio={ratio(props.job.requestSummary?.aspectRatio ?? "1:1")}>
      <div
        role="button"
        tabindex="0"
        data-job={props.job.status === "cancelled" ? undefined : props.job.id}
        aria-label={`${statusLabel(props.job)} · Show in Activity`}
        title="Show in Activity"
        // Out of view its sheen, glow and spinner rest: a run's tiles each animate, and every one
        // still in the thread restyled on each frame of a scroll.
        class="absolute inset-0 cursor-pointer overflow-hidden rounded-tile bg-default text-left text-xs outline-none [content-visibility:auto] focus-visible:ring-2 focus-visible:ring-focus"
      >
        <Show when={active()}>
          {/* The status holds the spinner. */}
          <GeneratingPreview src={preview()} progress={props.job.progress} showSpinner={false} />
        </Show>
        <div class="absolute inset-x-(--tile-inset) top-(--tile-inset) flex">
          <span class={`${PILL} min-w-0`}>
            <Show when={active()}>
              <Spinner />
            </Show>
            <span class={["truncate", { "text-danger": failed() }]}>{statusLabel(props.job)}</span>
          </span>
        </div>
        <p
          class={[
            "absolute inset-x-(--tile-inset) bottom-(--tile-inset) break-words",
            failed() ? "line-clamp-3 text-foreground" : "line-clamp-2 text-muted",
          ]}
        >
          {failed() ? failure(props.job) : props.job.title}
        </p>
      </div>
    </Slot>
  );
}
