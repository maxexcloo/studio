import type { QueueMedia } from "../../shared/queue.ts";
import type { accountAccessForId } from "../account/account-store.ts";
import type { RouteAccount } from "./direct-route.ts";
import {
  type JobObservation,
  type QueueAdapter,
  goneOutputs,
  unreachableCancelReason,
} from "./queue.ts";
import type { OwnedJob } from "./store.ts";

type RecordValue = Record<string, any>;
interface GenerationAdapterOptions {
  /** generation-routes.ts's: starts the job on its worker. */
  submitGeneration(
    job: OwnedJob,
    account?: RouteAccount,
    residentModel?: string,
  ): Promise<{ status: number; payload: RecordValue }>;
  jobs: Map<string, RecordValue>;
  /** The job's own gallery items. */
  items(job: OwnedJob): RecordValue[];
  accountForOwner(ownerId: string): RouteAccount | ReturnType<typeof accountAccessForId>;
  durableSave?(job: OwnedJob): Promise<unknown>;
  cancelPrompt(job: { id: string; promptId: string; backend?: string }): Promise<unknown>;
  recover?(job: OwnedJob): Promise<JobObservation | void>;
  eligible?(job: OwnedJob, residentOnly?: boolean): Promise<string | undefined>;
  settled?(job: OwnedJob): Promise<void>;
}

/** The queue's local generations: generation-routes.ts runs them, jobs.ts reports their live state. */
export function createGenerationQueueAdapter(options: GenerationAdapterOptions): QueueAdapter {
  const current = (job: OwnedJob): RecordValue | undefined => {
    const live = options.jobs.get(job.id);
    return live && (live.ownerId || "") === job.ownerId ? live : undefined;
  };
  const observation = (job: OwnedJob): JobObservation | undefined => {
    const live = current(job);
    const items = options.items(job);
    const outputs = items.filter((item) => item.status === "done" && item.url);
    const details = {
      providerJobId: live?.promptId || job.providerJobId,
      backend: live?.comfyBackend || job.backend,
      items: items as QueueMedia[],
      outputs: outputs as QueueMedia[],
      ...(live?.progress ? { progress: live.progress } : {}),
    };
    if (live?.status === "done" || (outputs.length && (!live || live.terminalAt)))
      return { ...details, status: "completed" };
    if (live?.status === "failed")
      return {
        ...details,
        status: "failed",
        reason: live.error || "Generation failed.",
        ...(live.failure?.permanent && { permanent: true }),
      };
    if (live?.status === "cancelled")
      return { ...details, status: "cancelled", reason: "Generation cancelled." };
    if (live)
      return {
        ...details,
        status: "running",
        reason:
          live.status === "queued"
            ? "Accepted by the worker; waiting for execution."
            : live.status === "cancelling"
              ? live.error || "Cancelling the recorded generation."
              : "",
      };
    return undefined;
  };
  return {
    eligible: options.eligible,
    async submit(job, residentModel) {
      const account = job.ownerId ? options.accountForOwner(job.ownerId) : null;
      if (account?.authenticated === false || (job.ownerId && !account))
        return { status: "failed", reason: "This account no longer has access." };
      const { status, payload } = await options.submitGeneration(
        job,
        account || undefined,
        residentModel,
      );
      if (payload.deferredBeforeSubmission)
        return { status: "waiting", deferredBeforeSubmission: true, reason: String(payload.error) };
      if (status >= 400)
        return {
          status: "failed",
          reason: String(payload.error || `Generation refused (${status}).`),
          // Only a refusal that says so fails the same way again; a busy or swapping worker may not.
          ...(payload.permanent && { permanent: true }),
        };
      return observation(job) || { status: "running", items: payload.items || [] };
    },
    async observe(job) {
      let result = observation(job);
      if (!result && options.recover) {
        result = (await options.recover(job)) ?? observation(job);
      }
      return result;
    },
    async cancel(job) {
      const live = current(job);
      if (live && !live.terminalAt) options.jobs.set(job.id, { ...live, status: "cancelling" });
      const promptId = live?.promptId || job.providerJobId;
      const stopped = promptId
        ? await options.cancelPrompt({
            id: job.id,
            promptId,
            backend: live?.comfyBackend || job.backend,
          })
        : "";
      if (stopped === "unreachable")
        return { status: "cancelled", reason: unreachableCancelReason };
      // An unknown provider outcome stays recorded until recovery confirms cancellation.
    },
    async saveOutputs(job) {
      try {
        await options.durableSave?.(job);
      } catch (error) {
        // The worker no longer has an output its run recorded, such as one Studio already moved away.
        if ((error as { status?: number }).status === 404)
          throw goneOutputs(
            "Its outputs are no longer on its worker, so they couldn't be saved. Retry runs it again.",
          );
        throw error;
      }
      return observation(job);
    },
    settled: options.settled,
  } as QueueAdapter;
}
