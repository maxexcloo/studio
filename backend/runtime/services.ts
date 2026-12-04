import type {
  ServiceEndpoint,
  ServiceKind,
  ServiceStatus,
  ServicesStatus,
  WorkerStatus,
} from "../../shared/services.ts";
import { isUpscaleEngine, upscaleEngines } from "../../shared/upscale.ts";
import { type RuntimeController, servesText } from "./controller.ts";

interface Worker {
  id: string;
  name: string;
  url: string;
  capabilities: string[];
  backend?: string;
}
type Environment = Record<string, string | undefined>;
type Probe = Pick<
  ServiceEndpoint,
  "state" | "reason" | "checkedAt" | "device" | "version" | "memoryTotal" | "memoryFree"
>;
/** A worker's work from the queue (domain/queue-eta.ts workerLoads); `freeAt` is null while unknown. */
interface WorkerLoad {
  busy: boolean;
  current?: string;
  queued: number;
  model: string;
  freeAt: number | null;
}
interface Options {
  workers: () => Worker[];
  controller?: RuntimeController;
  environment?: Environment;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  cacheMs?: number;
}

function directAddress(value: string, path: string) {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return;
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${path}`;
  return url.href;
}

/**
 * The configured STUDIO_LOCAL_TEXT_MODEL while a workload serving text is scaled up, and whether
 * it reads images (every running one sets `vision: true`). Returns null when no worker runs or the
 * cluster can't be reached. Cached briefly, so a switch shows soon.
 */
export function createLocalText({
  controller,
  now = Date.now,
  cacheMs = 30_000,
}: Pick<Options, "now" | "cacheMs"> & { controller: RuntimeController }) {
  let cached:
    | { until: number; result: Promise<{ model: string; vision: boolean } | null> }
    | undefined;
  return () => {
    if (cached && cached.until > now()) return cached.result;
    const result = controller
      .running("text")
      .then(([first, ...rest]) =>
        first
          ? {
              model: first.model!,
              vision: [first, ...rest].every((workload) => workload.vision === true),
            }
          : null,
      )
      .catch(() => null);
    cached = { until: now() + cacheMs, result };
    return result;
  };
}

const sameUrl = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/** The media workers every Studio workload behind which is parked; a worker Studio doesn't manage never is. */
export async function parkedWorkers(controller: RuntimeController | undefined, workers: Worker[]) {
  if (!controller) return new Set<string>();
  const parked = await controller.parked();
  return new Set(
    workers
      .filter((worker) => {
        const serving = controller.workloads.filter((workload) =>
          sameUrl(workload.url, worker.url),
        );
        return serving.length > 0 && serving.every((workload) => parked.has(workload.id));
      })
      .map((worker) => worker.id),
  );
}

/** Observe the direct runtimes only. This never starts, stops or acquires a workload. */
export function createServicesObserver({
  workers,
  controller,
  environment = process.env,
  fetchImpl = fetch,
  now = Date.now,
  timeoutMs = 1500,
  cacheMs = 5000,
}: Options) {
  const cache = new Map<string, { until: number; result: Promise<Probe> }>();
  const managed = controller?.workloads ?? [];
  function probe(endpoint: string, kind: ServiceKind, backend?: string): Promise<Probe> {
    for (const [key, entry] of cache) if (entry.until <= now()) cache.delete(key);
    // A worker that runs images and videos answers one health check for both.
    const key = kind === "text" ? `text:${endpoint}` : endpoint;
    const previous = cache.get(key);
    if (previous && previous.until > now()) return previous.result;
    const result = (async (): Promise<Probe> => {
      const checkedAt = new Date(now()).toISOString();
      // Radiance takes the fleet's key; ComfyUI workers take none.
      const credential = backend === "radiance" ? environment.STUDIO_RADIANCE_KEY : undefined;
      try {
        const response = await fetchImpl(endpoint, {
          method: "GET",
          headers: credential ? { Authorization: `Bearer ${credential}` } : {},
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
          await response.body?.cancel();
          return {
            state: response.status === 401 || response.status === 403 ? "unknown" : "offline",
            reason:
              response.status === 401 || response.status === 403
                ? "The direct health endpoint requires server-side authentication."
                : `Direct health check returned HTTP ${response.status}.`,
            checkedAt,
          };
        }
        if (kind === "text" || backend === "radiance" || isUpscaleEngine(backend)) {
          await response.body?.cancel();
          return {
            state: "healthy",
            reason: `The direct ${backend === "radiance" ? "Radiance" : isUpscaleEngine(backend) ? upscaleEngines[backend].label : "text runtime"} health endpoint is ready.`,
            checkedAt,
          };
        }
        const stats = await response.json();
        if (!stats?.system || !Array.isArray(stats?.devices))
          return {
            state: "unknown",
            reason: "The worker returned an unrecognised health response.",
            checkedAt,
          };
        const device = stats.devices[0];
        return {
          state: "healthy",
          reason: "The direct media worker is ready.",
          checkedAt,
          ...(typeof device?.name === "string" ? { device: device.name } : {}),
          ...(typeof stats.system.comfyui_version === "string"
            ? { version: stats.system.comfyui_version }
            : {}),
          ...(Number.isFinite(device?.vram_total) ? { memoryTotal: device.vram_total } : {}),
          ...(Number.isFinite(device?.vram_free) ? { memoryFree: device.vram_free } : {}),
        };
      } catch (error) {
        const timedOut =
          error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
        const unreadable = error instanceof SyntaxError;
        return {
          state: timedOut || unreadable ? "unknown" : "offline",
          reason: timedOut
            ? "The direct health check timed out; readiness is unknown."
            : unreadable
              ? "The worker returned an unrecognised health response."
              : "The direct runtime could not be reached.",
          checkedAt,
        };
      }
    })();
    cache.set(key, { until: now() + cacheMs, result });
    return result;
  }
  return async ({
    allowed,
    administrator = false,
    waitingWorkers = [],
    workerIds,
    work,
    loads,
  }: {
    allowed: ServiceKind[];
    administrator?: boolean;
    waitingWorkers?: string[];
    workerIds?: ReadonlySet<string>;
    /** Whether each media worker runs a job now and how many wait for it, by worker id, for everyone's summary. */
    work?: Map<string, { running: boolean; queued: number }>;
    /** Each worker's work, by id; administrators then get `workers`. */
    loads?: Map<string, WorkerLoad>;
  }): Promise<ServicesStatus> => {
    const services: ServicesStatus["services"] = {};
    const parked = (await controller?.parked()) ?? new Set<string>();
    const observe = async (
      {
        url,
        backend,
        ...target
      }: { id: string; label: string; url: string; workloads?: string[]; backend?: string },
      kind: ServiceKind,
    ): Promise<ServiceEndpoint> => {
      let endpoint: string | undefined;
      try {
        endpoint = url
          ? directAddress(
              url,
              isUpscaleEngine(backend)
                ? "studio/worker"
                : kind === "text" || backend === "radiance"
                  ? "health"
                  : "system_stats",
            )
          : undefined;
        const gateway = environment.STUDIO_ASSISTANT_URL;
        if (
          kind === "text" &&
          endpoint &&
          gateway &&
          new URL(endpoint).origin === new URL(gateway).origin
        )
          endpoint = undefined;
      } catch {
        endpoint = undefined;
      }
      // A parked worker has no pod to ask; probing it would only wait out the refusal.
      const observed: Probe = target.workloads?.every((id) => parked.has(id))
        ? {
            state: "parked",
            reason: "Stopped on purpose. An administrator can start it.",
            checkedAt: new Date(now()).toISOString(),
          }
        : endpoint
          ? { ...(await probe(endpoint, kind, backend)) }
          : {
              state: "unknown",
              reason: "No direct runtime health endpoint is configured for this workload.",
            };
      if (observed.state === "offline" && waitingWorkers.includes(target.id)) {
        observed.state = "waiting";
        observed.reason = "Your accepted work is waiting for this worker to become ready.";
      }
      return {
        ...target,
        ...observed,
        ...(administrator && endpoint ? { endpoint } : {}),
        ...(kind !== "text" && work?.get(target.id)?.running ? { running: true } : {}),
        ...(kind !== "text" && work?.get(target.id)?.queued
          ? { queued: work.get(target.id)!.queued }
          : {}),
      };
    };
    /** A media worker as a health target, with the Studio workloads serving its address. */
    const mediaTarget = (worker: Worker) => {
      // One- and two-GPU video deployments can serve one worker address.
      const matches = managed.filter((workload) => sameUrl(workload.url, worker.url));
      return {
        id: worker.id,
        label: worker.name,
        url: worker.url,
        backend: worker.backend,
        ...(matches.length ? { workloads: matches.map((item) => item.id) } : {}),
      };
    };
    await Promise.all(
      allowed.map(async (kind) => {
        // Text endpoints are the managed deployments serving text; media endpoints are the workers, matched to theirs by URL.
        const targets =
          kind === "text"
            ? managed.filter(servesText).map((workload) => ({
                id: workload.id,
                label: workload.label,
                url: workload.url,
                workloads: [workload.id],
                backend: workload.backend,
              }))
            : workers()
                .filter(
                  (worker) =>
                    (!workerIds || workerIds.has(worker.id)) && worker.capabilities.includes(kind),
                )
                .map(mediaTarget);
        const endpoints = await Promise.all(targets.map((target) => observe(target, kind)));
        const bound = endpoints.filter((endpoint) => endpoint.checkedAt);
        // Parked endpoints are neither failures nor readiness: the service is parked only when all are.
        const active = bound.filter((endpoint) => endpoint.state !== "parked");
        const state: ServiceStatus["state"] = active.some(
          (endpoint) => endpoint.state === "healthy",
        )
          ? "healthy"
          : active.some((endpoint) => endpoint.state === "waiting")
            ? "waiting"
            : bound.length && !active.length
              ? "parked"
              : !active.length || active.some((endpoint) => endpoint.state === "unknown")
                ? "unknown"
                : "offline";
        services[kind] = {
          state,
          endpoints,
          reason: !endpoints.length
            ? `No direct ${kind} runtime endpoint is configured.`
            : state === "healthy"
              ? "A direct runtime is healthy."
              : state === "waiting"
                ? "Waiting for the selected runtime."
                : state === "parked"
                  ? "Stopped on purpose. An administrator can start it."
                  : state === "offline"
                    ? "No runtime answered its health check."
                    : "Runtime readiness is unknown.",
        };
      }),
    );
    const statuses =
      administrator && loads
        ? await Promise.all(
            workers().map(async (worker): Promise<WorkerStatus> => {
              const target = mediaTarget(worker);
              const { state, reason, memoryTotal, memoryFree } = await observe(target, "image");
              const load = loads.get(worker.id);
              const working = load && (load.busy || load.queued > 0);
              return {
                id: worker.id,
                label: worker.name,
                capabilities: worker.capabilities,
                ...(target.workloads ? { workloads: target.workloads } : {}),
                state,
                reason,
                ...(load?.current ? { currentJob: load.current } : {}),
                queued: load?.queued ?? 0,
                ...(load?.model ? { loadedModel: load.model } : {}),
                ...(memoryTotal !== undefined ? { memoryTotal } : {}),
                ...(memoryFree !== undefined ? { memoryFree } : {}),
                ...(working && load.freeAt !== null ? { freeAt: load.freeAt } : {}),
              };
            }),
          )
        : undefined;
    return {
      services,
      ...(statuses ? { workers: statuses } : {}),
      runtime: {
        configured: Boolean(controller),
        reason: controller
          ? "Studio switches to ComfyUI only after an administrator approves its placement in Studio or MCP."
          : "Studio runtime control is not configured; GPU workloads are neither observed nor switched.",
      },
    };
  };
}
