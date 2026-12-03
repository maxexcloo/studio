import crypto from "node:crypto";

import { isUpscaleEngine, upscaleEngines } from "../shared/upscale.ts";

/**
 * Studio's workers: none, one or many, each with a stable id, a name, an address, what it runs,
 * how many jobs at once (`slots`) and its backend: ComfyUI (every request to one names it,
 * comfy/comfy.js) or Radiance, which Studio calls directly (providers/radiance.ts).
 *
 * The deployment defines them: `STUDIO_WORKERS` (a JSON list), else the media
 * workloads Studio found in Kubernetes (runtime/workloads.ts).
 */

/** What a worker can be asked to do. `models` holds the model library and receives downloads. */
const workerCapabilities = [
  { id: "image", label: "Image", description: "Image generation, and provider-backed cloud runs." },
  { id: "video", label: "Video", description: "Local video generation." },
  { id: "upscale", label: "Upscale", description: "Upscaling finished images and videos." },
  { id: "models", label: "Model Library", description: "Receives model and LoRA downloads." },
];
const capabilityIds = new Set(workerCapabilities.map((item) => item.id));

const maxWorkers = 32;

/** The header that proves a request to a Studio worker comes from Studio (STUDIO_WORKER_TOKEN). */
export const workerTokenHeader = () =>
  process.env.STUDIO_WORKER_TOKEN
    ? { "X-Studio-Worker-Token": process.env.STUDIO_WORKER_TOKEN }
    : {};

export class WorkerConfigError extends Error {}

/** A plain HTTP(S) origin (and path) for a worker: "pc.local:8188", a bare port or a full URL. */
export function normalizeWorkerUrl(value = "") {
  let text = String(value || "").trim();
  if (!text) return "";
  if (/^\d{2,5}$/.test(text)) text = `127.0.0.1:${text}`;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  try {
    const url = new URL(text);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !url.hostname
    )
      return "";
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

const slug = (text) =>
  String(text || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
const validId = (id) => /^[a-z0-9][a-z0-9_-]{0,39}$/.test(id);

/**
 * One worker as the deployment gives it, checked and
 * tidied: `taken` holds ids already in use, so a new one gets its own.
 */
export function normalizeWorker(raw, { taken = new Set(), where = "Worker" } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new WorkerConfigError(`${where} must be an object with a name, url and capabilities.`);
  const url = normalizeWorkerUrl(raw.url);
  if (!url)
    throw new WorkerConfigError(
      `${where} needs a plain HTTP(S) address, such as http://127.0.0.1:8188.`,
    );
  const name = String(raw.name || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  const list = Array.isArray(raw.capabilities)
    ? raw.capabilities
    : typeof raw.capabilities === "string"
      ? raw.capabilities.split(/[\s,]+/)
      : [];
  const capabilities = workerCapabilities
    .map((item) => item.id)
    .filter((id) => list.map((entry) => String(entry).trim().toLowerCase()).includes(id));
  const unknown = list
    .map((entry) => String(entry).trim().toLowerCase())
    .filter((entry) => entry && !capabilityIds.has(entry));
  if (unknown.length)
    throw new WorkerConfigError(
      `${where} has an unknown capability: ${unknown.join(", ")}. Use ${[...capabilityIds].join(", ")}.`,
    );
  if (!capabilities.length)
    throw new WorkerConfigError(
      `${where} needs at least one capability (${[...capabilityIds].join(", ")}).`,
    );
  let id = String(raw.id || "")
    .trim()
    .toLowerCase();
  if (id && !validId(id))
    throw new WorkerConfigError(
      `${where} has an invalid id: use up to 40 lower-case letters, digits, - and _.`,
    );
  if (id && taken.has(id))
    throw new WorkerConfigError(`${where} reuses the id “${id}”. Each worker needs its own.`);
  if (!id) {
    const base = slug(name) || "worker";
    id = base;
    while (taken.has(id) || !validId(id))
      id = `${base.slice(0, 33)}-${crypto.randomBytes(3).toString("hex")}`;
  }
  const backend = String(raw.backend || "comfyui");
  if (!workerBackends.includes(backend))
    throw new WorkerConfigError(
      `${where} has an unknown backend: ${backend}. Use ${workerBackends.join(" or ")}.`,
    );
  if (isUpscaleEngine(backend) && (capabilities.length !== 1 || capabilities[0] !== "upscale"))
    throw new WorkerConfigError(`${where}: a standalone upscale worker only supports upscale.`);
  // How many jobs it runs at once: one, or one per GPU where each serves its own model.
  const slots = raw.slots ?? 1;
  if (isUpscaleEngine(backend) && slots !== 1)
    throw new WorkerConfigError(`${where}: a standalone upscale worker takes one job at a time.`);
  if (!Number.isInteger(slots) || slots < 1)
    throw new WorkerConfigError(`${where} needs a whole number of slots, 1 or more.`);
  taken.add(id);
  return { id, name: name || defaultName(capabilities), url, capabilities, slots, backend };
}

const workerBackends = ["comfyui", "radiance", ...Object.keys(upscaleEngines)];
export const isStandaloneUpscaleWorker = (worker) => isUpscaleEngine(worker?.backend);
export const isRadianceWorker = (worker) => worker?.backend === "radiance";

function defaultName(capabilities) {
  if (capabilities.includes("image") && capabilities.includes("video")) return "Worker";
  if (capabilities.includes("image")) return "Image Worker";
  if (capabilities.includes("video")) return "Video Worker";
  if (capabilities.includes("upscale")) return "Upscale Worker";
  return "Worker";
}

let workloads = [];

/** The deployment's workers, from `STUDIO_WORKERS`, else from the Kubernetes workloads. */
export function deploymentWorkers(environment = process.env, kubernetes = workloads) {
  const text = String(environment.STUDIO_WORKERS || "").trim();
  if (text) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new WorkerConfigError(
        'STUDIO_WORKERS must be a JSON list of workers, such as [{"name":"Images","url":"http://comfy:8188","capabilities":["image","upscale"]}].',
      );
    }
    if (!Array.isArray(parsed))
      throw new WorkerConfigError("STUDIO_WORKERS must be a JSON list of workers.");
    if (parsed.length > maxWorkers)
      throw new WorkerConfigError(`STUDIO_WORKERS lists more than ${maxWorkers} workers.`);
    const taken = new Set();
    return parsed.map((raw, index) =>
      normalizeWorker(raw, { taken, where: `STUDIO_WORKERS item ${index + 1}` }),
    );
  }
  return workloadWorkers(kubernetes);
}

/**
 * One worker per address of the image and video workloads (runtime/workloads.ts), which the
 * deployments at that address share: its id is the `worker` they give, else the first one's id, its
 * name the first one's label, and it runs their `capabilities`, else their kinds.
 */
function workloadWorkers(kubernetes) {
  const groups = new Map();
  for (const workload of kubernetes) {
    const url = normalizeWorkerUrl(workload.url);
    const group = groups.get(url) || {
      first: workload.id,
      name: workload.label,
      id: "",
      capabilities: [],
      backend: workload.backend,
    };
    if (workload.worker && group.id && workload.worker !== group.id)
      throw new WorkerConfigError(
        `Deployment ${workload.namespace}/${workload.id} names worker ${workload.worker}, but its address's worker is ${group.id}.`,
      );
    group.id ||= workload.worker || "";
    // Text the workload serves goes through the gateway, not its worker.
    group.capabilities.push(
      ...(workload.capabilities || [workload.kind]).filter((item) => item !== "text"),
    );
    // Radiance serves one model per GPU side by side, so it runs a job on each at once.
    if (workload.backend === "radiance") group.slots = Math.max(group.slots ?? 1, workload.gpus);
    groups.set(url, group);
  }
  const taken = new Set();
  return [...groups].map(([url, group]) =>
    normalizeWorker(
      {
        id: group.id || group.first,
        name: group.name,
        url,
        capabilities: group.capabilities,
        backend: group.backend,
        slots: group.slots,
      },
      { taken, where: `Deployment ${group.first}` },
    ),
  );
}

let cache = null;

/** Every worker in list order. */
export function listWorkers() {
  if (!cache) cache = deploymentWorkers();
  return cache;
}
export const workerById = (id) => listWorkers().find((worker) => worker.id === id) || null;
export const workerHas = (id, capability) =>
  Boolean(workerById(id)?.capabilities.includes(capability));
const workersWith = (capability) =>
  listWorkers().filter((worker) => worker.capabilities.includes(capability));

/**
 * The default worker: the first ComfyUI worker that runs images, else the first ComfyUI worker. Its
 * node list stands for the catalogue where no particular worker is asked (presets, the Library,
 * LoRA metadata) and it answers for the studio in diagnostics.
 */
export function defaultWorker() {
  const workers = listWorkers().filter((worker) => worker.backend === "comfyui");
  return workers.find((worker) => worker.capabilities.includes("image")) || workers[0] || null;
}
export const defaultWorkerId = () => defaultWorker()?.id || "";

/** The worker model downloads go to (worker-models.ts): the first with Model Library, or null. */
export function modelLibraryWorker() {
  return workersWith("models")[0] || null;
}

/** The workloads Studio found at start (runtime/bootstrap.ts), whose media addresses are workers. */
export function useWorkloadWorkers(list) {
  workloads = list;
  cache = null;
}

/** Reads the configuration again (tests). */
export function reloadWorkers() {
  cache = null;
  return listWorkers();
}

/** The capability a profile needs: video runs on a video worker, everything else on an image worker. */
export function capabilityForProfile(profile) {
  return profile?.kind === "video" ? "video" : "image";
}

/**
 * Which worker runs a job that needs `capability`. With several, an online one
 * wins, then one that already has the profile, then the one with the least work
 * (its running job and queue), then one that last ran the job's `model`, then
 * one with the `prefers` capabilities (Smart upscale), then list order: the
 * first, or the last for background work (`last`), keeping the first free for
 * manual work. With none online, the first capable one (its own error then
 * says why). Never a worker without the capability, never a cloud fallback,
 * and no GPU changes.
 *
 * `online(id)` and `hasModel(id)` answer true, false or null (not known yet);
 * `load(id)` the queue's `{ busy, queued, model }` for it, or null.
 */
export function pickWorker(
  capability,
  {
    workers = listWorkers(),
    prefers = [],
    online = () => null,
    hasModel = () => null,
    load = () => null,
    model = "",
    last = false,
  } = {},
) {
  const capable = workers.filter((worker) => worker.capabilities.includes(capability));
  if (!capable.length) return null;
  const score = (worker) => {
    const up = online(worker.id);
    const work = load(worker.id);
    return [
      up === false ? 0 : up === true ? 2 : 1,
      hasModel(worker.id) === true ? 1 : 0,
      -((work?.busy ? 1 : 0) + (work?.queued ?? 0)),
      model && work?.model === model ? 1 : 0,
      prefers.filter((item) => worker.capabilities.includes(item)).length,
    ];
  };
  let best = capable[0];
  let bestScore = score(best);
  for (const worker of capable.slice(1)) {
    const next = score(worker);
    const better = next.findIndex((value, index) => value !== bestScore[index]);
    if (better >= 0 ? next[better] > bestScore[better] : last) {
      best = worker;
      bestScore = next;
    }
  }
  return best;
}

/** "No worker can run videos": what a refused job says. */
export function noWorkerMessage(capability) {
  const what =
    {
      image: "run images",
      video: "run videos",
      upscale: "upscale",
      models: "receive model downloads",
    }[capability] || "run this";
  return listWorkers().length
    ? `No worker can ${what}. Add the capability in the deployment configuration.`
    : "No workers are set up. Add one in the deployment configuration.";
}
