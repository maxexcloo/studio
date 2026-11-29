import { upscaleQualities } from "../../shared/upscale.ts";
import { recordBelongsToAccount } from "../account-ownership.js";
import { isDefaultBackend, workerReachable } from "../comfy/backends.js";
import { getCustomWorkflow } from "../custom-workflows.js";
import { directRoute } from "../domain/direct-route.ts";
import { galleryItems, galleryRevisionValue, updateGalleryJob } from "../gallery/store.js";
import { referenceAssetForAccount, stageReferenceAssetsForAccount } from "../references.js";
import { parkedWorkers } from "../runtime/services.ts";
import {
  isSeedVR2Worker,
  listWorkers,
  noWorkerMessage,
  pickWorker,
  workerById,
} from "../workers.js";
import {
  normalizeQuality,
  uploadUpscaleVideoSource,
  upscaleStatus,
  upscaleTargets,
} from "./graph.js";
import { findUpscaleTarget, prepareUpscale } from "./jobs.js";
import { standaloneInfo, standaloneUpscaleWorker } from "./standalone.js";

/**
 * Smart upscale: its status, queuing an upscale of a gallery item and switching the view between
 * the upscale and the original.
 */
export function registerUpscaleRoutes(app, { loadComfyContext, queue, store, controller }) {
  function upscaleWorker(faceDetail = false) {
    const standalone = !faceDetail && standaloneUpscaleWorker();
    return (
      standalone ||
      pickWorker("upscale", {
        workers: listWorkers().filter((worker) => worker.backend === "comfyui"),
        online: workerReachable,
      })
    );
  }
  /**
   * Upscaling runs on a worker with Upscale (workers.js): the routes below are given
   * its id, so its node list, uploads and the job itself all go there.
   */
  function onUpscaleWorker(handler) {
    return (req, res) => {
      const worker = upscaleWorker();
      if (!worker) {
        const { status, payload } = noUpscaleWorker();
        res.status(status).json(payload);
        return undefined;
      }
      return handler(req, res, worker.id);
    };
  }
  const noUpscaleWorker = () => ({
    status: 503,
    payload: {
      ok: false,
      offline: true,
      noWorker: true,
      error: noWorkerMessage("upscale"),
    },
  });

  /** Worker `worker`'s node list; `force` reads ComfyUI again instead of the 30s cache. */
  async function upscaleInfo(worker, { force = false } = {}) {
    try {
      const target = workerById(worker);
      if (isSeedVR2Worker(target) && (await parkedWorkers(controller, [target])).has(worker))
        return { info: await standaloneInfo(worker, { force, parked: true }) };
      return { info: (await loadComfyContext(worker, { force })).info };
    } catch {
      return {
        failure: {
          status: 503,
          payload: {
            ok: false,
            offline: true,
            error: `${isDefaultBackend(worker) ? "ComfyUI" : workerById(worker)?.name || "The upscale worker"} is offline.`,
          },
        },
      };
    }
  }
  const upscaleUnready = (status) =>
    status.nodesInstalled
      ? "The SeedVR2 models aren't installed yet."
      : `ComfyUI is missing the SeedVR2 nodes: ${status.missingNodes.join(", ")}.`;
  async function upscaleContext(res, worker, options) {
    const { info, failure } = await upscaleInfo(worker, options);
    if (failure) res.status(failure.status).json(failure.payload);
    return info || null;
  }

  app.get(
    "/api/upscale/status",
    onUpscaleWorker(async (req, res, worker) => {
      const info = await upscaleContext(res, worker, { force: req.query.fresh === "1" });
      if (!info) return;
      const status = {
        ...upscaleStatus(info, req.query.quality),
        qualities: upscaleQualities,
        targets: upscaleTargets,
      };
      const detail = isSeedVR2Worker(workerById(worker)) && upscaleWorker(true);
      if (detail) {
        const detailInfo = await loadComfyContext(detail.id).catch(() => null);
        if (detailInfo) status.faceDetail = upscaleStatus(detailInfo.info).faceDetail;
      }
      res.json({ ok: true, ...status });
    }),
  );

  /**
   * Queues a smart upscale of one of the account's gallery items on a worker with Upscale, answering
   * `{ status, payload }` as the route sends it.
   */
  async function queueUpscale(account, request) {
    const target = request.target === undefined ? 0 : Number(request.target);
    if (target !== 0 && !upscaleTargets.includes(target)) {
      return {
        status: 400,
        payload: {
          ok: false,
          error: "Choose an upscale target of 2048 or 4096, or 0 for automatic sizing.",
        },
      };
    }
    const quality = normalizeQuality(request.quality);
    const itemId = String(request.galleryItemId || "");
    const ownedItem = galleryItems({ ids: [itemId] }).find((item) =>
      recordBelongsToAccount(item, account),
    );
    if (account && !ownedItem)
      return {
        status: 404,
        payload: { ok: false, reason: "missing", error: "This image is no longer in the gallery." },
      };
    const item = ownedItem || findUpscaleTarget(itemId);
    const faceDetail = Boolean(request.faceDetail) && item?.type === "image";
    const worker = upscaleWorker(faceDetail)?.id;
    if (!worker) return noUpscaleWorker();
    const standalone = isSeedVR2Worker(workerById(worker));
    const { info, failure } = await upscaleInfo(worker);
    if (failure) return failure;
    const status = upscaleStatus(info, quality);
    if (!status.ready)
      return {
        status: 400,
        payload: { ok: false, error: upscaleUnready(status), status },
      };
    if (faceDetail && !status.faceDetail.nodesInstalled)
      return {
        status: 400,
        payload: {
          ok: false,
          error: `Face detail needs the Impact Pack nodes: ${status.faceDetail.missingNodes.join(", ")}.`,
        },
      };
    // Say exactly why an image cannot be upscaled; the tile shows this in a popover.
    if (!item)
      return {
        status: 404,
        payload: {
          ok: false,
          reason: "missing",
          error:
            "This image is no longer in the gallery. It may have been deleted on another device. Reload the page.",
        },
      };
    if (!["image", "video"].includes(item.type))
      return {
        status: 400,
        payload: {
          ok: false,
          reason: "video",
          error: "Upscale supports gallery images and videos.",
        },
      };
    if (item.status !== "done")
      return {
        status: 409,
        payload: {
          ok: false,
          reason: "unfinished",
          error: "This image is still rendering. Upscale it when it's done.",
        },
      };
    if (["queued", "running"].includes(item.upscale?.status))
      return {
        status: 409,
        payload: { ok: false, error: "This image is already being upscaled." },
      };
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
            !(
              Number.isFinite(staged.width) &&
              staged.width > 0 &&
              Number.isFinite(staged.height) &&
              staged.height > 0
            )
          )
            throw new Error("The source image dimensions could not be read.");
          upscaleItem = { ...item, width: staged.width, height: staged.height };
        }
      }
    } catch (error) {
      return {
        status: 400,
        payload: {
          ok: false,
          reason: "source",
          error: `Couldn't read the original image: ${error.message}`,
        },
      };
    }
    if (!standalone && !imageName)
      return {
        status: 502,
        payload: {
          ok: false,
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
      quality,
      target,
      faceDetail,
      info,
      customWorkflow,
    });
    const ownerId = account?.userId || "";
    const parent = item.jobId && store.job(ownerId, item.jobId);
    const [queued] = store.enqueueAll(
      ownerId,
      () => (parent ? parent.sessionId : store.createSession(ownerId, "Upscale").id),
      [
        {
          input: {
            prompt: item.prompt || "",
            galleryItemId: item.id,
            upscaleBody: body,
            upscalePlan: plan,
          },
          operation: "upscale",
          parentJobId: parent?.id,
          resource: `worker:${worker}`,
        },
      ],
    );
    updateGalleryJob(item.id, {
      upscale: { ...item.upscale, status: "queued", jobId: queued.id, progress: null, error: "" },
    });
    void queue.tick();
    return {
      status: 200,
      payload: { ok: true, jobId: queued.id, plan, revision: galleryRevisionValue() },
    };
  }

  directRoute(app, "POST", "/api/upscale", (account, { body }) =>
    queueUpscale(account, body || {}),
  );

  directRoute(app, "POST", "/api/upscale/toggle", (account, { body }) => {
    const item = findUpscaleTarget(String(body?.galleryItemId || ""));
    if (!item || !recordBelongsToAccount(item, account))
      return {
        status: 404,
        payload: { ok: false, error: "This result is no longer in the gallery." },
      };
    if (!item.upscale?.url)
      return {
        status: 400,
        payload: { ok: false, error: "This result has no upscale to switch to." },
      };
    const upscaleActive = typeof body.active === "boolean" ? body.active : !item.upscaleActive;
    updateGalleryJob(item.id, { upscaleActive });
    return {
      status: 200,
      payload: { ok: true, upscaleActive, revision: galleryRevisionValue() },
    };
  });
}
