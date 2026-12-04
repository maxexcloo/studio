import type { Application } from "express";

import {
  type UpscaleEngine,
  type UpscaleKind,
  isUpscaleEngine,
  supportsUpscale,
  upscaleEngines,
  upscaleQualities,
  upscaleTargets,
} from "../../shared/upscale.ts";
import { recordBelongsToAccount } from "../account/account-ownership.ts";
import { isDefaultBackend, workerReachable } from "../comfy/backends.ts";
import type { DomainResponse } from "../domain/admission.ts";
import { type RouteAccount, directRoute } from "../domain/direct-route.ts";
import type { GenerationQueue } from "../domain/queue.ts";
import { type Store, queuePriority } from "../domain/store.ts";
import { galleryItems, galleryRevisionValue, updateGalleryJob } from "../gallery/store.ts";
import { getCustomWorkflow } from "../generation/custom-workflows.ts";
import {
  referenceAssetForAccount,
  stageReferenceAssetsForAccount,
} from "../reference/references.ts";
import type { RuntimeController } from "../runtime/controller.ts";
import {
  isStandaloneUpscaleWorker,
  listWorkers,
  noWorkerMessage,
  pickWorker,
  workerById,
} from "../runtime/workers.ts";
import { normalizeQuality, uploadUpscaleVideoSource, upscaleStatus } from "./graph.ts";
import { findUpscaleTarget, prepareUpscale } from "./jobs.ts";
import { standaloneUpscaleWorker, standaloneWorkerInfo } from "./standalone.ts";

type WorkerInfo = Record<string, unknown> & { upscaleReady?: boolean };
type WorkerProbe =
  | { info?: WorkerInfo; failure?: never }
  | { info?: never; failure: DomainResponse };
type WorkerSelection =
  | ({ worker: string } & WorkerProbe)
  | { worker?: never; failure: DomainResponse; info?: never };
type UpscaleSource = {
  id: string;
  url?: string;
  ownerId?: string;
  jobId?: string;
  type?: string;
  status?: string;
  prompt?: string;
  model?: string;
  width?: number;
  height?: number;
  settings?: { profileBackend?: string };
  upscale?: { status?: string; url?: string };
  upscaleActive?: boolean;
};
type UpscaleInput = {
  target?: unknown;
  quality?: unknown;
  engine?: unknown;
  galleryItemId?: unknown;
  faceDetail?: unknown;
};

/**
 * Smart upscale: its status, queuing an upscale of a gallery item and switching the view between
 * the upscale and the original.
 */
export function registerUpscaleRoutes(
  app: Pick<Application, "get">,
  {
    loadComfyContext,
    queue,
    store,
    controller,
  }: {
    loadComfyContext(worker: string, options?: { force?: boolean }): Promise<{ info?: WorkerInfo }>;
    queue: Pick<GenerationQueue, "tick">;
    store: Pick<Store, "createSession" | "enqueueAll" | "job">;
    controller?: RuntimeController;
  },
) {
  function comfyUpscaleWorker() {
    return pickWorker("upscale", {
      workers: listWorkers().filter((worker) => worker.backend === "comfyui"),
      online: workerReachable,
    });
  }

  function upscaleWorker(kind: UpscaleKind, engine: UpscaleEngine, faceDetail = false) {
    // Standalone SeedVR2 has only passed live image verification.
    const standalone =
      !faceDetail && (kind === "image" || engine !== "seedvr2") && standaloneUpscaleWorker(engine);
    return standalone || (engine === "seedvr2" ? comfyUpscaleWorker() : undefined);
  }

  function offeredEngines(kind: UpscaleKind) {
    return (Object.keys(upscaleEngines) as UpscaleEngine[])
      .filter((engine) => supportsUpscale(kind, engine) && upscaleWorker(kind, engine))
      .sort((a, b) => upscaleEngines[a].label.localeCompare(upscaleEngines[b].label));
  }
  const alreadyUpscaling = {
    status: 409,
    payload: { error: "This result is already being upscaled." },
  };
  const noUpscaleWorker = () => ({
    status: 503,
    payload: {
      offline: true,
      noWorker: true,
      error: noWorkerMessage("upscale"),
    },
  });

  /** Worker `worker`'s node list; `force` reads ComfyUI again instead of the 30s cache. */
  async function upscaleInfo(worker: string, { force = false } = {}): Promise<WorkerProbe> {
    try {
      const target = workerById(worker);
      const options = { force };
      const info =
        target && isStandaloneUpscaleWorker(target)
          ? await standaloneWorkerInfo(target, loadComfyContext, controller, options)
          : (await loadComfyContext(worker, options)).info;
      return { info };
    } catch {
      return {
        failure: {
          status: 503,
          payload: {
            offline: true,
            error: `${isDefaultBackend(worker) ? "ComfyUI" : workerById(worker)?.name || "The upscale worker"} is offline.`,
          },
        },
      };
    }
  }
  const upscaleUnready = (status: ReturnType<typeof upscaleStatus>) =>
    status.nodesInstalled
      ? "The SeedVR2 models aren't installed yet."
      : `ComfyUI is missing the SeedVR2 nodes: ${status.missingNodes.join(", ")}.`;
  function engineStatus(engine: UpscaleEngine, info: WorkerInfo | undefined, quality: unknown) {
    if (engine === "seedvr2") {
      const status = upscaleStatus(info, String(quality || ""));
      return info?.upscaleReady ? { ...status, ready: true } : status;
    }
    return {
      ...upscaleStatus({}, "balanced"),
      ready: info?.upscaleReady === true,
      nodesInstalled: true,
      missingNodes: [],
      missingModels: [],
    };
  }

  async function selectedWorker(
    kind: UpscaleKind,
    engine: UpscaleEngine,
    quality: unknown,
    { faceDetail = false, force = false } = {},
  ): Promise<WorkerSelection> {
    const worker = upscaleWorker(kind, engine, faceDetail)?.id;
    if (!worker) return { failure: noUpscaleWorker() };
    const primary = await upscaleInfo(worker, { force });
    if (
      engine === "seedvr2" &&
      isStandaloneUpscaleWorker(workerById(worker)) &&
      !engineStatus(engine, primary.info, quality).ready
    ) {
      const incumbent = comfyUpscaleWorker()?.id;
      if (incumbent) {
        const fallback = await upscaleInfo(incumbent, { force });
        if (engineStatus(engine, fallback.info, quality).ready)
          return { worker: incumbent, ...fallback };
      }
    }
    return { worker, ...primary };
  }

  app.get("/api/upscale/status", async (req, res) => {
    const kind = req.query.kind === "video" ? "video" : "image";
    const force = req.query.fresh === "1";
    const candidates = offeredEngines(kind);
    const probes = await Promise.all(
      candidates.map(async (engine) => {
        if (engine === "seedvr2") return;
        const worker = standaloneUpscaleWorker(engine);
        if (!worker) return;
        return { worker: worker.id, ...(await upscaleInfo(worker.id, { force })) };
      }),
    );
    const engines = candidates.filter(
      (engine, index) => engine === "seedvr2" || probes[index]?.info?.upscaleReady === true,
    );
    const requested = req.query.engine;
    const engine =
      isUpscaleEngine(requested) && engines.includes(requested)
        ? requested
        : engines.includes("seedvr2")
          ? "seedvr2"
          : engines[0];
    if (!engine) {
      const { status, payload } = noUpscaleWorker();
      return res.status(status).json(payload);
    }
    const { worker, info, failure } =
      probes[candidates.indexOf(engine)] ??
      (await selectedWorker(kind, engine, req.query.quality, { force }));
    if (failure && engines.length === 1) return res.status(failure.status).json(failure.payload);
    const status = {
      ...engineStatus(engine, info || {}, req.query.quality),
      ok: true,
      engine,
      engines,
      qualities: engine === "seedvr2" ? upscaleQualities : [],
      targets: upscaleTargets,
    };
    if (engine === "seedvr2" && isStandaloneUpscaleWorker(workerById(worker))) {
      const detail = comfyUpscaleWorker();
      if (detail) {
        const detailInfo = await loadComfyContext(detail.id).catch(() => null);
        if (detailInfo) status.faceDetail = upscaleStatus(detailInfo.info).faceDetail;
      }
    }
    res.json(status);
  });

  /**
   * Queues a smart upscale of one of the account's gallery items on a worker with Upscale, answering
   * `{ status, payload }` as the route sends it.
   */
  async function queueUpscale(account: RouteAccount, request: UpscaleInput, fromMcp: boolean) {
    const target = request.target === undefined ? 0 : Number(request.target);
    if (target !== 0 && !upscaleTargets.some((size) => size === target)) {
      return {
        status: 400,
        payload: {
          error: `Choose an upscale target of ${upscaleTargets.join(" or ")}, or 0 for automatic sizing.`,
        },
      };
    }
    const quality = normalizeQuality(String(request.quality || ""));
    const itemId = String(request.galleryItemId || "");
    const matches = galleryItems({ ids: [itemId] }) as UpscaleSource[];
    const ownedItem = matches.find((item) => recordBelongsToAccount(item, account));
    if (account && !ownedItem)
      return {
        status: 404,
        payload: { reason: "missing", error: "This image is no longer in the gallery." },
      };
    const item = (ownedItem || findUpscaleTarget(itemId)) as UpscaleSource | null;
    const kind = item?.type === "video" ? "video" : "image";
    const defaultEngine = offeredEngines(kind);
    const engine =
      request.engine ??
      (defaultEngine.includes("seedvr2") ? "seedvr2" : defaultEngine[0] || "seedvr2");
    if (!isUpscaleEngine(engine) || !supportsUpscale(kind, engine))
      return {
        status: 400,
        payload: { error: "Choose an upscaler for this media type." },
      };
    const faceDetail = Boolean(request.faceDetail) && item?.type === "image";
    if (faceDetail && engine !== "seedvr2")
      return { status: 400, payload: { error: "Face Detail requires SeedVR2." } };
    const { worker, info, failure } = await selectedWorker(kind, engine, quality, { faceDetail });
    if (failure) return failure;
    const standalone = isStandaloneUpscaleWorker(workerById(worker));
    const status = engineStatus(engine, info, quality);
    if (!status.ready)
      return {
        status: 400,
        payload: {
          error:
            engine === "seedvr2"
              ? upscaleUnready(status)
              : `${upscaleEngines[engine].label} is not ready.`,
          status,
        },
      };
    if (faceDetail && !status.faceDetail.nodesInstalled)
      return {
        status: 400,
        payload: {
          error: `Face detail needs the Impact Pack nodes: ${status.faceDetail.missingNodes.join(", ")}.`,
        },
      };
    // Say exactly why an image cannot be upscaled; the tile shows this in a popover.
    if (!item)
      return {
        status: 404,
        payload: {
          reason: "missing",
          error:
            "This image is no longer in the gallery. It may have been deleted on another device. Reload the page.",
        },
      };
    if (item.type !== "image" && item.type !== "video")
      return {
        status: 400,
        payload: {
          reason: "video",
          error: "Upscale supports gallery images and videos.",
        },
      };
    if (item.status !== "done")
      return {
        status: 409,
        payload: {
          reason: "unfinished",
          error: "This image is still rendering. Upscale it when it's done.",
        },
      };
    if (["queued", "running"].includes(item.upscale?.status ?? "")) return alreadyUpscaling;
    let imageName = "";
    let upscaleItem = item;
    try {
      if (!standalone && item.type === "video") {
        imageName = await uploadUpscaleVideoSource(worker, item);
      } else if (!standalone) {
        const asset = referenceAssetForAccount(account, item.id);
        const [staged] = await stageReferenceAssetsForAccount(worker, account, [
          { assetId: asset.id, slot: "upscale", source: asset.source },
        ]);
        imageName = staged?.comfyName || "";
        if (staged) {
          if (
            typeof staged.width !== "number" ||
            !Number.isFinite(staged.width) ||
            staged.width <= 0 ||
            typeof staged.height !== "number" ||
            !Number.isFinite(staged.height) ||
            staged.height <= 0
          )
            throw new Error("The source image dimensions could not be read.");
          upscaleItem = { ...item, width: staged.width, height: staged.height };
        }
      }
    } catch (error) {
      return {
        status: 400,
        payload: {
          reason: "source",
          error: `Couldn't read the original image: ${error instanceof Error ? error.message : String(error)}`,
        },
      };
    }
    if (!standalone && !imageName)
      return {
        status: 502,
        payload: {
          reason: "source",
          error:
            "ComfyUI didn't accept the original image. Make sure ComfyUI is running and can write to its input folder.",
        },
      };
    const customWorkflow = String(item.model || "").startsWith("custom:")
      ? getCustomWorkflow(item.model, item.settings?.profileBackend)
      : null;
    const { body, plan } = prepareUpscale({
      item: upscaleItem,
      imageName,
      quality: status.quality,
      target,
      faceDetail,
      customWorkflow,
    });
    const latest = findUpscaleTarget(item.id) as UpscaleSource | null;
    if (!latest || !recordBelongsToAccount(latest, account))
      return {
        status: 404,
        payload: {
          reason: "missing",
          error: "This result is no longer in the gallery.",
        },
      };
    if (["queued", "running"].includes(latest.upscale?.status ?? "")) return alreadyUpscaling;
    const ownerId = account?.userId || "";
    const parent = latest.jobId ? store.job(ownerId, latest.jobId) : undefined;
    const [queued] = store.enqueueAll(
      ownerId,
      () => (parent ? parent.sessionId : store.createSession(ownerId, "Upscale").id),
      [
        {
          input: {
            kind,
            prompt: item.prompt || "",
            galleryItemId: item.id,
            upscaleBody: { ...body, engine },
            upscalePlan: plan,
          },
          operation: "upscale",
          origin: fromMcp ? { priority: queuePriority.mcp } : undefined,
          parentJobId: parent?.id,
          resource: `worker:${worker}`,
        },
      ],
    );
    updateGalleryJob(item.id, {
      upscale: { ...latest.upscale, status: "queued", jobId: queued.id, progress: null, error: "" },
    });
    void queue.tick();
    return {
      status: 200,
      payload: { ok: true, jobId: queued.id, plan, revision: galleryRevisionValue() },
    };
  }

  directRoute(app, "POST", "/api/upscale", (account, { body, fromMcp }) =>
    queueUpscale(account, body || {}, fromMcp || account?.credential === "mcp-token"),
  );

  directRoute(app, "POST", "/api/upscale/toggle", (account, { body }) => {
    const item = findUpscaleTarget(String(body?.galleryItemId || ""));
    if (!item || !recordBelongsToAccount(item, account))
      return {
        status: 404,
        payload: { error: "This result is no longer in the gallery." },
      };
    if (!item.upscale?.url)
      return {
        status: 400,
        payload: { error: "This result has no upscale to switch to." },
      };
    const upscaleActive = typeof body.active === "boolean" ? body.active : !item.upscaleActive;
    updateGalleryJob(item.id, { upscaleActive });
    return {
      status: 200,
      payload: { ok: true, upscaleActive, revision: galleryRevisionValue() },
    };
  });
}
