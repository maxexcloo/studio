export type QueueStatus =
  | "writing"
  | "queued"
  | "waiting"
  | "starting"
  | "running"
  | "saving"
  | "completed"
  | "failed"
  | "cancelled";
/** The longest prompt Studio writes, keeps or accepts, in characters. */
export const maxPromptCharacters = 4000;
/** Not yet handed to a provider: the work a pause holds and a move reorders. */
export const pendingStatuses: ReadonlySet<string> = new Set<QueueStatus>([
  "writing",
  "queued",
  "waiting",
]);
/** Handed to a provider and not yet done. */
export const activeStatuses: ReadonlySet<string> = new Set<QueueStatus>([
  "starting",
  "running",
  "saving",
]);
/** A gallery item or ComfyUI run in one of these is finished: saved, failed or cancelled. */
export const finishedItemStatuses: ReadonlySet<string> = new Set(["done", "failed", "cancelled"]);
/** A job in one of these is done and changes no more. */
export const terminalStatuses: ReadonlySet<string> = new Set<QueueStatus>([
  "completed",
  "failed",
  "cancelled",
]);
/** The waiting reason of work held by a paused queue, wherever a waiting reason shows. */
export const pausedReason = "Paused";
/** Whether the account paused its own queue, and whether an administrator paused everyone's. */
export interface QueuePause {
  mine: boolean;
  all: boolean;
}
export type GenerationOperation = "image" | "refine" | "animate" | "upscale";
export type GenerationInput = Record<string, unknown>;
/**
 * A generation whose prompt the prompt assistant writes as the queue item's first stage
 * (`input.writing`). The surface sets `kind` and its request; the stage adds the written `prompt`,
 * the `thinking` behind it and the text `model`, and the item then queues for generation.
 */
export interface PromptWriting {
  kind: "animate" | "dream" | "set";
  prompt?: string;
  thinking?: string;
  model?: string;
  /** The result's title, when the writer gave one with the prompt. */
  title?: string;
  [request: string]: unknown;
}
/**
 * The cloud model that refused a run for quota or moderation before Studio moved it to a local one
 * (`input.fallbackFrom`, kept in its results' settings), with the provider's reason.
 */
export interface FallbackFrom {
  provider: string;
  model: string;
  profileId: string;
  reason: string;
}
/** Whether an input still waits for its prompt to be written. */
export const awaitsWriting = (input: GenerationInput) => {
  const writing = input.writing as PromptWriting | undefined;
  return Boolean(writing && typeof writing === "object" && typeof writing.prompt !== "string");
};
export type QueueMedia = Record<string, unknown> & { id?: string; url?: string };
export interface QueueProgress extends Record<string, unknown> {
  phase?: string;
  value?: number;
  max?: number;
  steps?: boolean;
  endsAt?: number;
  etaMs?: number;
  estimated?: boolean;
  thinking?: string;
  prompt?: string;
}

export interface StudioSession {
  id: string;
  title: string;
  /** An MCP client's session; the conversation the client names (X-Studio-Conversation-Id) has one. */
  mcp?: { conversationId?: string };
  createdAt: string;
  updatedAt: string;
}

export interface QueueJob {
  id: string;
  jobId: string;
  sessionId: string;
  parentJobId?: string;
  /**
   * The result this run was made from (Edit, Recreate, Animate and the like), one of `parentJobId`'s
   * results when the run joined that job's session. Its gallery results keep it (`resultSource`).
   */
  parentItemId?: string;
  operation: GenerationOperation;
  status: QueueStatus;
  /** A stop has been requested and the generation is still active. */
  cancelling?: true;
  reason: string;
  input: GenerationInput;
  items: QueueMedia[];
  outputs: QueueMedia[];
  progress?: QueueProgress;
  providerJobId?: string;
  backend?: string;
  /** The set of jobs one request queued together (an MCP `generate` call of several, a split run). */
  queueSet?: string;
  /** The first job of one prompt's Count, when its outputs need separate provider runs. */
  queueBatch?: string;
  /** Dream's background work, queued below every account's own work. */
  dream?: true;
  /** Failed while its worker was short of memory; Studio restarts the worker and runs it again. */
  retrying?: true;
  /** Its failure won't change on a retry: the request was refused, or a part it needs is missing. */
  permanent?: true;
  /** When the gallery lists the job's results: a retry keeps its failed original's place. */
  galleryAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** The outer Queue row, or the inner row for one prompt's split Count. */
export function queueSetGroup(job: Pick<QueueJob, "input" | "queueSet"> & { dream?: boolean }) {
  if (job.dream) return job.input.kind === "video" ? "dream:video" : "dream:image";
  return job.queueSet ? `set:${job.queueSet}` : undefined;
}

export function queuePromptGroup(job: Pick<QueueJob, "queueBatch">) {
  return job.queueBatch ? `prompt:${job.queueBatch}` : undefined;
}

/** The scheduler sends the visible waiting order separately from the stored drag order. */
export function jobsInDispatchOrder<Job extends Pick<QueueJob, "id" | "status" | "dream">>(
  jobs: Job[],
  waiting?: string[],
) {
  const active: Job[] = [];
  const failed: Job[] = [];
  const pending = new Map<string, Job>();
  const waitingIds = new Set(waiting);
  for (const job of jobs) {
    const writing = waiting && job.status === "writing" && !waitingIds.has(job.id);
    if (activeStatuses.has(job.status) || writing) active.push(job);
    else if (pendingStatuses.has(job.status)) pending.set(job.id, job);
    else if (job.status === "failed") failed.push(job);
  }
  const ordered: Job[] = [];
  for (const id of waitingIds) {
    const job = pending.get(id);
    if (!job) continue;
    ordered.push(job);
    pending.delete(id);
  }
  const unranked = [...pending.values()];
  return [
    ...active,
    ...ordered,
    ...unranked.filter((job) => !job.dream),
    ...unranked.filter((job) => job.dream),
    ...failed,
  ];
}

export const queueCursorHeader = "X-Studio-Queue-Cursor";

export interface QueueResponse {
  pausedGroups?: string[];
  jobs: QueueJob[];
  clearableFailedSets?: string[];
  /** Asked with `since`: every listed job's ID in queue order, `jobs` holding only those changed. */
  ids?: string[];
  /** Current place among waiting jobs on each resource, including for unchanged jobs in a delta. */
  queuePositions?: Record<string, number>;
  /** Waiting jobs can trade places with jobs in the same group. */
  queueMoveGroups?: Record<string, string>;
  queueWorkers?: Record<string, string>;
  /** Waiting IDs in dispatch order within each resource. Parallel resources have no shared rank. */
  queueOrder?: string[];
  paused: QueuePause;
}

export interface QueueCancelAllResponse {
  outcomes: { job: QueueJob; cancelRequested: boolean; error?: string }[];
}

export interface QueueRetryResponse {
  outcomes: ({ id: string; replacement: string } | { id: string; error: string })[];
}

/** Settings › Workers › Unfinished Items: any account's job that has not finished. */
export interface UnfinishedJob extends QueueJob {
  ownerId: string;
}
