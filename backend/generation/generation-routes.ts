import crypto from "node:crypto";

import type { ComposerInput } from "../../shared/generation-input.ts";
import { activeLora, profileOnBackend, slotMedia } from "../../shared/profiles.ts";
import type { GenerationInput } from "../../shared/queue.ts";
import { snapDimension } from "../../shared/resolution.ts";
import {
  type UpscaleQuality,
  type UpscaleRequest,
  upscaleQualities,
  upscaleTargets,
} from "../../shared/upscale.ts";
import {
  hasFullAccess,
  mayUseFeature,
  mayUseGenerationProfile,
} from "../account/account-policy.ts";
import type { accountAccessForId } from "../account/account-store.ts";
import {
  CardError,
  listCharacters,
  refusal as peopleRefusal,
  withPeople,
} from "../characters/cards.ts";
import { matchesWorkerBackend, routeProfile } from "../comfy/backends.ts";
import { inpaintInputNames, prepareInpaint } from "../comfy/inpaint.ts";
import { jobs, runJob } from "../comfy/jobs.ts";
import type { DomainResponse } from "../domain/admission.ts";
import { startFrameSize } from "../domain/animate-profile.ts";
import type { RouteAccount } from "../domain/direct-route.ts";
import type { OwnedJob, Store } from "../domain/store.ts";
import { type Graph, resolveImageMode } from "../domain/workflow-modes.ts";
import {
  makePendingItems,
  storedChatRecord,
  storedResultSet,
  storedWritingRecord,
} from "../gallery/records.ts";
import { galleryItems, galleryRevisionValue, putGalleryItems } from "../gallery/store.ts";
import { optionalLoraIssue, optionalLoraPolicyIssue } from "../lora/catalogue.ts";
import { loraInfos } from "../lora/info.ts";
import { withLoraTriggers } from "../lora/prompts.ts";
import { workflowLoraBase } from "../lora/radiance.ts";
import { loraAllowed } from "../model/catalogue.ts";
import { families } from "../model/family-catalogue.ts";
import type { ModelProfile as Profile } from "../model/models.ts";
import { markWorkflowUsed } from "../profile/workflow-catalogue.ts";
import { assistantRecord } from "../prompting/assistant-routes.ts";
import { recordGenerationPrompts } from "../prompting/prompt-history.ts";
import { runRadianceJob } from "../providers/radiance-jobs.ts";
import { RadianceClient, isRadianceNode, radianceSizeStep } from "../providers/radiance.ts";
import {
  audioGuideSourceForAccount,
  referenceExistsForAccount,
  stageReferenceAssetsForAccount,
} from "../reference/references.ts";
import type { RuntimeController } from "../runtime/controller.ts";
import { logEvent } from "../runtime/crash-log.ts";
import {
  capabilityForProfile,
  isRadianceWorker,
  listWorkers,
  noWorkerMessage,
  workerById,
  workerHas,
} from "../runtime/workers.ts";
import { dropsAutoUpscale, planRunUpscale } from "../upscale/combined-run.ts";
import { upscaleStatus } from "../upscale/graph.ts";
import {
  radianceUpscalePlacement,
  standaloneUpscaleWorker,
  standaloneWorkerInfo,
} from "../upscale/standalone.ts";
import { getCustomWorkflow } from "./custom-workflows.ts";
import { customWorkflowGraph } from "./graphs.ts";
import { dualGpuImageModel, sanitizeGenerateBody, validateReferenceSlots } from "./validation.ts";

type Input = GenerationInput &
  Partial<Pick<ComposerInput, "profileId" | "loras" | "referenceAssets" | "audioGuide">> & {
    profileBackend?: string;
    inpaint?: { mask?: unknown };
    autoUpscale?: Partial<UpscaleRequest>;
    workflow?: string;
    modelName?: string;
  };
type SubmissionAccount = RouteAccount | ReturnType<typeof accountAccessForId>;
type Sanitized = ReturnType<typeof sanitizeGenerateBody>;
type RawMask = NonNullable<Sanitized["inpaint"]> & { box?: never; crop?: never };
type StagedReference = ComposerInput["referenceAssets"][number] & {
  comfyName?: string;
  width?: number;
  height?: number;
};
type Body = Omit<Sanitized, "inpaint" | "referenceAssets"> & {
  inpaint: RawMask | Awaited<ReturnType<typeof prepareInpaint>>;
  referenceAssets: StagedReference[];
  comfyBackend?: string;
  ownerId?: string;
  queuedAt?: number;
  assistant?: ReturnType<typeof assistantRecord>;
  originalPrompt?: string;
  fallbackFrom?: unknown;
  writing?: ReturnType<typeof storedWritingRecord>;
  chat?: ReturnType<typeof storedChatRecord>;
  resultSet?: ReturnType<typeof storedResultSet>;
  dream?: Omit<NonNullable<OwnedJob["dream"]>, "state"> & { state: "unseen" | "draft" };
  typedPrompt?: string;
  profileId?: string;
  profileBackend?: string;
  family?: string;
  maskSkipped?: boolean;
  requestedSize?: { width: number; height: number };
  autoUpscale?: {
    quality: UpscaleQuality;
    faceDetail: boolean;
    target?: UpscaleRequest["target"];
  } | null;
  stagedInputNames?: string[];
  seedRandom?: boolean;
  clientJobId?: string;
  createdAt?: string;
  galleryAt?: string;
  startedAt?: number;
};
function requestedUpscale(
  request: Input["autoUpscale"],
  {
    kind,
    family,
    inpaint,
    referenceAssets,
    referenceRole,
  }: {
    kind?: string;
    family?: string;
    inpaint?: unknown;
    referenceAssets?: readonly unknown[];
    referenceRole?: unknown;
  },
) {
  if (
    kind !== "image" ||
    !request?.quality ||
    !upscaleQualities.includes(request.quality) ||
    dropsAutoUpscale({
      inpaint,
      referencesFamily: families[family || ""]?.references,
      hasReference: Boolean(referenceAssets?.length),
      referenceRole: referenceRole === "reference" ? "reference" : "edit",
    })
  )
    return null;
  const target = upscaleTargets.find((size) => size === Number(request.target));
  return {
    quality: request.quality,
    faceDetail: Boolean(request.faceDetail),
    ...(target === undefined ? {} : { target }),
  };
}

const canUpscaleInGraph = (worker: ReturnType<typeof workerById>) =>
  worker?.backend === "comfyui" && worker.capabilities.includes("upscale");

type Refusal = DomainResponse & { backend?: never; profile?: never; body?: never };
type Routed =
  | Refusal
  | { backend: string; profile?: never; offline?: never; payload?: never }
  | { backend: string; profile: Profile; offline: boolean; payload?: never };
type Prepared = Refusal | { body: Body; payload?: never };
type SubmissionOptions = {
  sameModelOnly?: boolean;
  splitBatch?: boolean;
  residentModel?: string;
  residentPermitted: () => boolean;
};
type Models = {
  models: {
    profiles: Profile[];
    workers?: { id: string; parked?: boolean; available?: boolean }[];
  };
};
type ComfyContext = {
  info: Parameters<typeof sanitizeGenerateBody>[1];
  stats?: Parameters<typeof sanitizeGenerateBody>[2];
};
type Setup = {
  controller?: RuntimeController;
  loadComfyContext: (backend: string) => Promise<ComfyContext>;
  mediaModels: (
    force?: boolean,
    options?: { wait?: boolean | ((worker: ReturnType<typeof listWorkers>[number]) => boolean) },
  ) => Promise<Models>;
  comfyDownMessage: (backend: string, detail?: string) => string;
  prompting: NonNullable<Parameters<typeof sanitizeGenerateBody>[3]>;
  store: Store;
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createGenerationSubmission({
  controller,
  loadComfyContext,
  mediaModels,
  comfyDownMessage,
  prompting,
  store,
}: Setup) {
  /**
   * Which worker runs this generation (workers.ts): one that has the
   * capability its profile needs, preferring an online one with the model, and
   * one with Upscale when Smart upscale is asked for. Nothing runs on a worker
   * without the capability, and nothing falls back to the cloud.
   */
  async function routeGeneration(
    input: Input,
    account: SubmissionAccount,
    pinnedBackend?: string,
    admission = false,
  ): Promise<Routed> {
    // An account that may not use every profile has its pick checked; single-user mode has none.
    const checked = Boolean(account) && !hasFullAccess(account);
    const workers = listWorkers();
    const kindCapability = input?.kind === "video" ? "video" : "image";
    if (!workers.length)
      return {
        status: 503,
        payload: { reason: "no-worker", error: noWorkerMessage(kindCapability) },
      };
    if (
      !checked &&
      input?.audioGuide == null &&
      !(admission && (input?.profileId || input?.model)) &&
      workers.length === 1 &&
      workers[0].capabilities.includes(kindCapability)
    )
      return { backend: workers[0].id };
    try {
      const matching = ({ models }: Models) =>
        models.profiles.find((item) => item.id === input?.profileId) ||
        models.profiles.find(
          (item) => item.workflow === input?.workflow && item.model === input?.model,
        );
      let available = await mediaModels(false, { wait: !admission });
      let profile = matching(available);
      if (admission) {
        if (!profile) {
          available = await mediaModels();
          profile = matching(available);
        } else {
          const selected = profile;
          const backend = input.profileBackend || selected.backend || "";
          const candidates = workers.filter(
            (worker) =>
              worker.capabilities.includes(capabilityForProfile(selected)) &&
              matchesWorkerBackend(worker, selected, backend),
          );
          const statuses = available.models.workers?.filter((worker) =>
            candidates.some((candidate) => candidate.id === worker.id),
          );
          if (
            statuses?.some((worker) => !worker.parked) &&
            !statuses.some((worker) => worker.available)
          ) {
            available = await mediaModels(false, {
              wait: (worker) => candidates.some((candidate) => candidate.id === worker.id),
            });
            profile = matching(available);
          }
        }
      }
      if (!profile) {
        if (
          kindCapability === "video" &&
          !workers.some((worker) => worker.capabilities.includes("video"))
        )
          return {
            status: 503,
            payload: { reason: "no-worker", error: noWorkerMessage("video") },
          };
        return {
          status: 400,
          payload: {
            error:
              "This profile is unavailable on its configured backend. Rescan models; the job was not submitted.",
          },
        };
      }
      // The profile authorised here is the one that runs: execution reads workflow and model.
      if (
        (input.workflow && input.workflow !== profile.workflow) ||
        (input.model && input.model !== profile.model)
      )
        return {
          status: 400,
          payload: {
            permanent: true,
            error: "The requested checkpoint does not match the selected model.",
          },
        };
      // An ordinary account runs the profile's own checkpoint (graphs.ts falls back to the selected
      // mode's), never a file named in the request; a reused result carries the one it ran.
      if (account && "role" in account && account.role === "user") delete input.modelName;
      if (checked) {
        if (!mayUseGenerationProfile(account, profile))
          return {
            status: 403,
            payload: {
              permanent: true,
              error: "This account cannot use the selected model.",
            },
          };
        if (
          Array.isArray(input?.loras) &&
          input.loras.some(activeLora) &&
          !mayUseFeature(account, "loras")
        )
          return {
            status: 403,
            payload: { permanent: true, error: "LoRAs are off for this account." },
          };
        const allowed = loraAllowed(account);
        const refused = (Array.isArray(input?.loras) ? input.loras : []).find(
          (item) => activeLora(item) && !allowed(String(item.name || "")),
        );
        if (refused)
          return {
            status: 403,
            payload: {
              permanent: true,
              error: `This account cannot use the LoRA “${refused.name}”.`,
            },
          };
      }
      // A combined profile runs only on the backend it names; one that isn't ready refuses with why.
      const backend = profile.backendOptions?.find(
        (option) => option.id === (input?.profileBackend || profile.backend),
      );
      if (backend && backend.ready === false)
        return {
          status: 409,
          payload: {
            reason: "backend-not-ready",
            error: `${backend.label} isn't ready for ${profile.label}: ${backend.reason}`,
          },
        };
      // A queued job submits to the worker the queue gave it, if that worker can still run it.
      const pinned =
        pinnedBackend && workerHas(pinnedBackend, capabilityForProfile(profile))
          ? pinnedBackend
          : "";
      const worker = pinned
        ? workerById(pinned)
        : routeProfile(profile, {
            prefers: input?.autoUpscale ? ["upscale"] : [],
            backend: backend ? backend.id : "",
          });
      if (!worker)
        return {
          status: 503,
          payload: { error: "The selected worker is no longer configured." },
        };
      // Video and audio slots take the account's own finished videos, which only Radiance reads.
      const slots = profileOnBackend(profile, input.profileBackend)?.mediaInputs || [];
      const kindOf = (reference: StagedReference) =>
        slotMedia(slots.find((slot) => slot.id === reference?.slot));
      const placed = Array.isArray(input.referenceAssets) ? input.referenceAssets : [];
      const clips = placed.filter((reference) => kindOf(reference) !== "image");
      // H3 pins keyframes or reads references, never both (providers/radiance.ts videoRequest).
      const keyframe = (reference: StagedReference) =>
        ["start", "end"].includes(slots.find((slot) => slot.id === reference?.slot)?.role || "");
      if (
        isRadianceWorker(worker) &&
        profile.kind === "video" &&
        placed.some(keyframe) &&
        placed.some((reference) => !keyframe(reference))
      )
        return {
          status: 400,
          payload: {
            permanent: true,
            error: "Use start and end frames or references, not both.",
          },
        };
      if (clips.length && (!isRadianceWorker(worker) || profile.kind !== "video"))
        return {
          status: 400,
          payload: {
            permanent: true,
            error: "Only Radiance video models take video and audio references.",
          },
        };
      if (
        clips.some(
          (reference) => !referenceExistsForAccount(account, reference.assetId, kindOf(reference)),
        )
      )
        return {
          status: 400,
          payload: {
            permanent: true,
            error:
              "Choose finished videos from your Studio Gallery for video and audio references.",
          },
        };
      if (input.audioGuide != null) {
        const configuration = profileOnBackend(profile, input.profileBackend);
        if (!isRadianceWorker(worker) || !configuration?.capabilities?.audioGuide)
          return {
            status: 400,
            payload: {
              permanent: true,
              error: "This model does not support a song guide.",
            },
          };
        try {
          audioGuideSourceForAccount(account, input.audioGuide.assetId);
        } catch (error) {
          return {
            status: 400,
            payload: { permanent: true, error: errorMessage(error) },
          };
        }
      }
      if (!workerHas(worker.id, capabilityForProfile(profile)))
        return {
          status: 503,
          payload: {
            reason: "no-worker",
            error: noWorkerMessage(capabilityForProfile(profile)),
          },
        };
      return {
        backend: worker.id,
        profile,
        offline:
          available.models.workers?.find((item) => item.id === worker.id)?.available === false,
      };
    } catch (error) {
      return {
        status: 503,
        payload: {
          ...((error as { noWorker?: boolean } | null)?.noWorker ? { reason: "no-worker" } : {}),
          error: errorMessage(error),
        },
      };
    }
  }

  /** Starts a queued job on its worker (domain/generation-adapter.ts); answers `{ status, payload }`. */
  async function submitGeneration(
    job: OwnedJob,
    account: RouteAccount,
    options?: SubmissionOptions,
  ) {
    const input: Input = { ...job.input, clientJobId: job.id };
    const resident = Boolean(options?.residentModel);
    const routed = await routeGeneration(input, account, job.backend, resident);
    if (resident && (routed.backend !== job.backend || routed.profile?.id !== input.profileId))
      return deferResident();
    if (routed.payload) return routed;
    return generateOnBackend(routed.backend, job, input, account, options);
  }

  const deferResident = () => ({
    status: 409,
    payload: {
      deferredBeforeSubmission: true,
      error: "Waiting for the selected model to be resident again.",
    },
  });
  async function residentBaseModel(backend: string, body: Body) {
    const worker = workerById(backend);
    if (!worker || !isRadianceWorker(worker)) return;
    const graph = await customWorkflowGraph(body);
    const values = Object.values(graph).find((node) => isRadianceNode(node?.class_type))?.inputs;
    if (
      typeof values?.model !== "string" ||
      !values.model ||
      /<lora:/i.test(String(values.prompt || ""))
    )
      return;
    const stack = JSON.parse(String(values.loras || "[]"));
    if (!Array.isArray(stack) || stack.length) return;
    // Radiance keeps composed adapter stacks in separate private slots. The base run needs none.
    const models = await new RadianceClient(worker.url).models(AbortSignal.timeout(1500));
    if (models.some(({ id, state }) => id === values.model && state === "resident"))
      return values.model;
  }

  async function prepareGenerationBody(
    backend: string,
    input: Input,
    options?: SubmissionOptions,
  ): Promise<Prepared> {
    let context;
    try {
      context = await loadComfyContext(backend);
    } catch (error) {
      return {
        status: 503,
        payload: { error: comfyDownMessage(backend, errorMessage(error)) },
      };
    }
    try {
      // Read each requested LoRA's family first (a worker's files answer over HTTP), so validation
      // refuses one trained for another model instead of applying it.
      const requested = (Array.isArray(input?.loras) ? input.loras : [])
        .filter((item) => activeLora(item) && typeof item.name === "string" && item.name)
        .map((item) => item.name);
      if (requested.length) await loraInfos(backend, requested.slice(0, 32)).catch(() => null);
      const body = sanitizeGenerateBody(input, context.info, context.stats, prompting);
      // Reuse a running two-card copy, but don't switch placements while its one-card copy
      // or another model is working.
      const twin =
        options?.sameModelOnly &&
        dualGpuImageModel(body, context.stats?.radiance, options.splitBatch);
      if (twin) {
        const worker = workerById(backend)!;
        const sharesUpscale = controller?.workloads.some(
          (workload) => workload.url === worker.url && workload.upscaleEngines?.length,
        );
        const bothCards =
          !sharesUpscale ||
          (await radianceUpscalePlacement(worker).then(
            ({ mode }) => mode === "home",
            () => false,
          ));
        if (bothCards && (await new RadianceClient(worker.url).onlyBusyWith([twin])))
          body.modelName = twin;
      }
      const enabledLoras = (body.loras || []).filter(activeLora);
      if (enabledLoras.length) {
        const issue = optionalLoraIssue(
          enabledLoras,
          await loraInfos(
            backend,
            enabledLoras.map((item) => item.name),
          ),
        );
        if (issue) throw new Error(issue);
      }
      return { body };
    } catch (error) {
      return { status: 400, payload: { error: errorMessage(error) } };
    }
  }

  async function generateOnBackend(
    backend: string,
    job: OwnedJob,
    input: Input,
    account: RouteAccount,
    options?: SubmissionOptions,
  ): Promise<DomainResponse> {
    const id = job.id;
    const existing = jobs.get(id);
    // In account mode a job ID belongs to one owner for good: a reused ID must never touch
    // another account's live job or saved outputs, and the answer must not reveal which.
    if (account) {
      const foreign =
        (existing && (existing.ownerId || "") !== job.ownerId) ||
        galleryItems({ jobId: id }).some(
          (item: { ownerId?: string }) => (item.ownerId || "") !== job.ownerId,
        );
      if (foreign)
        return {
          status: 409,
          payload: { permanent: true, error: "That generation ID is already in use." },
        };
    }
    if (existing)
      return {
        status: 200,
        payload: {
          jobId: id,
          items: existing.items || existing.outputs || [],
          revision: galleryRevisionValue(),
        },
      };
    const prepared = await prepareGenerationBody(backend, input, options);
    if (prepared.payload) return prepared;
    const body = Object.assign(prepared.body, {
      comfyBackend: backend,
      ownerId: job.ownerId,
      // When Studio's queue took the job, so Radiance's Details can say how long it waited there.
      queuedAt: Date.parse(job.createdAt) || undefined,
    });
    // What the prompt assistant did for this run (preset, chosen LoRAs), for Details.
    const assistant = assistantRecord(input.assistant, body.loras);
    if (assistant) body.assistant = assistant;
    else delete body.assistant;
    // What was typed before the prompt assistant rewrote it, for Details; kept only when it differs.
    const originalPrompt = String(input.originalPrompt || "").trim();
    if (originalPrompt && originalPrompt !== body.prompt) body.originalPrompt = originalPrompt;
    else delete body.originalPrompt;
    // The cloud model that refused this run before it moved here (cloud-fallback.ts).
    if (input.fallbackFrom) body.fallbackFrom = input.fallbackFrom;
    // The queue's writing stage wrote the prompt (prompt-stage.ts): its results keep the thinking.
    const writing = storedWritingRecord(input.writing);
    if (writing) body.writing = writing;
    else delete body.writing;
    // The chat conversation that asked for it (Studio MCP), so the gallery can link back to it.
    const chat = storedChatRecord(input.chat);
    if (chat) body.chat = chat;
    else delete body.chat;
    // The MCP result set it belongs to, so the gallery and viewer show the call's results together.
    const resultSet = storedResultSet(input.resultSet);
    if (resultSet) body.resultSet = resultSet;
    else delete body.resultSet;
    // A Dream job's results stay out of the gallery until kept (domain/dream.ts); only its queue record sets this.
    if (job.dream) body.dream = { state: "unseen", ...job.dream };
    else delete body.dream;
    recordGenerationPrompts(body);
    // The one place every path (composer, Compare, Dream, MCP) gets its LoRAs' trigger words,
    // never the prompt field: history and `typedPrompt` keep what was typed, the run and its
    // gallery record the prompt that ran.
    if (body.loras?.length) {
      const typed = body.prompt;
      body.prompt = withLoraTriggers(
        typed,
        body.loras,
        await loraInfos(
          backend,
          body.loras.map((item) => item.name),
        ),
      );
      if (body.prompt !== typed) body.typedPrompt = typed;
    }
    // The people the prompt names as @Name: their images and who each is (cards.ts). Reuse
    // restores what was typed.
    if (body.prompt.includes("@") && !(account && peopleRefusal(account))) {
      const profile = profileOnBackend(
        (await mediaModels().catch(() => null))?.models?.profiles?.find(
          (item) => item.id === body.profileId,
        ),
        body.profileBackend,
      );
      try {
        const run = withPeople({
          prompt: body.prompt,
          references: body.referenceAssets || [],
          characters: listCharacters(body.ownerId || ""),
          profile,
        });
        if (run.prompt !== body.prompt) {
          body.typedPrompt ??= body.prompt;
          body.prompt = run.prompt;
          body.referenceAssets = run.references;
        }
      } catch (error) {
        if (!(error instanceof CardError)) throw error;
        return { status: 400, payload: { error: errorMessage(error) } };
      }
    }
    // Radiance uploads references with its request rather than staging them in ComfyUI.
    if (
      !isRadianceWorker(workerById(backend)) &&
      body.referenceAssets?.length &&
      !body.referenceAssets.every((item) => item.comfyName)
    ) {
      try {
        body.referenceAssets = await stageReferenceAssetsForAccount(
          backend,
          account,
          body.referenceAssets,
          {
            unique: Boolean(body.ownerId),
            generation: body,
          },
        );
      } catch (error) {
        return { status: 400, payload: { error: errorMessage(error) } };
      }
    }
    // A painted mask becomes a crop, its masks and where to stitch them back (inpaint.ts).
    // The mask itself goes no further: it is never stored with the run. Radiance takes the mask
    // itself (radiance-jobs.ts).
    if (body.inpaint && !isRadianceWorker(workerById(backend))) {
      try {
        body.inpaint = await prepareInpaint(account, body);
      } catch (error) {
        return { status: 400, payload: { error: errorMessage(error) } };
      }
    }
    // An empty painted mask falls back to a normal run, so apply normal sizing too.
    if (body.inpaint?.box) {
      const { box, image, work } = body.inpaint;
      logEvent(
        `Inpaint: repainting ${box.width}×${box.height} at ${box.x},${box.y} of ${image?.width}×${image?.height}, sampled at ${work.width}×${work.height}, strength ${body.inpaint.strength}`,
      );
    }
    // A mask was sent but nothing in it was painted, so this runs as a plain edit. Kept with the
    // result, so Details says the mask went unused.
    body.maskSkipped = Boolean(input.inpaint?.mask && !body.inpaint);
    if (
      input.inpaint &&
      !body.inpaint &&
      body.referenceAssets?.length &&
      !isRadianceWorker(workerById(backend))
    ) {
      try {
        const [first, ...others] = body.referenceAssets;
        const [replacement] = await stageReferenceAssetsForAccount(backend, account, [first], {
          unique: Boolean(body.ownerId),
          generation: body,
        });
        body.referenceAssets = [replacement, ...others];
      } catch (error) {
        return { status: 400, payload: { error: errorMessage(error) } };
      }
    }
    // Plain img2img samples at the staged image's size, irrespective of the empty latent controls.
    const startSize = body.referenceAssets?.[0];
    const inputFamily = families[body.family || ""];
    if (!body.inpaint && inputFamily?.img2img && !inputFamily.references && startSize?.width) {
      body.requestedSize = { width: body.width, height: body.height };
      body.width = startSize.width;
      body.height = startSize.height!;
    }
    // A video framed by its first frame draws at the frame's proportions, whatever size the draft had.
    if (body.kind === "video" && body.referenceAssets?.length) {
      const profile = (await mediaModels().catch(() => null))?.models?.profiles?.find(
        (item) => item.id === body.profileId,
      );
      const framed = startFrameSize(profileOnBackend(profile, body.profileBackend), body, {
        preserve: job.dream?.arm === "extend",
      });
      if (framed) {
        body.requestedSize = { width: body.width, height: body.height };
        Object.assign(body, framed);
      }
    }
    const upscale = requestedUpscale(input.autoUpscale, body);
    const upsizesOnGenerator = upscale && canUpscaleInGraph(workerById(backend));
    let standalone = upscale && !upscale.faceDetail && standaloneUpscaleWorker();
    if (standalone && upsizesOnGenerator) {
      const info = await standaloneWorkerInfo(standalone, loadComfyContext, controller).catch(
        () => null,
      );
      if (!info?.upscaleReady && !upscaleStatus(info || {}, upscale.quality).ready) {
        const incumbent = await loadComfyContext(backend).catch(() => null);
        if (incumbent && upscaleStatus(incumbent.info, upscale.quality).ready) standalone = null;
      }
    }
    body.autoUpscale = !standalone && upsizesOnGenerator ? upscale : null;
    // Every image this run handed ComfyUI.
    body.stagedInputNames = [
      ...body.referenceAssets
        .map((item) => item.comfyName)
        .filter((name): name is string => Boolean(name)),
      ...inpaintInputNames(body.inpaint),
    ];
    // A random seed is drawn here rather than inside the graph, so the gallery
    // records the number that actually ran and the image can be made again.
    if (!/^\d+$/.test(String(body.seed ?? "").trim())) {
      body.seed = String(crypto.randomInt(1, 2 ** 31));
      body.seedRandom = true;
    }
    body.clientJobId = id;
    // A retry keeps the gallery place of the run it repeats (domain/queue.ts).
    body.createdAt = new Date().toISOString();
    body.galleryAt = job.galleryAt;
    body.startedAt = Date.now();
    if (options?.residentModel) {
      const resident = await residentBaseModel(backend, body).catch(() => undefined);
      if (
        resident !== options.residentModel ||
        !options.residentPermitted() ||
        store.hasOpenOwnWork(body.kind !== "video")
      )
        return deferResident();
    }
    // Record the separate upscale before the provider can deliver originals. Saving the run
    // can then enqueue it after a restart without depending on the current worker configuration.
    if (standalone || job.smartUpscale) {
      const latest = store.job(job.ownerId, id);
      if (latest) {
        store.save({
          ...latest,
          smartUpscale:
            standalone && upscale
              ? { worker: standalone.id, quality: upscale.quality, target: upscale.target }
              : undefined,
        });
      }
    }
    const items = makePendingItems(id, body);
    markWorkflowUsed(body.profileId || body.model || body.workflow || "");
    putGalleryItems(items);
    jobs.set(id, {
      status: "queued",
      ownerId: body.ownerId || undefined,
      comfyBackend: body.comfyBackend,
      kind: body.kind,
      prompt: body.prompt,
      outputs: [],
      items,
      startedAt: body.startedAt,
    });
    setTimeout(() => {
      const placement = workerById(body.comfyBackend);
      const run =
        placement && isRadianceWorker(placement)
          ? runRadianceJob(id, body, placement, { store })
          : runJob(id, body, {
              prepare: body.autoUpscale ? (graph) => smartUpscalePrepare(graph, body) : null,
            });
      void run.catch(() => null);
    }, 0);
    return { status: 200, payload: { jobId: id, items, revision: galleryRevisionValue() } };
  }

  /**
   * An explicitly requested Smart upscale goes into the run's own graph, so
   * a run and its upscale are one ComfyUI job (upscale/combined-run.ts). When ComfyUI's
   * node list is out of reach the run still goes ahead, without the upscale.
   */
  async function smartUpscalePrepare(graph: Graph, body: Body & { comfyBackend: string }) {
    const { info, stats } = await loadComfyContext(body.comfyBackend).catch(
      (): Partial<ComfyContext> => ({}),
    );
    if (!info)
      return {
        skipped: "Smart upscale couldn't check ComfyUI's nodes",
        quality: body.autoUpscale?.quality,
      };
    const customWorkflow = String(body.model || "").startsWith("custom:")
      ? getCustomWorkflow(body.model, body.profileBackend)
      : null;
    return planRunUpscale(graph, body, info, customWorkflow, stats);
  }
  return {
    submitGeneration,
    async residentProfileModel(
      input: Input,
      backend: string | undefined,
      account: SubmissionAccount,
    ) {
      if (!backend) return;
      if (!input.profileId || !isRadianceWorker(workerById(backend))) return;
      input = { ...input, prompt: input.prompt || "(written by the prompt assistant)" };
      const routed = await routeGeneration(input, account, backend, true);
      if (routed.backend !== backend || routed.profile?.id !== input.profileId) return;
      const { body } = await prepareGenerationBody(backend, input);
      if (!body || body.profileId !== input.profileId) return;
      return residentBaseModel(backend, body);
    },
    async radianceModel(job: OwnedJob, account: SubmissionAccount) {
      const input = { ...job.input, clientJobId: job.id };
      const routed = await routeGeneration(input, account, job.backend);
      if (routed.payload || routed.backend !== job.backend) return undefined;
      const { body } = await prepareGenerationBody(routed.backend, input);
      if (!body) return undefined;
      const graph = await customWorkflowGraph(body);
      const model = Object.values(graph).find((node) => isRadianceNode(node?.class_type))?.inputs
        ?.model;
      return typeof model === "string" ? model : undefined;
    },
    async validateInput(input: Input, account: RouteAccount): Promise<DomainResponse> {
      const routed = await routeGeneration(input, account, undefined, true);
      if (routed.payload) return routed;
      const worker = workerById(routed.backend);
      const radiance = isRadianceWorker(worker);
      const upscale = requestedUpscale(input.autoUpscale, {
        inpaint: input.inpaint,
        kind: routed.profile?.kind || (input.kind === "video" ? "video" : "image"),
        family: routed.profile?.family,
        referenceAssets: input.referenceAssets,
        referenceRole: input.referenceRole,
      });
      if (
        upscale &&
        !canUpscaleInGraph(worker) &&
        (upscale.faceDetail || !standaloneUpscaleWorker())
      )
        return {
          status: 400,
          payload: {
            error: upscale.faceDetail
              ? "Smart Upscale with Face Detail needs a ComfyUI generation worker with Upscale."
              : "Smart Upscale needs a SeedVR2 worker or a ComfyUI generation worker with Upscale.",
          },
        };
      if (routed.offline) {
        const profile = profileOnBackend(routed.profile, input.profileBackend)!;
        if (!String(input?.prompt || "").trim())
          return { status: 400, payload: { error: "Enter a prompt." } };
        if (input.kind && input.kind !== routed.profile.kind)
          return {
            status: 400,
            payload: { error: "The selected model does not support this media kind." },
          };
        for (const [field, ceiling] of Object.entries({
          count: 4096,
          width: 16384,
          height: 16384,
          steps: 10000,
          frames: 16384,
          fps: 120,
          variationCount: 8,
        })) {
          const maximum = Math.min(Number(profile.constraints?.[field]?.max) || ceiling, ceiling);
          const minimum = Math.max(Number(profile.constraints?.[field]?.min) || 1, 1);
          if (
            input[field] !== undefined &&
            (!Number.isFinite(Number(input[field])) ||
              Number(input[field]) < minimum ||
              Number(input[field]) > maximum)
          )
            return {
              status: 400,
              payload: { error: `${field} must be between ${minimum} and ${maximum}.` },
            };
        }
        const references = input.referenceAssets || [];
        if (
          !Array.isArray(references) ||
          references.some(
            (reference) =>
              !reference ||
              !referenceExistsForAccount(
                account,
                reference.assetId,
                slotMedia(profile.mediaInputs?.find((slot) => slot.id === reference.slot)),
              ),
          )
        )
          return {
            status: 400,
            payload: {
              error: "Choose reference images belonging to this account.",
            },
          };
        if (profile.capabilities?.startImageRequired && !references.length)
          return {
            status: 400,
            payload: { error: "A reference image is required for this workflow." },
          };
        try {
          validateReferenceSlots(references, profile);
          const requested = (Array.isArray(input.loras) ? input.loras : []).filter(
            (lora) => lora?.name && activeLora(lora),
          );
          const installed =
            requested.length && getCustomWorkflow(input.workflow, input.profileBackend);
          const workflow = installed && resolveImageMode(installed, input);
          const loraBase = workflow && workflowLoraBase(workflow, input.modelName);
          if (loraBase) {
            const adapterProfile = {
              ...profile,
              loraAdapter: workflow.loraStack?.adapter,
              loraBase,
            };
            const infos = await loraInfos(
              routed.backend,
              requested.map(({ name }) => name),
              {
                remote: false,
              },
            );
            for (const lora of requested) {
              const issue = optionalLoraPolicyIssue(lora, infos[lora.name], adapterProfile);
              if (issue) throw new Error(issue);
            }
          }
        } catch (error) {
          return { status: 400, payload: { error: errorMessage(error) } };
        }
        if (radiance) {
          const mode = resolveImageMode(profile, input);
          for (const key of ["width", "height"]) {
            const value = Number(input[key] ?? mode.defaults?.[key] ?? profile.defaults?.[key]);
            if (Number.isFinite(value) && value > 0)
              input[key] = snapDimension(value, {
                ...profile.constraints?.[key],
                step: profile.constraints?.[key]?.step ?? radianceSizeStep,
              });
          }
        }
        return { status: 200, payload: { ok: true, backend: routed.backend, waiting: true } };
      }
      const prepared = await prepareGenerationBody(routed.backend, input);
      // Dream's inherited sizes and direct requests are stored on the worker's grid.
      if (!prepared.payload && radiance)
        Object.assign(input, { width: prepared.body.width, height: prepared.body.height });
      return prepared.payload
        ? prepared
        : {
            status: 200,
            payload: {
              ok: true,
              backend: routed.backend,
              ...(Array.isArray(input.loras) ? { loras: prepared.body.loras } : {}),
            },
          };
    },
  };
}
