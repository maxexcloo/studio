import fs from "node:fs";
import path from "node:path";

import type { Application, Request } from "express";

import { upscaleQualities } from "../shared/upscale.ts";
import { ownedQuery, ownerIdForRequest } from "./account-ownership.ts";
import { readyWorkers } from "./comfy/backends.ts";
import { isComfyTimeout } from "./comfy/comfy.ts";
import { type RouteAccount, directRoute } from "./domain/direct-route.ts";
import { earliest } from "./domain/eta.ts";
import { queueSchedule, runEstimate, workerLoads } from "./domain/queue-eta.ts";
import { type GenerationQueue, mediaRank } from "./domain/queue.ts";
import { countGalleryItems } from "./gallery/store.ts";
import { canAdmin } from "./http/access.ts";
import { requireAdmin } from "./http/route-access.ts";
import { appVersion, dataDir, releaseVersion } from "./persistence/data-dir.ts";
import { cloudHeld, type configuredCloudUsage } from "./providers/cloud-usage.ts";
import { configuredCloudDashboards, configuredTextCredits } from "./providers/text-credits.ts";
import type { RuntimeController } from "./runtime/controller.ts";
import { diagnostics, diagnosticsText } from "./runtime/diagnostics.ts";
import { type createServicesObserver, parkedWorkers } from "./runtime/services.ts";
import { profileStats } from "./runtime/stats.ts";
import { capabilityForProfile, defaultWorker, isRadianceWorker, listWorkers } from "./workers.ts";

// Whether the default worker's ComfyUI runs on this machine, for the bug report.
const comfyIsLocal = (comfyUrl: string) => {
  try {
    return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(new URL(comfyUrl).hostname);
  } catch {
    return false;
  }
};

type AccountRequest = Request & { studioAccount?: RouteAccount };

/**
 * Health, service status, estimates, stats and diagnostics. `observeServices` is
 * runtime/services.ts's observer; `cloudUsage` reads cloud accounts' usage when a cloud provider is
 * configured; `queue` the generation queue, for the workers its jobs wait on and how long its
 * waiting work takes.
 */
export function registerStatusRoutes(
  app: Pick<Application, "get">,
  {
    cloudUsage,
    controller,
    observeServices,
    queue,
  }: {
    cloudUsage?: ReturnType<typeof configuredCloudUsage>;
    controller?: RuntimeController;
    observeServices: ReturnType<typeof createServicesObserver>;
    queue: GenerationQueue;
  },
) {
  app.get("/api/services/status", async (req: AccountRequest, res) => {
    res.setHeader("Cache-Control", "no-store");
    const waitingWorkers = queue.store
      .openJobs(ownerIdForRequest(req))
      .filter((job) => ["waiting", "starting"].includes(job.status))
      .map((job) => job.backend)
      .filter((backend): backend is string => !!backend);
    const administrator = !req.studioAccount || canAdmin(req);
    // Whether each worker runs a job and how many wait for it, which everyone's status summary
    // reads as Settings › Workers does.
    const work = new Map(
      [...queue.loads()].flatMap(([resource, load]) =>
        resource.startsWith("worker:")
          ? [
              [
                resource.slice("worker:".length),
                { running: Boolean(load.current), queued: load.queued },
              ] as const,
            ]
          : [],
      ),
    );
    const [status, cloud] = await Promise.all([
      observeServices({
        allowed: ["image", "video", "text"],
        administrator,
        waitingWorkers,
        work,
        // Each worker's jobs, loaded model and free memory are for administrators only.
        ...(administrator ? { loads: workerLoads(queue) } : {}),
      }),
      cloudUsage?.(),
    ]);
    res.json({
      ...status,
      ...(cloud?.length ? { cloud } : {}),
      ...(cloudHeld(cloud) ? { cloudHeld: true } : {}),
    });
  });

  const textCredits = configuredTextCredits();
  const dashboards = configuredCloudDashboards();
  app.get("/api/providers/text-credits", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ providers: await textCredits(), ...(dashboards.length ? { dashboards } : {}) });
  });

  // Liveness, for the container health check and the test servers.
  app.get("/api/ping", (_req, res) => res.json({ ok: true, app: "studio", version: appVersion }));

  // Readiness: the studio can serve once its data folder is writable. ComfyUI workers may come and go
  // without taking the studio out of service, so they do not decide this.
  app.get("/api/ready", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const probe = path.join(dataDir, `.ready-${process.pid}`);
      fs.writeFileSync(probe, "");
      fs.rmSync(probe, { force: true });
      res.json({ ok: true, ready: true });
    } catch {
      res.status(503).json({ ready: false, error: "The data folder is not writable." });
    }
  });

  /**
   * What a generation with these settings should take here: `ms` once this model's estimates are
   * trusted, and `queueMs` when work in Studio's queue that would go before it has to finish first,
   * on whichever worker that could run it frees first. Empty when there is nothing honest to say.
   */
  directRoute(app, "GET", "/api/estimate", (_account, { query }) => {
    const upscale = upscaleQualities.find((quality) => quality === query.upscale);
    const input = {
      kind: query.kind === "video" ? "video" : "image",
      model: String(query.model || ""),
      profileId: String(query.profileId || ""),
      ...(query.profileBackend ? { profileBackend: String(query.profileBackend) } : {}),
      family: String(query.family || ""),
      width: Number(query.width) || 0,
      height: Number(query.height) || 0,
      count: Number(query.count) || 1,
      steps: Number(query.steps) || 0,
      frames: Number(query.frames) || 0,
      // What else changes the time: images it reads, and a native size's tiled decode.
      refs: Number(query.refs) || 0,
      tiledDecode: query.tiled === "1",
      ...(upscale
        ? {
            autoUpscale: {
              quality: upscale,
              faceDetail: query.faceDetail === "1",
              target: Number(query.upscaleTarget) || 0,
            },
          }
        : {}),
    } as const;
    const now = Date.now();
    // Variations run one after another as separate runs: the first as things stand, the rest with the model loaded.
    const runs = Math.max(1, Math.min(8, Number(query.runs) || 1));
    const first = runEstimate(input, { now });
    const rest = runs > 1 ? runEstimate(input, { now, warm: true }) : 0;
    const rank = mediaRank({ input });
    const { freeAt } = queueSchedule(queue, {
      now,
      ahead: (job) => job.status === "starting" || mediaRank(job) <= rank,
    });
    const free = earliest(
      freeAt,
      readyWorkers(capabilityForProfile(input), input.profileId, input.profileBackend).map(
        (worker: { id: string }) => `worker:${worker.id}`,
      ),
    );
    const queueMs = free === null ? null : Math.max(0, free - now);
    return {
      status: 200,
      payload: {
        ok: true,
        ...(first !== null && rest !== null ? { ms: first + (runs - 1) * rest } : {}),
        ...(queueMs ? { queueMs } : {}),
      },
    };
  });

  app.get("/api/stats", (req: AccountRequest, res) => {
    const owned = ownedQuery(req.studioAccount);
    res.json({
      ok: true,
      version: appVersion,
      releaseVersion,
      sinceRelease: null,
      stats: { outputs: owned ? countGalleryItems({ ...owned, status: "done" }) : 0 },
    });
  });

  // Library › Models: each profile's runs, failures, likes and speed across every account.
  app.get("/api/stats/profiles", (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.json({ ok: true, profiles: profileStats(queue.store) });
  });

  // Versions, system and GPU for a bug report (Settings › About).
  app.get("/api/diagnostics", async (_req, res) => {
    const comfy = defaultWorker();
    const radianceIds = new Set(
      listWorkers()
        .filter(isRadianceWorker)
        .map((worker) => worker.id),
    );
    const [parked, observed] = await Promise.all([
      parkedWorkers(controller, comfy ? [comfy] : []),
      radianceIds.size
        ? observeServices({ allowed: ["image", "video"], workerIds: radianceIds })
        : null,
    ]);
    const radiance = [
      ...new Map(
        Object.values(observed?.services || {}).flatMap(({ endpoints }) =>
          endpoints.map(({ id, state }) => [id, state] as const),
        ),
      ).values(),
    ];
    const comfyState = !comfy ? "absent" : parked.has(comfy.id) ? "parked" : undefined;
    // A slow ComfyUI answer is often what the report is about.
    let comfyBusy = false;
    const stats =
      !comfy || comfyState
        ? null
        : await fetch(`${comfy.url}/system_stats`, { signal: AbortSignal.timeout(10_000) })
            .then((response) => (response.ok ? response.json() : null))
            .catch((error) => {
              comfyBusy = isComfyTimeout(error);
              return null;
            });
    const report = diagnostics({
      version: appVersion,
      stats,
      comfyBusy,
      comfyLocal: comfyIsLocal(comfy?.url || ""),
      comfyState,
      radiance,
    });
    res.json({ ok: true, ...report, text: diagnosticsText(report) });
  });
}
