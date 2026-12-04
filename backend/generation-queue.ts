import type { ComposerInput } from "../shared/generation-input.ts";
import type { MediaItem } from "../shared/media.ts";
import { activeLora, profileOnBackend, runBackend } from "../shared/profiles.ts";
import type { GenerationInput } from "../shared/queue.ts";
import { isResolution, withResolution } from "../shared/resolution.ts";
import { visibleGenerationProfiles } from "./account/account-policy.ts";
import { accountAccessForId } from "./account/account-store.ts";
import { moveTargets, onWorkerOffline, routeJob } from "./comfy/backends.ts";
import { comfyOn } from "./comfy/comfy.ts";
import { jobs, setTerminalJob } from "./comfy/jobs.ts";
import { cancelPrompt, isTransientComfyError } from "./comfy/queue.ts";
import { forgetComfyRun } from "./comfy/traces.ts";
import type { DomainResponse } from "./domain/admission.ts";
import { createCloudQueueAdapter } from "./domain/cloud-adapter.ts";
import { localFallbackInput, localFallbackProfile } from "./domain/cloud-fallback.ts";
import type { RouteAccount } from "./domain/direct-route.ts";
import type { createDream } from "./domain/dream.ts";
import { createGenerationQueueAdapter } from "./domain/generation-adapter.ts";
import {
  GenerationQueue,
  type PromptWriter,
  mediaRank,
  modelOf,
  routeAdapters,
} from "./domain/queue.ts";
import { type OwnedJob, type Store, queuePriority } from "./domain/store.ts";
import { createUpscaleQueueAdapter } from "./domain/upscale-adapter.ts";
import { acceptedWork, workloadQueue } from "./domain/workload-queue.ts";
import { ingestRunResults, removeComfyFiles } from "./gallery/media-store.ts";
import { withPngText } from "./gallery/png-text.ts";
import { storedWritingRecord } from "./gallery/records.ts";
import { galleryItem, galleryItems, replaceGalleryJob, updateGalleryJob } from "./gallery/store.ts";
import { resultSource } from "./gallery/version-sources.ts";
import {
  customImageBatchSize,
  getCustomWorkflow,
  workflowOnBackend,
} from "./generation/custom-workflows.ts";
import type { createGenerationSubmission } from "./generation/generation-routes.ts";
import { sameModelPeers } from "./generation/validation.ts";
import { workflowLoraBase } from "./lora/radiance.ts";
import type { createModelCatalogue } from "./model/catalogue.ts";
import { writeBytesFileAsync } from "./persistence/json-store.ts";
import { mediaRoot, mediaSubfolder } from "./persistence/media-paths.ts";
import type { createAssistant } from "./prompting/assistant.ts";
import { recordGenerationPrompts } from "./prompting/prompt-history.ts";
import { writingIssue, writingRequest } from "./prompting/prompt-stage.ts";
import type { CliProxyMedia } from "./providers/cliproxy.ts";
import { providerMediaWriter } from "./providers/media.ts";
import type { studioCloudProfiles } from "./providers/profiles.ts";
import { recoverRadianceJob, stopRadianceImage } from "./providers/radiance-jobs.ts";
import type { Benchmarks } from "./runtime/benchmarks.ts";
import type { RuntimeController } from "./runtime/controller.ts";
import { logEvent, logWarning } from "./runtime/crash-log.ts";
import {
  capabilityForProfile,
  defaultWorkerId,
  isRadianceWorker,
  isStandaloneUpscaleWorker,
  listWorkers,
  workerById,
} from "./runtime/workers.ts";
import { prepareUpscale, runStandaloneUpscale, runUpscaleJob } from "./upscale/jobs.ts";
import { radianceUpscalePlacement, stopStandalone } from "./upscale/standalone.ts";

type QueueSetup = {
  assistantEngine?: ReturnType<typeof createAssistant>;
  catalogue: ReturnType<typeof createModelCatalogue>;
  completed: (items: MediaItem[]) => void;
  dream: () => Pick<
    ReturnType<typeof createDream>,
    "idleWait" | "idleWaitForJob" | "useLoadedProfile" | "queuedProfileIssue"
  >;
  dreamImageSwitchMinutes: () => number;
  generationRoutes: ReturnType<typeof createGenerationSubmission>;
  promptStage?: PromptWriter;
  recoverRunningJobs: () => Promise<void>;
  runtime?: { controller: RuntimeController; benchmarks?: Benchmarks } | null;
  store: Store;
} & (
  | { cloudProvider: CliProxyMedia; directCloud: ReturnType<typeof studioCloudProfiles> }
  | { cloudProvider?: CliProxyMedia; directCloud?: undefined }
);

type QueueInput = GenerationInput &
  Partial<Pick<ComposerInput, "profileId" | "prompt" | "referenceAssets" | "loras">> & {
    profileBackend?: string;
  };

/**
 * Studio's generation queue (domain/queue.ts) and its adapters: local workers, with their GPU
 * deployments leased while a job runs, the direct cloud profiles and smart upscales. Answers the
 * queue, where a job is queued (`queueResourceFor`) and the check every generation passes before
 * it is admitted (`validateGenerationInput`). `completed(items)` hears each finished job's results.
 */
export function createGenerationQueue({
  assistantEngine,
  catalogue,
  cloudProvider,
  completed,
  directCloud,
  dream,
  dreamImageSwitchMinutes,
  generationRoutes,
  promptStage,
  recoverRunningJobs,
  runtime,
  store,
}: QueueSetup) {
  const { loadComfyContext, mediaModels, workerWorkloads } = catalogue;
  // This runtime owns only the IDs persisted in its own SQLite queue and gallery.
  const mediaLeases = new Map<string, ReturnType<RuntimeController["retain"]>>();
  const restoringRuns = new Set<string>();
  const releaseLease = (id: string) => {
    mediaLeases.get(id)?.release();
    mediaLeases.delete(id);
  };
  // Jobs whose admission, which takes their lease, is under way.
  const admitting = new Set<string>();
  // Work goes to a worker picked by load (pickWorker in workers.ts); MCP and Dream break ties
  // towards the last worker, keeping the first free for manual work.
  async function queueResourceFor(input: QueueInput, priority: number = queuePriority.manual) {
    if (directCloud?.isProfile(input)) return "provider:cliproxyapi";
    const models = await mediaModels(false, { wait: false })
      .then((result) => result.models)
      .catch(() => ({ profiles: [] }));
    const profile = models.profiles?.find((item) => item.id === input.profileId);
    const capability = profile
      ? capabilityForProfile(profile)
      : input.kind === "video"
        ? "video"
        : "image";
    const worker = routeJob(capability, {
      profileId: input.profileId,
      backend: input.profileBackend,
      loads: generationQueue.loads(),
      model: modelOf(input),
      last: priority > queuePriority.manual,
    });
    return `worker:${worker?.id || defaultWorkerId() || ""}`;
  }
  async function dreamResource(input: QueueInput, ownerId: string, account: RouteAccount) {
    const delay = dream().idleWait(ownerId, input.kind === "video" ? "video" : "image");
    const waiting = delay ? { wait: delay } : undefined;
    if (!dream().useLoadedProfile(ownerId) || directCloud?.isProfile(input)) return waiting;
    const capability = input.kind === "video" ? "video" : "image";
    for (const worker of moveTargets(
      capability,
      input.profileId,
      input.profileBackend,
      () => true,
    )) {
      const resource = `worker:${worker.id}`;
      if (!generationQueue.usedProfile(input, resource)) continue;
      const match = await generationRoutes
        .residentProfileModel(input, worker.id, account)
        .catch(() => undefined);
      if (match) return { resource };
    }
    return waiting;
  }

  /** The deployments that can serve a job's worker; one- and two-GPU video share its address. */
  function managedWorkloads(job: OwnedJob): string[] {
    if (job.resource.startsWith("provider:cliproxyapi")) return [];
    return workerWorkloads(workerById(job.backend));
  }
  const queueAdapter = createGenerationQueueAdapter({
    // Radiance gives a run both cards only while every other job there runs the same model (generation-routes.ts).
    submitGeneration: (job, account, residentModel) =>
      generationRoutes.submitGeneration(job, account, {
        residentModel,
        splitBatch: Boolean(job.queueBatch),
        residentPermitted: () =>
          dream().useLoadedProfile(job.ownerId) && !store.job(job.ownerId, job.id)?.cancelRequested,
        sameModelOnly:
          !residentModel &&
          isRadianceWorker(workerById(job.backend)) &&
          sameModelPeers(
            job,
            store
              .openJobs()
              .filter((other) => other.id !== job.id && other.resource === job.resource),
          ),
      }),
    jobs,
    items: (job) => galleryItems({ jobId: job.id, ownerId: job.ownerId }),
    accountForOwner: accountAccessForId,
    durableSave: async (job) => {
      const records: MediaItem[] = galleryItems({
        jobId: job.id,
        ownerId: job.ownerId,
        status: "done",
      });
      const moved = await ingestRunResults(
        job.backend,
        records.map((item) => ({
          output: item,
          ...(item.upscale?.url ? { upscale: item.upscale } : {}),
        })),
        job.ownerId,
        { strict: true },
      );
      for (const result of moved.results)
        updateGalleryJob(result.output.id, {
          ...result.output,
          ...(result.upscale ? { upscale: result.upscale } : {}),
        });
      const live = jobs.get(job.id);
      if (live && (live.ownerId || "") === job.ownerId)
        jobs.set(job.id, {
          ...live,
          status: "done",
          error: "",
          outputs: galleryItems({ jobId: job.id, ownerId: job.ownerId, status: "done" }),
        });
      if (moved.comfyFiles.length) {
        await removeComfyFiles(job.backend, moved.comfyFiles);
        if (job.providerJobId)
          await forgetComfyRun(job.backend, { promptIds: [job.providerJobId] }).catch(() => false);
      }
    },
    cancelPrompt: async ({ id, promptId, backend }) => {
      if (!isRadianceWorker(workerById(backend))) return cancelPrompt(promptId, comfyOn(backend));
      if (stopRadianceImage(id)) restoringRuns.add(id);
    },
    recover: async (job) => {
      if (isRadianceWorker(workerById(job.backend)) && !jobs.has(job.id)) {
        const recovered = await recoverRadianceJob(job, store);
        if (recovered?.status === "starting") restoringRuns.add(job.id);
        else restoringRuns.delete(job.id);
        return recovered;
      }
      // Job recovery can follow it on its own worker before its prompt ID was recorded.
      if (!jobs.has(job.id))
        jobs.set(job.id, {
          status: job.cancelRequested || job.stallTimeout ? "cancelling" : "running",
          recovered: true,
          promptId: job.providerJobId,
          comfyBackend: job.backend,
          ownerId: job.ownerId || undefined,
        });
      await recoverRunningJobs();
    },
    eligible: async (job, residentOnly) => {
      const worker = workerById(job.backend);
      if (!job.backend || !worker) return "Waiting for its worker to be configured.";
      const workloads = managedWorkloads(job);
      if (workloads.some((id) => runtime?.benchmarks?.holding(id)))
        return `Waiting for the benchmark on ${worker.name} to finish.`;
      // A job moved to another worker leaves the lease its first worker gave it.
      const held = mediaLeases.get(job.id);
      if (held && !workloads.includes(held.workload.id)) releaseLease(job.id);
      let started = false;
      admitting.add(job.id);
      try {
        if (workloads.length && !mediaLeases.has(job.id))
          mediaLeases.set(
            job.id,
            await runtime!.controller.acquire(workloads, mediaRank(job), residentOnly),
          );
        started = true;
        await loadComfyContext(job.backend);
        if (isRadianceWorker(worker) && mediaLeases.get(job.id)?.workload.upscaleEngines?.length) {
          const placement = await radianceUpscalePlacement(worker);
          if (placement.mode !== "home") {
            const model =
              placement.mode === "upscaling" &&
              (await generationRoutes.radianceModel(job, accountAccessForId(job.ownerId)));
            if (!model || !placement.models.includes(model))
              throw new Error("Waiting for the upscale to release Radiance's second GPU.");
          }
        }
      } catch (error) {
        releaseLease(job.id);
        // A started worker's timeout or dropped connection reads as it being slow, not a raw error.
        return started && isTransientComfyError(error)
          ? `Waiting for ${worker.name} to answer.`
          : (error as Error).message;
      } finally {
        admitting.delete(job.id);
      }
    },
    settled: async (job) => {
      if (job.status === "failed")
        updateGalleryJob(job.id, { status: "failed", error: job.reason });
      if (job.status === "cancelled") updateGalleryJob(job.id, { status: "cancelled" });
      releaseLease(job.id);
    },
  });
  // Reconstruct leases synchronously before the HTTP listener accepts work.
  for (const job of store.openJobs().filter(acceptedWork)) {
    const workloads = managedWorkloads(job);
    if (workloads.length) mediaLeases.set(job.id, runtime!.controller.retain(workloads));
  }
  const directCloudAdapter =
    directCloud &&
    createCloudQueueAdapter({
      store,
      provider: cloudProvider,
      resolve: directCloud.resolve,
      rememberPrompt: ({ input, ownerId }) =>
        recordGenerationPrompts({ prompt: (input as QueueInput).prompt, ownerId }),
      saveMedia: providerMediaWriter(mediaRoot, mediaSubfolder, writeBytesFileAsync, withPngText),
      saveGallery: async (job, outputs, request) => {
        await replaceGalleryJob(
          job.id,
          outputs,
          {
            ...job.input,
            galleryAt: job.galleryAt,
            ...(job.dream && { dream: { state: "unseen", ...job.dream } }),
            kind: request.kind,
            ownerId: job.ownerId,
            model: String(job.input.model || job.input.profileId || ""),
            modelName: request.model,
            comfyBackend: "cliproxyapi",
            width: outputs[0]?.width || request.width,
            height: outputs[0]?.height || request.height,
            duration: request.duration,
            resolution: request.resolution,
            quality: request.quality,
          },
          jobs,
        );
      },
    });
  const upscaleQueueAdapter = createUpscaleQueueAdapter({
    store,
    jobs,
    itemFor: (ownerId, itemId) => galleryItem(itemId, ownerId),
    execute: async (job, callbacks) => {
      const account = job.ownerId ? accountAccessForId(job.ownerId) : undefined;
      if (!job.providerJobId && job.ownerId && !account?.authenticated)
        throw new Error("This account can no longer upscale images.");
      const context = job.providerJobId
        ? { info: undefined, stats: undefined }
        : await loadComfyContext(job.backend);
      if (isStandaloneUpscaleWorker(workerById(job.backend)))
        return runStandaloneUpscale(
          job,
          galleryItem(job.input.galleryItemId, job.ownerId),
          context.info,
          callbacks,
        );
      return runUpscaleJob(
        job.backend,
        job.id,
        job.input.upscaleBody as Parameters<typeof runUpscaleJob>[2],
        context,
        undefined,
        {
          ...callbacks,
          promptId: job.providerJobId,
          plan: job.input.upscalePlan as NonNullable<Parameters<typeof runUpscaleJob>[5]>["plan"],
        },
      );
    },
    cancelPrompt: (promptId, backend) =>
      isStandaloneUpscaleWorker(workerById(backend))
        ? Promise.resolve()
        : cancelPrompt(promptId, comfyOn(backend)),
    eligible: async (job, residentOnly) => {
      if (
        job.parentJobId &&
        (store.unfinished(job.ownerId, job.parentJobId) || mediaLeases.has(job.parentJobId))
      )
        return "Waiting for the original generation to finish saving.";
      return queueAdapter.eligible?.(job, residentOnly);
    },
    settled: async (job) => {
      const item = galleryItem(job.input.galleryItemId, job.ownerId);
      if (item && item.upscale?.jobId === job.id && ["failed", "cancelled"].includes(job.status))
        updateGalleryJob(item.id, {
          upscale: {
            ...item.upscale,
            status: job.status,
            // A cancelled upscale leaves the original as it was; only a failure says why.
            error: job.status === "failed" ? job.reason : "",
            progress: null,
          },
        });
      if (job.providerJobId && isStandaloneUpscaleWorker(workerById(job.backend)))
        await stopStandalone(job.backend, job.id, true).catch(() => {});
      await queueAdapter.settled?.(job);
    },
  });
  const generationAdapter = routeAdapters((job) =>
    job.operation === "upscale"
      ? upscaleQueueAdapter
      : directCloudAdapter && job.resource.startsWith("provider:cliproxyapi")
        ? directCloudAdapter
        : queueAdapter,
  );
  const generationQueue: GenerationQueue = new GenerationQueue(
    store,
    {
      ...generationAdapter,
      imageBatchSize: customImageBatchSize,
      dreamImageSwitchMinutes,
      dreamIdleWait: (job) => dream().idleWaitForJob(job),
      dreamResidentModel: (job) => {
        if (
          !dream().useLoadedProfile(job.ownerId) ||
          !generationQueue.usedProfile(job.input, job.resource)
        )
          return;
        const account = job.ownerId ? accountAccessForId(job.ownerId) : undefined;
        if (job.ownerId && !account?.authenticated) return;
        return generationRoutes
          .residentProfileModel(job.input, job.backend, account)
          .then((model) => (typeof model === "string" ? model : undefined))
          .catch(() => undefined);
      },
      releaseAdmission: (job) => releaseLease(job.id),
      async saveOutputs(job) {
        const saved = await generationAdapter.saveOutputs(job);
        if (job.smartUpscale && saved?.status === "completed")
          queueSmartUpscales(store, job, job.smartUpscale);
        return saved;
      },
      submit: async (job, residentModel) => {
        const refusal = job.dream && (await dream().queuedProfileIssue(job));
        return refusal
          ? { status: "failed", reason: refusal, permanent: true }
          : generationAdapter.submit(job, residentModel);
      },
      // A cloud job refused for quota or moderation continues on a local model the account may use.
      fallBack: async (job) => {
        const account = job.ownerId ? accountAccessForId(job.ownerId) : undefined;
        if (job.operation === "upscale" || (job.ownerId && !account?.authenticated)) return;
        // Recently failing profiles are passed over, as MCP's pick does.
        const models = catalogue.withFailing((await mediaModels(false, { wait: false })).models);
        const profiles = account
          ? visibleGenerationProfiles(models.profiles || [], account)
          : models.profiles || [];
        const profile = localFallbackProfile(job.input, profiles, models.defaults);
        if (!profile) return;
        const input = localFallbackInput(job.input, profile, {
          provider: "cliproxyapi",
          model:
            store.providerRecord<{ request?: { model?: string } }>(job.ownerId, job.id)?.request
              ?.model || modelOf(job.input),
          profileId: modelOf(job.input),
          reason: job.reason,
        });
        const checked = await validateGeneration(input, account as RouteAccount);
        if (checked.status >= 400) throw new Error(checked.payload.error as string | undefined);
        return { input, resource: await queueResourceFor(input, job.priority) };
      },
      // A local generation may move to another idle worker that runs it until it starts.
      alternatives: (job) => {
        if (job.dream && dream().useLoadedProfile(job.ownerId) && dream().idleWaitForJob(job))
          return [job.resource];
        const input: QueueInput = job.input;
        const capability = input.kind === "video" ? "video" : "image";
        return job.resource.startsWith("worker:") && job.operation !== "upscale"
          ? moveTargets(
              capability,
              input.profileId,
              input.profileBackend,
              (worker: ReturnType<typeof listWorkers>[number]) =>
                workerWorkloads(worker).length > 0,
            ).map((worker) => `worker:${worker.id}`)
          : [];
      },
      slots: (resource) =>
        (resource.startsWith("worker:") && workerById(resource.slice("worker:".length))?.slots) ||
        1,
      async slotWait(job, running) {
        if (!isRadianceWorker(workerById(job.backend))) return;
        if (running.some((active) => restoringRuns.has(active.id)))
          return "Waiting for the worker to recover its interrupted run.";
        const wait = "Waiting for Radiance to finish before loading another model.";
        if (running.some((active) => modelOf(active.input) !== modelOf(job.input))) return wait;
        const models = running.map(
          (active) =>
            store.providerRecord<{ values?: { model?: string } }>(active.ownerId, active.id)?.values
              ?.model,
        );
        const [model] = models;
        if (!model || models.some((active) => active !== model)) return wait;
        const account = job.ownerId ? accountAccessForId(job.ownerId) : undefined;
        const next = await generationRoutes.radianceModel(job, account).catch(() => undefined);
        if (next !== model) return wait;
      },
      settled: async (job) => {
        restoringRuns.delete(job.id);
        if (job.admittedAt !== undefined)
          logEvent("Queue job timing", {
            job: job.id,
            worker: job.backend || "cloud",
            tier: job.priority ?? queuePriority.manual,
            status: job.status,
            admittedAt: job.admittedAt,
            admissionMs: Math.max(0, job.admittedAt - Date.parse(job.createdAt)),
            ...(job.savingAt === undefined
              ? {}
              : {
                  savingAt: job.savingAt,
                  saveMs: Math.max(0, Date.parse(job.updatedAt) - job.savingAt),
                }),
          });
        if (job.status === "failed")
          logWarning("Job failed", {
            job: job.id,
            worker: job.backend,
            reason: String(job.reason || "").slice(0, 200),
          });
        await generationAdapter.settled?.(job);
        // Dream writes new ideas, so its work that failed for good leaves the queue; its record stays.
        if (job.status === "failed" && job.dream && job.permanent) {
          store.save({ ...store.job(job.ownerId, job.id)!, cleared: true });
          logEvent("Dropped a Dream job that failed for good", { job: job.id });
        }
        if (job.status !== "completed") return;
        // Saved versions keep their source link and recorded origin.
        if (job.parentItemId)
          updateGalleryJob(job.id, {
            ...resultSource(job, job.parentItemId, {
              parent: job.parentJobId ? store.job(job.ownerId, job.parentJobId) : undefined,
              source: galleryItem(job.parentItemId, job.ownerId),
            }),
            ...(job.faceRedo ? { faceRedo: true } : {}),
          });
        const items = galleryItems({ jobId: job.id, ownerId: job.ownerId });
        completed(items);
      },
    },
    // A written prompt is checked for the job as it will run.
    promptStage &&
      (async (job, stream) => {
        const written = await promptStage(job, stream);
        return written;
      }),
  );
  // A worker that stops, restarts or goes offline no longer has the model it last ran loaded.
  onWorkerOffline((id: string) => generationQueue.unload(`worker:${id}`));
  runtime?.controller.onStop((workload) => {
    for (const worker of listWorkers())
      if (workerWorkloads(worker).includes(workload)) generationQueue.unload(`worker:${worker.id}`);
  });
  runtime?.controller.useQueue(
    workloadQueue({
      queue: generationQueue,
      leases: mediaLeases,
      admitting,
      workloads: managedWorkloads,
      endRun: (job, status, reason) => setTerminalJob(job.id, { status, error: reason }),
    }),
  );
  runtime?.benchmarks?.useQueue({
    busy: (workloadId) =>
      store
        .openJobs()
        .some((job) => acceptedWork(job) && managedWorkloads(job).includes(workloadId)),
    wake: () => void generationQueue.tick(),
  });
  async function validateGenerationInput(input: QueueInput, account: RouteAccount) {
    // Only the queue records a fallback (fallBack above).
    delete input.fallbackFrom;
    if (input.writing === undefined) return validateGeneration(input, account);
    const originalWriting = input.writing as { prompt?: unknown } | null;
    if (typeof originalWriting?.prompt === "string") {
      // Already written (a Dream variation): the record goes with the prompt it explains.
      const record = storedWritingRecord(input.writing);
      if (record) input.writing = { ...record, prompt: originalWriting.prompt };
      else delete input.writing;
      return validateGeneration(input, account);
    }
    // Written in the queue: only the request is admitted, and the rest is checked as it will run,
    // with a stand-in for the prompt still to be written.
    const writing = writingRequest(input.writing);
    input.writing = writing;
    const issue = writingIssue(writing, { engine: assistantEngine, account });
    if (issue) return { status: issue.status, payload: { error: issue.error } };
    input.prompt = "(written by the prompt assistant)";
    try {
      return await validateGeneration(input, account);
    } finally {
      input.prompt = "";
    }
  }
  async function validateGeneration(
    input: QueueInput,
    account: RouteAccount,
  ): Promise<DomainResponse> {
    // Store the backend Studio routes the run to, whether the profile has one graph or several.
    const profile =
      typeof input.profileId === "string" && input.profileId.startsWith("custom:")
        ? getCustomWorkflow(input.profileId)
        : null;
    if (profile?.backendIds?.length)
      input.profileBackend = runBackend(
        profile.backendIds.map((id: string) => {
          const own = workflowOnBackend(profile, id);
          return {
            id,
            references: own.mediaInputs?.length || 0,
            loras: Boolean(own.loraStack && workflowLoraBase(own)?.accepts),
          };
        }),
        profile.backend!,
        Boolean(input.referenceAssets?.length),
        input.loras?.some(activeLora) ?? false,
      );
    else if (profile?.backend) input.profileBackend = profile.backend;
    else delete input.profileBackend;
    if (isResolution(input.resolutionTier)) {
      const listed = (await mediaModels().catch(() => null))?.models?.profiles?.find(
        (profile) => profile.id === input.profileId,
      );
      const sized = profileOnBackend(listed, input.profileBackend);
      try {
        Object.assign(input, withResolution(input, sized));
      } catch (error) {
        return { status: 400, payload: { error: (error as Error).message } };
      }
    }
    if (directCloud?.isProfile(input)) {
      if (input.audioGuide != null)
        return {
          status: 400,
          payload: { error: "This model does not support a song guide." },
        };
      try {
        await directCloud.resolve({ ownerId: account?.userId || "", input });
        return { status: 200, payload: { ok: true } };
      } catch (error) {
        const failure = error as Error & { status?: number };
        return { status: failure.status || 400, payload: { error: failure.message } };
      }
    }
    return generationRoutes.validateInput(input, account);
  }
  return { dreamResource, generationQueue, queueResourceFor, validateGenerationInput };
}

/** Queue after saving originals but before completing their parent, so saving can be replayed. */
function queueSmartUpscales(
  store: Store,
  job: OwnedJob,
  { worker, quality, target }: NonNullable<OwnedJob["smartUpscale"]>,
) {
  const items = galleryItems({ jobId: job.id, ownerId: job.ownerId, status: "done" }).filter(
    (item: MediaItem) => item.type === "image" && item.url && !item.upscale,
  );
  if (!items.length) return;
  const children = new Map(
    store
      .jobs(job.ownerId, job.sessionId)
      .filter((child) => child.parentJobId === job.id && child.operation === "upscale")
      .map((child) => [child.input.galleryItemId, child]),
  );
  for (const item of items) {
    let child = children.get(item.id);
    if (!child) {
      const { body, plan } = prepareUpscale({ item, imageName: undefined, quality, target });
      child = store.enqueue(
        job.ownerId,
        job.sessionId,
        {
          prompt: item.prompt || "",
          galleryItemId: item.id,
          upscaleBody: body,
          upscalePlan: plan,
        },
        "upscale",
        job.id,
        `worker:${worker}`,
        undefined,
        { priority: job.priority },
      );
    }
    const status = ["cancelled", "failed"].includes(child.status) ? child.status : "queued";
    updateGalleryJob(item.id, {
      upscale: { quality, status, jobId: child.id, progress: null, error: child.reason },
    });
  }
}
