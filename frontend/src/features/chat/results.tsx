import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { useChatJob } from "../../queries/chat";
import { usePreviews, useQueueJobs } from "../../queries/jobs";
import { cachedMedia, useItem } from "../../queries/media";
import { Spinner } from "../../ui/empty";
import { useItemActions } from "../gallery/actions";
import { ContextMenu } from "../gallery/context-menu";
import { Tile } from "../gallery/tile";
import { openQueue } from "../queue/queue";
import { opened, viewerPath } from "../viewer/link";

/** A phone hold opens the item menu sooner than Kobalte's own long press, as in the gallery. */
const HOLD_MS = 400;
type Tiler = (m: () => StoreMedia) => JSX.Element;
const height = () => (desktop() ? 160 : 120);
const ratioOf = (aspect?: string) => {
  const [w, h] = (aspect || "1:1").split(":").map(Number);
  return w / h || 1;
};

/**
 * A tool's results as the gallery shows them: each made item as its tile, which opens the viewer
 * over this chat's results and holds the gallery's item menu, and each run still in the queue as
 * a tile with its progress that opens the Queue. Runs queued from the menu join the row.
 */
export function Results(props: { chat: string; media: StoreMedia[]; jobs: number[] }) {
  const navigate = useNavigate();
  const [queued, setQueued] = createSignal<number[]>([]);
  const actions = useItemActions({ onJob: (j) => setQueued((q) => [...q, j.id]) });
  const [target, setTarget] = createSignal<StoreMedia>();
  const at = (e: Event) =>
    cachedMedia(Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id));
  let hold = 0,
    held = false,
    sx = 0,
    sy = 0;
  const tile = (m: () => StoreMedia) => (
    <Tile
      item={m()}
      box={{
        left: 0,
        top: 0,
        width: Math.round(height() * ratioOf(`${m().width}:${m().height}`)),
        height: height(),
      }}
      captions={false}
      detail=""
      byDay={false}
      selecting={false}
      selected={false}
      eager={false}
      onStar={actions.star}
      onHide={actions.hide}
      onStop={() => {}}
    />
  );
  return (
    <ContextMenu
      items={() =>
        target() ? actions.all(target()!).filter((i) => i.label !== "Chat About This") : []
      }
    >
      <div
        class="flex flex-wrap gap-1 [-webkit-touch-callout:none]"
        onClick={(e) => {
          const m = at(e);
          if (held) return void (held = false);
          if (m) {
            const ids = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-id]")].map((el) =>
              Number(el.dataset.id),
            );
            opened.fromChat = true;
            return navigate(viewerPath(m, { chat: props.chat, ids: [...new Set(ids)] }));
          }
          const job = (e.target as HTMLElement).closest<HTMLElement>("[data-job]")?.dataset.job;
          if (job) openQueue(Number(job));
        }}
        onKeyDown={(e) => {
          const el = e.target as HTMLElement;
          if ((e.key === "Enter" || e.key === " ") && (el.dataset.id || el.dataset.job)) {
            e.preventDefault();
            (e.target as HTMLElement).click();
          }
        }}
        onContextMenu={(e) => {
          const m = at(e);
          if (!m) return e.preventDefault();
          setTarget(m);
        }}
        onPointerDown={(e) => {
          held = false;
          clearTimeout(hold);
          const m = at(e);
          if (e.pointerType === "mouse" || !m || !e.isPrimary) return;
          sx = e.clientX;
          sy = e.clientY;
          setTarget(m);
          const el = e.target as HTMLElement;
          hold = window.setTimeout(() => {
            held = true;
            el.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: sx,
                clientY: sy,
              }),
            );
          }, HOLD_MS);
        }}
        onPointerMove={(e) => Math.hypot(e.clientX - sx, e.clientY - sy) > 8 && clearTimeout(hold)}
        onPointerUp={() => clearTimeout(hold)}
        onPointerCancel={() => clearTimeout(hold)}
      >
        <For each={props.media}>
          {(m) => <Made id={m.id} ratio={ratioOf(`${m.width}:${m.height}`)} tile={tile} />}
        </For>
        <For each={[...props.jobs, ...queued()]}>{(id) => <Job id={id} tile={tile} />}</For>
      </div>
    </ContextMenu>
  );
}

/** A tile's place in the row: the row's height at the tile's own shape. */
function Slot(props: { ratio: number; children: JSX.Element }) {
  return (
    <div
      class="relative shrink-0"
      style={{ width: `${Math.round(height() * props.ratio)}px`, height: `${height()}px` }}
    >
      {props.children}
    </div>
  );
}

/** A queued run: a tile per result it will make while it waits or runs, then its results. */
function Job(props: { id: number; tile: Tiler }) {
  const job = useChatJob(() => props.id);
  const queue = useQueueJobs();
  // The queue's copy carries the job's place in line.
  const j = () =>
    (queue.isSuccess ? queue.data?.find((x) => x.id === props.id) : undefined) ??
    (job.isSuccess ? job.data : undefined);
  const pending = () => {
    const x = j();
    if (!x || x.status === "done") return [];
    return Array.from(
      {
        length:
          x.kind === "video" || (x.status !== "queued" && x.status !== "running")
            ? 1
            : (x.requestSummary?.count ?? 1),
      },
      (_, i) => i,
    );
  };
  return (
    <>
      <For each={j()?.status === "done" ? (j()!.results ?? []) : []}>
        {(r) => <Made id={r.id} ratio={ratioOf(`${r.width}:${r.height}`)} tile={props.tile} />}
      </For>
      <For each={pending()}>{(index) => <Pending job={j()!} index={index} />}</For>
    </>
  );
}

function Made(props: { id: number; ratio: number; tile: Tiler }) {
  const item = useItem(() => props.id);
  return (
    <Slot ratio={props.ratio}>
      <Show
        when={item.isSuccess && item.data}
        fallback={<div class="size-full rounded-tile bg-default" />}
      >
        {(m) => props.tile(m)}
      </Show>
    </Slot>
  );
}

const statusLabel = (job: StoreJob) => {
  const { progress, queuePosition, retryAt, status } = job;
  if (status === "failed") return retryAt ? "Retrying Soon" : "Failed";
  if (status === "cancelled") return "Stopped";
  if (status === "cancelling") return "Stopping";
  if (status === "running")
    return progress >= 100 ? "Saving" : progress > 0 ? `${Math.round(progress)}%` : "Starting";
  return queuePosition ? `Waiting · ${queuePosition} in Line` : "Waiting";
};

/** One result still to come: its partial preview, status and progress; it opens the Queue, which holds Stop and Retry. */
function Pending(props: { job: StoreJob; index: number }) {
  const previews = usePreviews();
  const failed = () => props.job.status === "failed";
  const active = () => props.job.status !== "failed" && props.job.status !== "cancelled";
  const preview = () =>
    props.job.status === "running" ? previews(props.job.id)[props.index] : undefined;
  return (
    <Slot ratio={ratioOf(props.job.requestSummary?.aspectRatio)}>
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
          {failed() ? (props.job.error ?? "The run failed.") : props.job.prompt}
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
