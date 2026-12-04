import type { outputsFrom } from "../gallery/records.ts";
import { isComfyTimeout } from "./comfy.ts";

/**
 * Studio's side of ComfyUI's queue: stopping only its own runs, and following a
 * run through a flaky connection. ComfyUI's queue is shared with its own UI,
 * other apps and other devices, so nothing here clears the whole queue or
 * interrupts whatever happens to be running.
 */

const json = { "content-type": "application/json" };

type QueueEntry = [number, string, ...unknown[]] | { prompt_id?: string } | null;
type Queue = { queue_running?: QueueEntry[]; queue_pending?: QueueEntry[] };
type QueueRequest = (
  pathname: string,
  options: RequestInit & { timeout: number },
) => Promise<unknown>;
type WorkerError = {
  cause?: { code?: string };
  code?: string;
  message?: string;
  name?: string;
  noWorker?: boolean;
  status?: unknown;
};
export type WorkerFailure = {
  exception_message?: string;
  node_type?: string;
  node_id?: string | number;
  exception_type?: string;
  traceback?: unknown;
};
type HistoryEntry = Parameters<typeof outputsFrom>[1] & {
  status?: { status_str?: string; messages?: [string, WorkerFailure][] };
};
type History = Record<string, HistoryEntry | undefined>;
type TrackingOptions = {
  busyLostAfterMs?: number;
  lostAfterMs?: number;
  now?: () => number;
  pollTimeoutMs?: number;
  request: QueueRequest;
  verifyEvery?: number;
};
type Observation =
  | { state: "done"; entry: HistoryEntry; reconnected: boolean }
  | { state: "waiting"; reconnected: boolean; busy?: true }
  | { state: "reconnecting"; delayMs: number; sinceMs: number };

/** A queue entry is [number, prompt_id, prompt, extra_data, outputs]; only the id matters here. */
const idsIn = (list: QueueEntry[] | undefined) =>
  Array.isArray(list)
    ? list.map((item) => (Array.isArray(item) ? item[1] : item?.prompt_id)).filter(Boolean)
    : [];

/** Where a prompt stands in ComfyUI's queue: "running", "pending" or "" when it is in neither. */
export function queuePlace(queue: Queue | null | undefined, promptId: string) {
  if (idsIn(queue?.queue_running).includes(promptId)) return "running";
  if (idsIn(queue?.queue_pending).includes(promptId)) return "pending";
  return "";
}

/**
 * Stops one of Studio's own prompts and nothing else, on the worker `request` asks (comfyOn). A current ComfyUI does it
 * in one atomic call (/api/jobs/{id}/cancel: dequeue if pending, interrupt if
 * running). An older one gets the same by hand: delete it from the pending
 * list, and interrupt only when it is the prompt running right now. Older
 * builds ignore /interrupt's prompt_id and stop whatever runs, which is why the
 * queue is checked first. Returns what it stopped ("cancelled" from the atomic
 * call, else "running" or "pending"), "" when there was nothing to stop, or
 * "unreachable" when the worker refuses the connection or is gone (parked,
 * stopped, no longer configured): nothing of Studio's can be running there.
 */
export async function cancelPrompt(promptId: string | null | undefined, request: QueueRequest) {
  if (!promptId) return "";
  try {
    const answer = (await request(`/api/jobs/${encodeURIComponent(promptId)}/cancel`, {
      method: "POST",
      headers: json,
      body: "{}",
      timeout: 10_000,
    })) as { cancelled?: unknown } | null;
    // Anything but its JSON answer (an older ComfyUI's 404/405, a front end catching the route) falls through.
    if (answer && typeof answer === "object" && typeof answer.cancelled === "boolean")
      return answer.cancelled ? "cancelled" : "";
  } catch {
    // Not there on this ComfyUI: do it the older way.
  }
  let queue: Queue | null;
  try {
    queue = (await request("/queue", { timeout: 10_000 })) as Queue | null;
  } catch (error) {
    const failure = error as WorkerError | null;
    if (
      failure?.noWorker ||
      /^(ECONNREFUSED|ENOTFOUND)$/.test(failure?.code || failure?.cause?.code || "")
    )
      return "unreachable";
    throw error;
  }
  const place = queuePlace(queue, promptId);
  if (place === "pending") {
    await request("/queue", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ delete: [promptId] }),
      timeout: 10_000,
    });
    // It may have started between the two calls; if so it is running now.
    const after = (await request("/queue", { timeout: 10_000 }).catch(() => null)) as Queue | null;
    if (queuePlace(after, promptId) !== "running") return "pending";
  } else if (place !== "running") {
    return "";
  }
  await request("/interrupt", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ prompt_id: promptId }),
    timeout: 10_000,
  });
  return "running";
}

/**
 * Whether a failed request means ComfyUI is briefly out of reach (refused,
 * reset, timed out, a proxy's 5xx) rather than an answer that will not change.
 */
export function isTransientComfyError(cause: unknown) {
  const error = cause as WorkerError | null;
  if (!error) return false;
  if (Number(error.status) >= 500) return true;
  if (Number(error.status)) return false;
  const code = error.code || error.cause?.code || "";
  return (
    cause instanceof TypeError ||
    error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_\w+)$/.test(
      code,
    ) ||
    /fetch failed|socket hang up|terminated|other side closed/i.test(error.message || "")
  );
}

// How long ComfyUI may stay silent before a run is given up on (tests pass a shorter one).
const defaultLostAfterMs = 60_000;

// A worker that takes the connection but answers slowly is busy (decoding and saving a long video), not gone.
const defaultBusyLostAfterMs = 20 * 60_000;

const lostConnectionMessage =
  "ComfyUI stopped answering for over a minute, so this run was given up.";
const busyLostMessage =
  "ComfyUI stayed too busy to answer for over 20 minutes, so this run was given up.";
const droppedRunMessage =
  "ComfyUI no longer has this run. It may have restarted, or the run was removed from its queue.";

/**
 * Follows one queued prompt until ComfyUI has its result, through `request` (comfyOn). Each `check()` asks
 * ComfyUI's history once and answers:
 *   { state: "done", entry }          - the history entry is there
 *   { state: "waiting", reconnected } - still queued or running
 *   { state: "reconnecting", delayMs, sinceMs } - ComfyUI is out of reach; ask again after delayMs
 *   { state: "waiting", busy: true }  - ComfyUI took the request but did not answer in time (busy)
 * and throws once ComfyUI has been out of reach for `lostAfterMs` (busy and
 * silent for `busyLostAfterMs`), or when the
 * prompt is neither queued, running nor in the history (dropped by a restart
 * or removed from ComfyUI's own queue). Any sign of life (a request that
 * answered, a progress message on the socket via `alive()`) resets the clock.
 */
export function promptTracker(
  promptId: string,
  {
    request,
    now = Date.now,
    lostAfterMs = defaultLostAfterMs,
    busyLostAfterMs = defaultBusyLostAfterMs,
    verifyEvery = 10,
    pollTimeoutMs = 15_000,
  }: TrackingOptions,
) {
  let lastAlive = now();
  let downSince: number | null = null;
  let failures = 0;
  let polls = 0;
  let missingChecks = 0;
  let verifyNext = false;

  const noteAlive = () => {
    lastAlive = now();
  };
  const reconnecting = (): Observation => {
    failures += 1;
    if (downSince === null) downSince = now();
    if (now() - Math.max(downSince, lastAlive) >= lostAfterMs) {
      throw Object.assign(new Error(lostConnectionMessage), { lostConnection: true });
    }
    // 1 s, 2 s, 4 s, then every 5 s: quick for a blip, calm for a restart.
    return {
      state: "reconnecting",
      delayMs: Math.min(5000, 1000 * 2 ** Math.min(failures - 1, 3)),
      sinceMs: now() - downSince,
    };
  };
  const ask = async <Answer>(pathname: string) => {
    try {
      const answer = (await request(pathname, { timeout: pollTimeoutMs })) as Answer | null;
      noteAlive();
      return { answer };
    } catch (error) {
      if (!isTransientComfyError(error)) throw error;
      // Timed out: ComfyUI took the request but is too busy to answer yet. Its run goes on, so this is
      // waiting, not reconnecting; only a long silence (no answer, no socket message) gives the run up.
      if (isComfyTimeout(error)) {
        downSince = null;
        failures = 0;
        if (now() - lastAlive >= busyLostAfterMs)
          throw Object.assign(new Error(busyLostMessage), { lostConnection: true });
        return { down: { state: "waiting", busy: true, reconnected: false } as const };
      }
      return { down: reconnecting() };
    }
  };

  return {
    alive: noteAlive,
    async check({ verify = false } = {}): Promise<Observation> {
      if (verify) verifyNext = true;
      const history = await ask<History>(`/history/${encodeURIComponent(promptId)}`);
      if (history.down) return history.down;
      const wasDown = downSince !== null;
      if (wasDown) verifyNext = true;
      downSince = null;
      failures = 0;
      const entry = history.answer?.[promptId];
      if (entry) return { state: "done", entry, reconnected: wasDown };
      polls += 1;
      // After a gap, and now and then anyway: is the prompt still somewhere?
      if (!verifyNext && polls % verifyEvery !== 0 && !missingChecks)
        return { state: "waiting", reconnected: wasDown };
      verifyNext = false;
      const queue = await ask<Queue>("/queue");
      if (queue.down) return queue.down;
      if (queuePlace(queue.answer, promptId)) {
        missingChecks = 0;
        return { state: "waiting", reconnected: wasDown };
      }
      // It may have finished between the two requests: history is written before the queue lets go.
      const again = await ask<History>(`/history/${encodeURIComponent(promptId)}`);
      if (again.down) return again.down;
      const finished = again.answer?.[promptId];
      if (finished) return { state: "done", entry: finished, reconnected: wasDown };
      // ComfyUI's queue listing is read without a lock; only a second miss in a row counts.
      missingChecks += 1;
      if (missingChecks >= 2)
        throw Object.assign(new Error(droppedRunMessage), { droppedRun: true });
      return { state: "waiting", reconnected: wasDown };
    },
  };
}
