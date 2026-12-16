import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { useQueries } from "@tanstack/solid-query";
import { Film, Images } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { thumbUrl, warmedPlaceholderOf } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { queries } from "../../data/core";
import { duration } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { usePreviews, useQueueJobs } from "../../queries/jobs";
import { cachedMedia, useItem } from "../../queries/media";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { useItemActions } from "../gallery/actions";
import { openQueue } from "../queue/queue";
import { useOpenViewer } from "../viewer/link";
import { CardActions } from "./card-actions";

const height = (small?: boolean) => (small ? 64 : desktop() ? 160 : 120);
const ratioOf = (w = 1, h = 1) => w / h || 1;
const aspectOf = (aspect?: string) => {
  const [w, h] = (aspect || "1:1").split(":").map(Number);
  return ratioOf(w, h);
};

/** Queued runs as they stand; the queue's copy carries their place in line. */
export function useJobs(ids: () => number[]) {
  const queue = useQueueJobs((list) => {
    const wanted = new Set(ids());
    return list.filter((x) => wanted.has(x.id));
  });
  const fetched = useQueries(() => ({ queries: ids().map((id) => queries.job(id)) }));
  return () =>
    ids().map(
      (id, i) =>
        (queue.isSuccess ? queue.data?.find((x) => x.id === id) : undefined) ??
        (fetched[i]?.isSuccess ? fetched[i]!.data : undefined),
    );
}

/**
 * A tool call's results in one wrapping grid: each made item as a compact tile that opens the
 * viewer over the call's results and holds the gallery's item menu, and each result still to come
 * as a tile with its progress that opens the Queue. Below them, the actions for the tile last
 * pointed at, else the first; runs they queue join the grid. Small, for what a call found, has no
 * actions row.
 */
export function Results(props: { media: StoreMedia[]; jobs: number[]; small?: boolean }) {
  const openViewer = useOpenViewer();
  const [queued, setQueued] = createSignal<number[]>([]);
  const actions = useItemActions({ onJob: (j) => setQueued((q) => [...q, j.id]) });
  const jobs = useJobs(() => [...props.jobs, ...queued()]);
  const made = createMemo(() => [
    ...props.media.map((m) => ({ id: m.id, ratio: ratioOf(m.width, m.height) })),
    ...jobs().flatMap((j) =>
      j?.status === "done"
        ? (j.results ?? []).map((r) => ({ id: r.id, ratio: ratioOf(r.width, r.height) }))
        : [],
    ),
  ]);
  const [menuFor, setMenuFor] = createSignal<StoreMedia>();
  const [pointed, setPointed] = createSignal<number>();
  const target = () =>
    made().find((m) => m.id === pointed())?.id ??
    made()[0]?.id ??
    (undefined as number | undefined);
  const at = (e: Event) =>
    cachedMedia(Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id));
  const point = (e: Event) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id;
    if (id) setPointed(Number(id));
  };
  return (
    <div class="space-y-1.5">
      <ContextMenu
        items={() =>
          menuFor() ? actions.context(menuFor()!).filter((i) => i.label !== "Chat About This") : []
        }
      >
        <div
          class="flex flex-wrap gap-1 [-webkit-touch-callout:none]"
          onPointerOver={point}
          onFocusIn={point}
          onClick={(e) => {
            const m = at(e);
            if (m)
              return openViewer(
                m,
                made().map((x) => x.id),
              );
            const job = (e.target as HTMLElement).closest<HTMLElement>("[data-job]")?.dataset.job;
            if (job) openQueue(Number(job));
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
            if (!m) return e.preventDefault();
            setMenuFor(m);
          }}
        >
          <For each={made()} keyed={(m) => m.id}>
            {(m) => (
              <Made
                id={m().id}
                ratio={m().ratio}
                small={props.small}
                marked={!props.small && made().length > 1 && target() === m().id}
              />
            )}
          </For>
          <For each={jobs()} keyed={false}>
            {(j) => (
              <Show when={j()?.status !== "done" && j()}>
                {(x) => (
                  <For each={pendingOf(x())}>{(index) => <Pending job={x()} index={index} />}</For>
                )}
              </Show>
            )}
          </For>
        </div>
      </ContextMenu>
      <Show when={!props.small && target()}>
        {(id) => <CardActions id={id()} actions={actions} />}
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

/** A tile's place in the grid: the row's height at the tile's own shape. */
function Slot(props: { ratio: number; small?: boolean; children: JSX.Element }) {
  return (
    <div
      class="relative shrink-0"
      style={{
        width: `${Math.round(height(props.small) * props.ratio)}px`,
        height: `${height(props.small)}px`,
      }}
    >
      {props.children}
    </div>
  );
}

/** A made item as a compact tile: its thumbnail and, for a video, its length. */
function Made(props: { id: number; ratio: number; small?: boolean; marked: boolean }) {
  const item = useItem(() => props.id);
  return (
    <Slot ratio={props.ratio} small={props.small}>
      <Show
        when={item.isSuccess && item.data}
        fallback={<div class="size-full rounded-tile bg-default" />}
      >
        {(m) => (
          <div
            data-id={m().id}
            role="button"
            tabindex="0"
            aria-label={m().title || (m().kind === "video" ? "Video" : "Image")}
            class={[
              "absolute inset-0 cursor-pointer overflow-hidden rounded-tile outline-none focus-visible:ring-2 focus-visible:ring-focus",
              { "ring-2 ring-foreground/40": props.marked },
            ]}
            style={{ background: warmedPlaceholderOf(m()) }}
          >
            <img
              src={thumbUrl(m())}
              alt=""
              loading="lazy"
              decoding="async"
              draggable="false"
              class={[
                "size-full object-cover select-none",
                { "opacity-40": m().verdict === "hide" },
              ]}
            />
            <Show when={m().kind === "video"}>
              <span class="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full bg-background/70 px-1.5 py-0.5 text-xs tabular-nums [&_svg]:size-3">
                <Icon of={Film} />
                {duration(m().duration)}
              </span>
            </Show>
          </div>
        )}
      </Show>
    </Slot>
  );
}

const statusLabel = (job: StoreJob) => {
  const { progress, queuePosition, retryAt, status, waiting } = job;
  if (status === "failed") return retryAt ? "Retrying Soon" : "Failed";
  if (status === "cancelled") return "Stopped";
  if (status === "cancelling") return "Stopping";
  if (status === "running")
    return progress >= 100
      ? "Saving"
      : progress > 0
        ? `${Math.round(progress)}%`
        : waiting || "Starting";
  return queuePosition
    ? `${waiting || "Waiting"} · ${queuePosition} in Line`
    : waiting || "Waiting";
};

/** One result still to come: its partial preview, status and progress; it opens the Queue, which holds Stop and Retry. */
function Pending(props: { job: StoreJob; index: number }) {
  const previews = usePreviews(() => props.job.id);
  const failed = () => props.job.status === "failed";
  const active = () => props.job.status !== "failed" && props.job.status !== "cancelled";
  const preview = () => (props.job.status === "running" ? previews()[props.index] : undefined);
  return (
    <Slot ratio={aspectOf(props.job.requestSummary?.aspectRatio)}>
      <div
        role="button"
        tabindex="0"
        data-job={props.job.status === "cancelled" ? undefined : props.job.id}
        aria-label={`${statusLabel(props.job)} · Show in Queue`}
        title="Show in Queue"
        class="absolute inset-0 cursor-pointer overflow-hidden rounded-tile bg-default text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <Show when={preview()}>
          {(src) => (
            <img src={src()} alt="" class="size-full scale-110 object-cover opacity-80 blur-md" />
          )}
        </Show>
        <div class="absolute inset-x-1.5 top-1.5 flex">
          <span class="flex min-w-0 items-center gap-1.5 rounded-full bg-background/70 px-2 py-0.5 font-medium tabular-nums">
            <Show when={active()}>
              <Spinner />
            </Show>
            <span class={["truncate", { "text-danger": failed() }]}>{statusLabel(props.job)}</span>
          </span>
        </div>
        <p
          class={[
            "absolute inset-x-1.5 bottom-1.5 break-words",
            failed() ? "line-clamp-3 text-foreground" : "line-clamp-2 text-muted",
          ]}
        >
          {failed() ? (props.job.error ?? "The run failed.") : props.job.title}
        </p>
        <Show when={active()}>
          <span
            class="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-brand transition-transform duration-(--duration-base)"
            style={{ transform: `scaleX(${props.job.progress / 100})` }}
          />
        </Show>
      </div>
    </Slot>
  );
}

/** Show in Gallery for what a turn's runs made, narrowing the gallery to just those. */
export function TurnResults(props: { jobs: number[] }) {
  const jobs = useJobs(() => props.jobs);
  const navigate = useNavigate();
  const made = () => jobs().flatMap((j) => (j?.status === "done" ? (j.results ?? []) : []));
  const page = () => (made().every((r) => r.kind === "video") ? "videos" : "images");
  return (
    <Show when={made().length}>
      <Button
        variant="secondary"
        size="sm"
        onClick={() =>
          navigate(
            `/${page()}?ids=${made()
              .map((r) => r.id)
              .join(",")}`,
          )
        }
      >
        <Icon of={Images} />
        Show in Gallery ({made().length})
      </Button>
    </Show>
  );
}
