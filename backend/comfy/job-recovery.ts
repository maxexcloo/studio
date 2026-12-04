import { setImmediate as yieldTurn } from "node:timers/promises";

import type { QueueProgress } from "../../shared/queue.ts";
import { generationRecord } from "../domain/generation-record.ts";
import type { ComfyHistoryEntry, GalleryRecord } from "../gallery/store.ts";

type GenerationData = Parameters<typeof generationRecord>[0];
type Prompt = [unknown, string, unknown, GenerationData?];
type WorkerQueue = Partial<Record<"queue_running" | "queue_pending", Prompt[]>>;
type HistoryMessage = [string, { timestamp?: unknown }?];
type HistoryEntry = ComfyHistoryEntry & {
  status?: { messages?: HistoryMessage[]; status_str?: string };
};
type History = Record<string, HistoryEntry>;

export type RecoveryItem = Partial<GalleryRecord> & {
  status: string;
  error?: string;
  progress?: QueueProgress | null;
};

type RecoveredJob = {
  promptId?: string;
  status?: string;
  recovered?: boolean;
  terminalAt?: number;
  comfyBackend?: string;
  ownerId?: string;
  progress?: QueueProgress | null;
};

type RecoveryOptions = {
  backends: () => string[];
  finishJob: (
    id: string,
    result: {
      status: "done" | "failed" | "cancelled";
      outputs?: RecoveryItem[];
      comfyBackend?: string;
      promptId?: string;
      error?: string;
      recovered?: boolean;
    },
  ) => unknown;
  gallery: {
    tiles: () => RecoveryItem[];
    job: (id: string) => RecoveryItem[];
    save: (items: RecoveryItem[]) => unknown;
    replace: (id: string, items: RecoveryItem[]) => unknown;
  };
  jobs: Map<string, RecoveredJob>;
  recordsFromHistory: (backend: string, entries: History) => RecoveryItem[];
  request: {
    (backend: string, path: "/queue", options: { timeout: number }): Promise<WorkerQueue>;
    (backend: string, path: `/history${string}`, options: { timeout: number }): Promise<History>;
  };
  visible: (items: RecoveryItem[]) => RecoveryItem[];
  ingest?: (backend: string, records: RecoveryItem[], promptId: string) => Promise<RecoveryItem[]>;
  cancel?: (backend: string, promptId: string) => Promise<unknown>;
  now?: () => number;
};

/** When ComfyUI's history says a run started and ended (ms), from its status messages. */
function historyRunTimes(entry: HistoryEntry) {
  const messages = Array.isArray(entry?.status?.messages) ? entry.status.messages : [];
  const at = (type: string) => {
    const value = Number(
      messages.find((message) => Array.isArray(message) && message[0] === type)?.[1]?.timestamp,
    );
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  return {
    startAt: at("execution_start"),
    endAt: at("execution_success") ?? at("execution_error") ?? at("execution_interrupted"),
  };
}

const tileFields = [
  "createdAt",
  "prompt",
  "negative",
  "model",
  "width",
  "height",
  "settings",
  "assistant",
  "ownerId",
  "dream",
] as const;

/**
 * A recovered output keeps what its pending tile knew: its place in the job (index), when it was asked for,
 * its settings and references, and how long it took, from the run's own start and end in ComfyUI's history.
 * Without the index MCP and signed result links cannot find it; without the times the record shows no elapsed time.
 */
function restoreRecoveredRecords(
  outputs: RecoveryItem[],
  tiles: RecoveryItem[] = [],
  entry: HistoryEntry = {},
  promptId = "",
) {
  const { startAt, endAt } = historyRunTimes(entry);
  return outputs.map((output, position) => {
    const tile: Partial<RecoveryItem> = tiles[position] || tiles[0] || {};
    const createdMs = Date.parse(tile.createdAt || "") || null;
    const runMs = startAt && endAt && endAt > startAt ? Math.round(endAt - startAt) : 0;
    const durationMs =
      endAt && createdMs && endAt > createdMs ? Math.round(endAt - createdMs) : runMs;
    const queueMs =
      startAt && createdMs && startAt >= createdMs ? Math.round(startAt - createdMs) : null;
    // The tile is Studio's own record of the request, so where it says something it wins over what the graph suggests.
    const kept = Object.fromEntries(
      tileFields
        .filter(
          (key) =>
            tile[key] !== undefined && tile[key] !== null && tile[key] !== "" && tile[key] !== 0,
        )
        .map((key) => [key, tile[key]]),
    );
    return {
      ...output,
      ...kept,
      index: Number.isInteger(output.index)
        ? output.index
        : Number.isInteger(tiles[position]?.index)
          ? tiles[position].index
          : position,
      ...(durationMs ? { durationMs } : {}),
      ...(runMs && !output.timing
        ? { timing: { runMs, ...(queueMs !== null ? { queueMs } : {}) } }
        : {}),
      ...(promptId && !output.promptId ? { promptId } : {}),
    };
  });
}

/**
 * How long a recovered job with no recorded prompt must stay absent from its worker before it counts
 * as gone: longer than a lost /prompt request could still take to land.
 */
const promptlessMs = 3 * 60_000;

/**
 * Reattach persisted tiles to their existing prompts; never submit replacement work. `gallery`:
 * `tiles()` lists unfinished tiles (no output yet: pending, failed or cancelled), `job(id)` a
 * job's items, `save(items)` saves changed items, and `replace(id, outputs)` swaps a job's
 * unfinished tiles for its outputs, leaving out outputs already saved as finished.
 */
export function createJobRecovery({
  backends,
  finishJob,
  gallery,
  jobs,
  recordsFromHistory,
  request,
  visible,
  ingest = async (_backend, records) => records,
  cancel = async () => {},
  now = Date.now,
}: RecoveryOptions) {
  let active: Promise<void> | null = null;
  const missing = new Map<string, number>();
  // When each recovered job without a prompt was first found absent from its worker.
  const absentSince = new Map<string, number>();
  /** Whether a recovered job is gone from its worker: missed twice, or absent long enough without a prompt. */
  const gone = (id: string, job: RecoveredJob) => {
    if (job.promptId) {
      const misses = (missing.get(id) || 0) + 1;
      missing.set(id, misses);
      if (misses < 2) return false;
      missing.delete(id);
      return true;
    }
    let firstMiss = absentSince.get(id);
    if (firstMiss === undefined) {
      firstMiss = now();
      absentSince.set(id, firstMiss);
    }
    if (now() - firstMiss < promptlessMs) return false;
    absentSince.delete(id);
    return true;
  };
  // A job its runner (jobs.ts) is still following: progress, delivery and timing are the runner's.
  const runnerOwned = (id: string) => {
    const current = jobs.get(id);
    return Boolean(current && !current.recovered && !current.terminalAt);
  };
  // A recovered cancellation is followed even without tiles: it holds its worker until it settles.
  const cancellations = () =>
    [...jobs]
      .filter(([, job]) => job.recovered && job.status === "cancelling" && !job.terminalAt)
      .map(([id]) => id);
  const unfinished = (item: RecoveryItem) =>
    ["pending", "failed"].includes(item.status) ||
    (item.status === "cancelled" && item.jobId && jobs.get(item.jobId)?.recovered);
  const candidateIds = (tiles: RecoveryItem[]) =>
    new Set([
      ...cancellations(),
      ...visible(tiles.filter(unfinished))
        .map((item) => item.jobId)
        .filter((id): id is string => Boolean(id)),
    ]);
  /** Recheck the candidate after waiting for a worker. */
  const isCandidate = (id: string) => {
    const current = jobs.get(id);
    if (current?.recovered && current.status === "cancelling" && !current.terminalAt) return true;
    return visible(gallery.job(id)).some((item) => !item.url && unfinished(item));
  };
  /** Saves the job's items `patch` changes; with `all`, its outputs as well as its tiles. */
  function patchJob(id: string, patch: (item: RecoveryItem) => RecoveryItem, all = false) {
    const changed = gallery
      .job(id)
      .filter((item) => all || !item.url)
      .flatMap((item) => {
        const patched = patch(item);
        return JSON.stringify(patched) === JSON.stringify(item) ? [] : [patched];
      });
    if (changed.length) gallery.save(changed);
  }
  async function recover() {
    const tiles = gallery.tiles();
    if (!cancellations().length && !tiles.length) return;
    const untracked = new Set(
      visible(
        tiles.filter(
          (item) =>
            ["pending", "failed"].includes(item.status) && (!item.jobId || !jobs.has(item.jobId)),
        ),
      )
        .map((item) => item.jobId)
        .filter((id): id is string => Boolean(id)),
    );
    // While every unfinished tile belongs to a job its runner follows (any long video), there is nothing to recover:
    // asking each worker for its queue and 500 history entries every few seconds only slows a busy worker down.
    const candidates = candidateIds(tiles);
    if (!untracked.size && [...candidates].every(runnerOwned)) return;
    const configured = backends();
    let scanned = 0;
    for (const backend of configured) {
      await yieldTurn();
      try {
        // Recovered jobs whose prompts are known are looked up one by one; only an unknown prompt needs the history list.
        const prompts = [...candidates]
          .filter(
            (id) =>
              !runnerOwned(id) &&
              (!jobs.get(id)?.comfyBackend || jobs.get(id)?.comfyBackend === backend),
          )
          .map((id) => jobs.get(id)?.promptId);
        const knownPrompts = prompts.filter((promptId): promptId is string => Boolean(promptId));
        const listed = untracked.size > 0 || knownPrompts.length !== prompts.length;
        // Both must answer before a missing prompt can count as lost.
        const [queue, history] = await Promise.all([
          request(backend, "/queue", { timeout: 10000 }),
          listed
            ? request(backend, "/history?max_items=500", { timeout: 15000 })
            : Promise.all(
                knownPrompts.map((promptId) =>
                  request(backend, `/history/${encodeURIComponent(promptId)}`, { timeout: 15000 }),
                ),
              ).then((answers): History =>
                Object.assign(
                  {},
                  ...answers.map((answer) => (answer && typeof answer === "object" ? answer : {})),
                ),
              ),
        ]);
        const places = new Map<string, { promptId: string; status: "running" | "queued" }>();
        for (const [key, status] of [
          ["queue_running", "running"],
          ["queue_pending", "queued"],
        ] as const) {
          for (const entry of queue[key] || []) {
            const id = generationRecord(entry[3]).jobId;
            if (id) places.set(id, { promptId: entry[1], status });
          }
        }
        const completed = new Map<string, { entry: HistoryEntry; promptId: string }>();
        for (const [promptId, entry] of Object.entries(history)) {
          const id = generationRecord(entry.prompt?.[3]).jobId;
          if (id) completed.set(id, { entry, promptId });
        }
        for (const id of candidates) {
          await yieldTurn();
          // An earlier ingest awaits I/O: another runner may have delivered this job since the snapshot.
          if (!isCandidate(id)) continue;
          // Its runner reports its progress and delivers it; a second writer only races it.
          if (runnerOwned(id)) continue;
          const current = jobs.get(id);
          if (current?.comfyBackend && current.comfyBackend !== backend) continue;
          const place = places.get(id);
          if (
            current?.recovered &&
            ["cancelling", "cancelled"].includes(current.status ?? "") &&
            !completed.has(id)
          ) {
            if (place) {
              missing.delete(id);
              absentSince.delete(id);
              jobs.set(id, { ...current, promptId: place.promptId, comfyBackend: backend });
              await cancel(backend, place.promptId).catch(() => {});
            } else if (gone(id, current)) finishJob(id, { status: "cancelled" });
            continue;
          }
          if (place && !["cancelling", "cancelled"].includes(current?.status || "")) {
            untracked.delete(id);
            missing.delete(id);
            absentSince.delete(id);
            const prior = current?.progress;
            const progress =
              place.status === "queued"
                ? { value: 0, max: 0, phase: "Queued", steps: false }
                : prior && ((prior.phase && prior.phase !== "Queued") || (prior.max ?? 0) > 0)
                  ? prior
                  : { value: 0, max: 0, phase: "Generating", steps: false };
            const ownerId = current?.ownerId || gallery.job(id)[0]?.ownerId;
            // A run its runner gave up on (a worker too busy to answer) is followed from here on; its old end must not expire it mid-run.
            jobs.set(id, {
              ...current,
              ...place,
              ...(ownerId ? { ownerId } : {}),
              comfyBackend: backend,
              progress,
              ...(!current || current.terminalAt ? { recovered: true, terminalAt: undefined } : {}),
            });
            patchJob(id, ({ failure: _failure, error: _error, ...item }) => ({
              ...item,
              status: "pending",
              progress,
            }));
            continue;
          }
          const done = completed.get(id);
          const tiles = gallery
            .job(id)
            .filter((item) => !item.url)
            .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
          const restored = done
            ? restoreRecoveredRecords(
                visible(recordsFromHistory(backend, { [done.promptId]: done.entry })),
                tiles,
                done.entry,
                done.promptId,
              )
            : [];
          // A run whose runner ended it (failed, or gave up on a busy worker) keeps the runner's reason unless ComfyUI did finish it.
          if (current && !current.recovered && !restored.length) continue;
          if (done) {
            untracked.delete(id);
            missing.delete(id);
            // With Studio media storage, recovered outputs move out of ComfyUI like delivered ones.
            const outputs = await ingest(backend, restored, done.promptId);
            if (outputs.length) {
              gallery.replace(id, outputs);
              finishJob(id, {
                status: "done",
                outputs,
                comfyBackend: backend,
                promptId: done.promptId,
              });
            } else {
              const failed = done.entry.status?.status_str === "error";
              const error = failed
                ? "ComfyUI could not finish this generation."
                : "ComfyUI finished without an available output file.";
              patchJob(id, (item) => ({ ...item, status: "failed", error, progress: null }));
              finishJob(id, {
                status: "failed",
                error,
                comfyBackend: backend,
                promptId: done.promptId,
              });
            }
          } else if (current?.recovered && current.comfyBackend) {
            if (!gone(id, current)) continue;
            const status = ["cancelling", "cancelled"].includes(current.status ?? "")
              ? "cancelled"
              : "failed";
            const error =
              status === "failed" ? "ComfyUI no longer has this generation." : undefined;
            patchJob(id, (item) => ({ ...item, status, error, progress: null }), true);
            finishJob(id, { status, error });
          }
        }
        scanned++;
      } catch {
        // An unavailable backend must not invalidate its persisted jobs or block the other backend.
      }
    }
    // An untracked tile has no backend identity; every backend must confirm absence.
    for (const id of untracked) {
      if (
        jobs.has(id) ||
        !visible(gallery.job(id)).some(
          (item) => !item.url && ["pending", "failed"].includes(item.status),
        )
      ) {
        missing.delete(id);
        continue;
      }
      if (!configured.length || scanned !== configured.length) {
        missing.delete(id);
        continue;
      }
      const misses = (missing.get(id) || 0) + 1;
      missing.set(id, misses);
      if (misses < 2) continue;
      const error = "ComfyUI no longer has this generation.";
      patchJob(id, (item) =>
        ["pending", "failed"].includes(item.status)
          ? { ...item, status: "failed", error, progress: null }
          : item,
      );
      finishJob(id, { status: "failed", error, recovered: true });
      missing.delete(id);
    }
  }
  return () =>
    active ||
    (active = recover().finally(() => {
      active = null;
    }));
}
