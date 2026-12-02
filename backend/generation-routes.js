import crypto from "node:crypto";

import { activeLora, profileOnBackend, slotMedia } from "../shared/profiles.ts";
import { snapDimension } from "../shared/resolution.ts";
import { upscaleQualities, upscaleTargets } from "../shared/upscale.ts";
import { hasFullAccess, mayUseFeature, mayUseGenerationProfile } from "./account-policy.js";
import { startFrameSize } from "./animate-profile.js";
import { assistantRecord } from "./assistant-routes.js";
import { listCards } from "./cards.js";
import { characterPrompt, sheetReferences } from "./character-sheets.js";
import { matchesWorkerBackend, routeProfile } from "./comfy/backends.js";
import { logEvent } from "./crash-log.js";
import { getCustomWorkflow } from "./custom-workflows.js";
import { families } from "./family-catalogue.js";
import {
  makePendingItems,
  storedChatRecord,
  storedResultSet,
  storedWritingRecord,
} from "./gallery/records.js";
import {
  galleryItem,
  galleryItems,
  galleryRevisionValue,
  putGalleryItems,
} from "./gallery/store.js";
import { customWorkflowGraph } from "./graphs.js";
import { inpaintInputNames, prepareInpaint } from "./inpaint.js";
import { jobs, runJob } from "./jobs.js";
import { optionalLoraIssue, optionalLoraPolicyIssue } from "./lora/catalogue.js";
import { loraInfos } from "./lora/info.js";
import { withLoraTriggers } from "./lora/prompts.js";
import { workflowLoraBase } from "./lora/radiance.js";
import { loraAllowed } from "./model/catalogue.js";
import { recordGenerationPrompts } from "./prompt-history.js";
import { RadianceClient, isRadianceNode, radianceSizeStep } from "./providers/radiance.ts";
import {
  audioGuideSourceForAccount,
  referenceExistsForAccount,
  stageReferenceAssetsForAccount,
} from "./references.js";
import { dropsAutoUpscale, planRunUpscale } from "./upscale/combined-run.js";
import { upscaleStatus } from "./upscale/graph.js";
import { standaloneUpscaleWorker, standaloneWorkerInfo } from "./upscale/standalone.js";
import { fastTwin, sanitizeGenerateBody, validateReferenceSlots } from "./validation.js";
import {
  capabilityForProfile,
  isRadianceWorker,
  listWorkers,
  noWorkerMessage,
  workerById,
  workerHas,
} from "./workers.js";
import { markWorkflowUsed } from "./workflow-catalogue.js";
import { resolveImageMode } from "./workflow-modes.js";

export function createGenerationSubmission({
  controller,
  loadComfyContext,
  mediaModels,
  comfyDownMessage,
  prompting,
  store,
}) {
  /**
   * Which worker runs this generation (workers.js): one that has the
   * capability its profile needs, preferring an online one with the model, and
   * one with Upscale when Smart upscale is asked for. Nothing runs on a worker
   * without the capability, and nothing falls back to the cloud.
   */
  async function routeGeneration(input, account, pinnedBackend, admission = false) {
    // An account that may not use every profile has its pick checked; single-user mode has none.
    const checked = Boolean(account) && !hasFullAccess(account);
    const workers = listWorkers();
    const kindCapability = input?.kind === "video" ? "video" : "image";
    if (!workers.length)
      return {
        status: 503,
        payload: { ok: false, reason: "no-worker", error: noWorkerMessage(kindCapability) },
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
      const matching = ({ models }) =>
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
            payload: { ok: false, reason: "no-worker", error: noWorkerMessage("video") },
          };
        return {
          status: 400,
          payload: {
            ok: false,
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
            ok: false,
            permanent: true,
            error: "The requested checkpoint does not match the selected model.",
          },
        };
      // An ordinary account runs the profile's own checkpoint (graphs.js falls back to the selected
      // mode's), never a file named in the request; a reused result carries the one it ran.
      if (account?.role === "user") delete input.modelName;
      if (checked) {
        if (!mayUseGenerationProfile(account, profile))
          return {
            status: 403,
            payload: {
              ok: false,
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
            payload: { ok: false, permanent: true, error: "LoRAs are off for this account." },
          };
        const allowed = loraAllowed(account);
        const refused = (Array.isArray(input?.loras) ? input.loras : []).find(
          (item) => activeLora(item) && !allowed(String(item.name || "")),
        );
        if (refused)
          return {
            status: 403,
            payload: {
              ok: false,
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
            ok: false,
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
          payload: { ok: false, error: "The selected worker is no longer configured." },
        };
      // Video and audio slots take the account's own finished videos, which only Radiance reads.
      const slots = profileOnBackend(profile, input.profileBackend)?.mediaInputs || [];
      const kindOf = (reference) => slotMedia(slots.find((slot) => slot.id === reference?.slot));
      const placed = Array.isArray(input.referenceAssets) ? input.referenceAssets : [];
      const clips = placed.filter((reference) => kindOf(reference) !== "image");
      // H3 pins keyframes or reads references, never both (providers/radiance.ts videoRequest).
      const keyframe = (reference) =>
        ["start", "end"].includes(slots.find((slot) => slot.id === reference?.slot)?.role);
      if (
        isRadianceWorker(worker) &&
        profile.kind === "video" &&
        placed.some(keyframe) &&
        placed.some((reference) => !keyframe(reference))
      )
        return {
          status: 400,
          payload: {
            ok: false,
            permanent: true,
            error: "Use start and end frames or references, not both.",
          },
        };
      if (clips.length && (!isRadianceWorker(worker) || profile.kind !== "video"))
        return {
          status: 400,
          payload: {
            ok: false,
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
            ok: false,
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
              ok: false,
              permanent: true,
              error: "This model does not support a song guide.",
            },
          };
        try {
          audioGuideSourceForAccount(account, input.audioGuide.assetId);
        } catch (error) {
          return {
            status: 400,
            payload: { ok: false, permanent: true, error: error.message },
          };
        }
      }
      if (!workerHas(worker.id, capabilityForProfile(profile)))
        return {
          status: 503,
          payload: {
            ok: false,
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
          ok: false,
          ...(error?.noWorker ? { reason: "no-worker" } : {}),
          error: error.message,
        },
      };
    }
  }

  /** Starts a queued job on its worker (domain/generation-adapter.ts); answers `{ status, payload }`. */
  async function submitGeneration(job, account, options) {
    const input = { ...job.input, clientJobId: job.id };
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
  async function residentBaseModel(backend, body) {
    const worker = workerById(backend);
    if (!isRadianceWorker(worker)) return;
    const graph = await customWorkflowGraph(body);
    const values = Object.values(graph).find((node) => isRadianceNode(node?.class_type))?.inputs;
    if (!values?.model || /<lora:/i.test(String(values.prompt || ""))) return;
    const stack = JSON.parse(String(values.loras || "[]"));
    if (!Array.isArray(stack) || stack.length) return;
    // Radiance keeps composed adapter stacks in separate private slots. The base run needs none.
    const models = await new RadianceClient(worker.url).models(AbortSignal.timeout(1500));
    if (models.some(({ id, state }) => id === values.model && state === "resident"))
      return values.model;
  }

  async function prepareGenerationBody(backend, input, options) {
    let context;
    try {
      context = await loadComfyContext(backend);
    } catch (error) {
      return {
        status: 503,
        payload: { ok: false, error: comfyDownMessage(backend, error?.message) },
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
      // A run takes the two-card copy only while Studio's other jobs and Radiance's own work there
      // are this model, so other work gets a card back as soon as it arrives.
      const twin = options?.sameModelOnly && fastTwin(body, context.info);
      if (
        twin &&
        (await new RadianceClient(workerById(backend).url).onlyBusyWith([body.modelName, twin]))
      )
        body.modelName = twin;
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
      return { status: 400, payload: { ok: false, error: error.message } };
    }
  }

  async function generateOnBackend(backend, job, input, account, options) {
    const id = job.id;
    const existing = jobs.get(id);
    // In account mode a job ID belongs to one owner for good: a reused ID must never touch
    // another account's live job or saved outputs, and the answer must not reveal which.
    if (account) {
      const foreign =
        (existing && (existing.ownerId || "") !== job.ownerId) ||
        galleryItems({ jobId: id }).some((item) => (item.ownerId || "") !== job.ownerId);
      if (foreign)
        return {
          status: 409,
          payload: { ok: false, permanent: true, error: "That generation ID is already in use." },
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
    const { body } = prepared;
    body.comfyBackend = backend;
    body.ownerId = job.ownerId;
    // When Studio's queue took the job, so Radiance's Details can say how long it waited there.
    body.queuedAt = Date.parse(job.createdAt) || undefined;
    // What the prompt assistant did for this run (preset, chosen LoRAs), for Details.
    const assistant = assistantRecord(input.assistant, body.loras);
    if (assistant) body.assistant = assistant;
    else delete body.assistant;
    // What was typed before the prompt assistant rewrote it, for Details; kept only when it differs.
    const originalPrompt = String(input.originalPrompt || "").trim();
    if (originalPrompt && originalPrompt !== body.prompt) body.originalPrompt = originalPrompt;
    else delete body.originalPrompt;
    // The queue's writing stage wrote the prompt (prompt-stage.js): its results keep the thinking.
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
    // A character's view closest to the shot and the card's other images, or the whole
    // sheet for a video model that animates subjects (character-sheets.js); never in the run that
    // makes the sheet.
    if (body.referenceAssets?.length && !job.exactReferences && input.writing?.kind !== "sheet") {
      const ownerId = body.ownerId || "";
      const cards = listCards("characters", ownerId);
      const profile = profileOnBackend(
        (await mediaModels().catch(() => null))?.models?.profiles?.find(
          (item) => item.id === body.profileId,
        ),
        body.profileBackend,
      );
      body.referenceAssets = sheetReferences({
        references: body.referenceAssets,
        prompt: body.prompt,
        cards,
        profile,
        madeWith: (id) =>
          galleryItem(id, ownerId)?.settings?.referenceAssets?.map((asset) => asset.assetId) || [],
      });
      // Reuse restores what was typed; the run names which reference images show each character.
      const prompt = characterPrompt({
        prompt: body.prompt,
        references: body.referenceAssets,
        cards,
        profile,
      });
      if (prompt !== body.prompt) {
        body.typedPrompt ??= body.prompt;
        body.prompt = prompt;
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
        return { status: 400, payload: { ok: false, error: error.message } };
      }
    }
    // A painted mask becomes a crop, its masks and where to stitch them back (inpaint.js).
    // The mask itself goes no further: it is never stored with the run. Radiance takes the mask
    // itself (radiance-jobs.js).
    if (body.inpaint && !isRadianceWorker(workerById(backend))) {
      try {
        body.inpaint = await prepareInpaint(account, body);
      } catch (error) {
        return { status: 400, payload: { ok: false, error: error.message } };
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
        return { status: 400, payload: { ok: false, error: error.message } };
      }
    }
    // Plain img2img samples at the staged image's size, irrespective of the empty latent controls.
    const startSize = body.referenceAssets?.[0];
    const inputFamily = families[body.family];
    if (!body.inpaint && inputFamily?.img2img && !inputFamily.references && startSize?.width) {
      body.requestedSize = { width: body.width, height: body.height };
      body.width = startSize.width;
      body.height = startSize.height;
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
    const autoUpscale = input.autoUpscale;
    const upscale =
      body.kind === "image" &&
      upscaleQualities.includes(autoUpscale?.quality) &&
      !dropsAutoUpscale({
        inpaint: body.inpaint,
        referencesFamily: inputFamily?.references,
        hasReference: Boolean(startSize),
        referenceRole: body.referenceRole,
      })
        ? {
            quality: autoUpscale.quality,
            faceDetail: Boolean(autoUpscale.faceDetail),
            ...(upscaleTargets.includes(Number(autoUpscale.target))
              ? { target: Number(autoUpscale.target) }
              : {}),
          }
        : null;
    const upsizesOnGenerator = upscale && workerHas(backend, "upscale");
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
    const staged = (body.referenceAssets || []).filter((item) => item.comfyName);
    body.stagedInputNames = [
      ...staged.map((item) => item.comfyName),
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
          smartUpscale: standalone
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
    setTimeout(
      () =>
        runJob(id, body, {
          store,
          prepare: body.autoUpscale ? (graph) => smartUpscalePrepare(graph, body) : null,
        }).catch(() => null),
      0,
    );
    return { status: 200, payload: { jobId: id, items, revision: galleryRevisionValue() } };
  }

  /**
   * An explicitly requested Smart upscale goes into the run's own graph, so
   * a run and its upscale are one ComfyUI job (upscale/combined-run.js). When ComfyUI's
   * node list is out of reach the run still goes ahead, without the upscale.
   */
  async function smartUpscalePrepare(graph, body) {
    const { info, stats } = await loadComfyContext(body.comfyBackend).catch(() => ({}));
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
    async residentProfileModel(input, backend, account) {
      if (!input.profileId || !isRadianceWorker(workerById(backend))) return;
      input = { ...input, prompt: input.prompt || "(written by the prompt assistant)" };
      const routed = await routeGeneration(input, account, backend, true);
      if (routed.backend !== backend || routed.profile?.id !== input.profileId) return;
      const { body } = await prepareGenerationBody(backend, input);
      if (!body || body.profileId !== input.profileId) return;
      return residentBaseModel(backend, body);
    },
    async radianceModel(job, account) {
      const input = { ...job.input, clientJobId: job.id };
      const routed = await routeGeneration(input, account, job.backend);
      if (routed.payload || routed.backend !== job.backend) return undefined;
      const { body } = await prepareGenerationBody(routed.backend, input);
      if (!body) return undefined;
      const graph = await customWorkflowGraph(body);
      return Object.values(graph).find((node) => isRadianceNode(node?.class_type))?.inputs?.model;
    },
    async validateInput(input, account) {
      const routed = await routeGeneration(input, account, undefined, true);
      if (routed.payload) return routed;
      const radiance = isRadianceWorker(workerById(routed.backend));
      if (routed.offline) {
        const profile = profileOnBackend(routed.profile, input.profileBackend);
        if (!String(input?.prompt || "").trim())
          return { status: 400, payload: { ok: false, error: "Enter a prompt." } };
        if (input.kind && input.kind !== routed.profile.kind)
          return {
            status: 400,
            payload: { ok: false, error: "The selected model does not support this media kind." },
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
              payload: { ok: false, error: `${field} must be between ${minimum} and ${maximum}.` },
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
              ok: false,
              error: "Choose reference images belonging to this account.",
            },
          };
        if (profile.capabilities?.startImageRequired && !references.length)
          return {
            status: 400,
            payload: { ok: false, error: "A reference image is required for this workflow." },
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
          return { status: 400, payload: { ok: false, error: error.message } };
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
