import type { GenerationInput, GenerationOperation, QueueMedia } from "../../shared/queue.ts";
import { maxImageCount } from "../../shared/resolution.ts";
import { referencedResult } from "../../shared/versions.ts";
import { step } from "../event-loop.js";
import { GenerationQueue } from "./queue.ts";
import {
  DreamCeilingError,
  type OwnedJob,
  type QueueOrigin,
  type QueuedCopy,
  Store,
  queuePriority,
} from "./store.ts";

export type GenerationAccount = Record<string, unknown> & {
  userId: string;
  role: string;
  authenticated?: boolean;
};
export interface DomainResponse {
  status: number;
  payload: Record<string, unknown>;
}
export interface GenerationScope {
  sessionId: string;
  operation: Exclude<GenerationOperation, "upscale">;
  parentJobId?: string;
  /** The owner's result the run is made from, as the caller checked it. */
  parentItemId?: string;
}
interface AdmissionOptions {
  store: Store;
  queue: GenerationQueue;
  validate(input: GenerationInput, account?: GenerationAccount): Promise<DomainResponse>;
  resourceFor(input: GenerationInput, priority?: number): Promise<string>;
  dreamResource?(
    input: GenerationInput,
    ownerId: string,
    account?: GenerationAccount,
  ): Promise<{ resource?: string; wait?: string } | undefined>;
  pendingItems(id: string, input: GenerationInput): QueueMedia[];
  revision(): number;
  /** How many images the selected workflow can make in one provider request. */
  imageBatchSize?(input: GenerationInput): number | undefined;
  /** Hears each newly queued job, for the taste profile; must not throw. */
  admitted?(job: OwnedJob): void;
}

/** Split only the counts the selected provider can't make in one run. */
function splitRuns(input: GenerationInput, batchSize = maxImageCount): GenerationInput[] {
  const count = Math.min(maxImageCount, Math.max(1, Math.round(Number(input.count) || 1)));
  if (count <= batchSize) return [input];
  const seed = Number(input.seed);
  return Array.from({ length: Math.ceil(count / batchSize) }, (_, index) => ({
    ...input,
    count: Math.min(batchSize, count - index * batchSize),
    seed:
      (input.seed === 0 || input.seed) && Number.isFinite(seed)
        ? String(seed + index * batchSize)
        : "",
  }));
}

/** HTTP and MCP share durable admission, identity, validation and idempotency. */
export function createGenerationAdmission(options: AdmissionOptions) {
  const locks = new Map<string, Promise<void>>();
  return async (
    input: GenerationInput,
    account?: GenerationAccount,
    scope?: GenerationScope,
    origin?: QueueOrigin,
  ): Promise<DomainResponse> => {
    if (account?.authenticated === false)
      return { status: 401, payload: { ok: false, error: "This account no longer has access." } };
    const ownerId = account?.userId || "";
    const scopedSession = scope && options.store.session(ownerId, scope.sessionId);
    if (scope && !scopedSession) return { status: 404, payload: { error: "Session not found." } };
    const parent = scope?.parentJobId ? options.store.job(ownerId, scope.parentJobId) : undefined;
    if (scope?.parentJobId && parent?.sessionId !== scope.sessionId)
      return { status: 400, payload: { error: "Parent generation must belong to this session." } };
    const clientId = String(input.clientJobId || "").replace(/[^\w-]/g, "");
    let release: (() => void) | undefined;
    if (clientId) {
      while (locks.has(clientId)) await locks.get(clientId);
      locks.set(
        clientId,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
    }
    try {
      let job = clientId ? options.store.job(ownerId, clientId) : undefined;
      if (job && scope && job.sessionId !== scope.sessionId)
        return { status: 409, payload: { error: "That generation belongs to another session." } };
      if (!job) {
        const checked = await step("validate", () => options.validate(input, account));
        if (checked.status >= 400) return checked;
        const title = String(
          (origin?.priority === queuePriority.mcp &&
            (input.resultSet as { title?: string } | undefined)?.title) ||
            input.prompt ||
            "Generation",
        ).slice(0, 100);
        // MCP work (its queue tier) joins its conversation's session; other unscoped work gets its own.
        const session = () =>
          (
            scopedSession ||
            (origin?.priority === queuePriority.mcp
              ? options.store.mcpSession(
                  ownerId,
                  title,
                  (input.chat as { conversationId?: string } | undefined)?.conversationId,
                )
              : options.store.createSession(ownerId, title))
          ).id;
        // Split Counts share one set and advance the seed by the images in each earlier run.
        const copies = splitRuns(input, options.imageBatchSize?.(input));
        const queueSet =
          copies.length > 1
            ? origin?.queueSet || crypto.randomUUID()
            : origin?.priority === queuePriority.dream
              ? origin?.queueSet || "dream"
              : undefined;
        const firstId = clientId || crypto.randomUUID();
        const queueBatch = origin?.queueBatch || (copies.length > 1 ? firstId : undefined);
        const first = queueBatch ? options.store.job(ownerId, queueBatch) : undefined;
        const ready =
          origin?.priority === queuePriority.dream
            ? await options.dreamResource?.(input, ownerId, account)
            : undefined;
        if (ready?.wait) return { status: 409, payload: { error: ready.wait } };
        const resource =
          first?.resource ||
          ready?.resource ||
          (await step("resource", () => options.resourceFor(input, origin?.priority)));
        const queued: QueuedCopy[] = [];
        for (const [index, copy] of copies.entries())
          queued.push({
            input: copy,
            operation: scope?.operation || (input.kind === "video" ? "animate" : "image"),
            parentJobId: scope?.parentJobId,
            resource,
            requestedId: index ? (clientId ? `${clientId}-${index + 1}` : undefined) : firstId,
            origin: {
              ...origin,
              ...(queueSet ? { queueSet } : {}),
              ...(queueBatch ? { queueBatch } : {}),
              // Otherwise a run in its parent's session is made from its parent's result only when it uses it as its reference.
              parentItemId:
                scope?.parentItemId ??
                origin?.parentItemId ??
                (parent && referencedResult(input, parent)),
            },
          });
        let jobs: OwnedJob[];
        try {
          jobs = await step("enqueue", () => options.store.enqueueAll(ownerId, session, queued));
        } catch (error) {
          if (error instanceof DreamCeilingError)
            return { status: 429, payload: { ok: false, error: error.message } };
          const failure = error as Error & { code?: string };
          if (String(failure.code || "").startsWith("ERR_SQLITE"))
            return {
              status: 409,
              payload: { ok: false, error: "That generation ID is already in use." },
            };
          throw error;
        }
        await step("admitted", () => jobs.forEach((each) => options.admitted?.(each)));
        job = jobs[0];
      }
      void options.queue.tick();
      const items = job.items.length
        ? job.items
        : await step("pending items", () =>
            options.pendingItems(job!.id, { ...job!.input, ownerId, createdAt: job!.createdAt }),
          );
      return {
        status: 200,
        payload: { jobId: job.id, items, revision: options.revision(), sessionId: job.sessionId },
      };
    } finally {
      if (clientId) {
        locks.delete(clientId);
        release?.();
      }
    }
  };
}
