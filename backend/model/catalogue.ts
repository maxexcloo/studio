import { isCloudProfile } from "../../shared/profiles.ts";
import { mayUseFeature, visibleGenerationProfiles } from "../account/account-policy.ts";
import {
  allowedProfile,
  forgetWorkerProfiles,
  isDefaultBackend,
  matchesWorkerBackend,
  mergeWorkerModels,
  noteWorkerProfiles,
  workerAvailability,
  workerReachable,
} from "../comfy/backends.ts";
import { comfy, noteComfyFetchError, noteComfyReachable, optionsFor } from "../comfy/comfy.ts";
import { type RouteAccount } from "../domain/direct-route.ts";
import { mediaDefaultProfileKeys, workDefaults } from "../domain/generation-defaults.ts";
import type { Store } from "../domain/store.ts";
import {
  checkedCustomWorkflows,
  type loadCustomWorkflows,
} from "../generation/custom-workflows.ts";
import { sharedRequests } from "../http/shared-requests.ts";
import { uncensoredLoraNames } from "../lora/info.ts";
import { RadianceClient, radianceInfo, retainRadianceSongGuides } from "../providers/radiance.ts";
import type { loadRuntime } from "../runtime/bootstrap.ts";
import { logWarning } from "../runtime/crash-log.ts";
import { step } from "../runtime/event-loop.ts";
import { parkedWorkers } from "../runtime/services.ts";
import { recentProfileRuns } from "../runtime/stats.ts";
import {
  isRadianceWorker,
  isStandaloneUpscaleWorker,
  listWorkers,
  modelLibraryWorker,
  noWorkerMessage,
  workerById,
  workloadServesWorker,
} from "../runtime/workers.ts";
import { standaloneInfo } from "../upscale/standalone.ts";
import { primeModelMetadata } from "./families.ts";
import { families } from "./family-catalogue.ts";
import {
  type ModelProfile,
  inferModels,
  offlineModelResult,
  profileWithBackendOptions,
} from "./models.ts";
import {
  dedicatedModelLibrary,
  installedWorkerFiles,
  refreshWorkerModels,
  workerInventory,
} from "./worker-models.ts";

type NodeInfo = Parameters<typeof inferModels>[0];
type WorkerStats = NonNullable<Parameters<typeof inferModels>[1]>;
type Context = { info: NodeInfo; stats: WorkerStats; fetchedAt: number };
type InferredModels = ReturnType<typeof inferModels>;
type CachedModels = { revision: string; stats: WorkerStats; models: InferredModels };
type Worker = ReturnType<typeof listWorkers>[number];
type DefaultModels = { editModel?: string; imageModel?: string; videoModel?: string };
type DisplayOption = { label: string; value: string };
type WorkerStatus = {
  id: string;
  name: string;
  capabilities: string[];
  available: boolean;
  parked?: true;
  workloads?: string[];
};
type CatalogueModels = Omit<InferredModels, "imageModels" | "videoModels" | "defaults"> & {
  imageModels?: DisplayOption[];
  videoModels?: DisplayOption[];
  defaults: DefaultModels;
  backends: ReturnType<typeof workerAvailability>;
  workers?: WorkerStatus[];
};
type CataloguedWorker = { worker: Worker; result: { models: InferredModels } };
type ModelAccessFields = {
  id: string;
  family?: string;
  aiDrafted?: boolean;
  uncensored?: boolean;
  provider?: string;
  capabilities?: Record<string, boolean>;
  options?: { loras?: unknown[] };
  backendOptions?: { id: string; profile?: ModelAccessFields }[];
};
type AccountRequest = { studioAccount?: RouteAccount };
const mediaKinds = ["image", "video"] as const;

const defaultKey = (kind: (typeof mediaKinds)[number]) => `${kind}Model` as const;

// A worker context's catalogue, kept per node list (each fetch or stored observation is its own
// object) until the profile folder or a setting inferModels reads changes (Settings saves the
// default profiles); `none` stands for no worker.
const none = {};
const inferredModels = new WeakMap<NodeInfo, Map<boolean, CachedModels>>();
function inferred(
  info: NodeInfo = none,
  stats: WorkerStats = none,
  { configuredOnly = false, loras }: { configuredOnly?: boolean; loras?: string[] } = {},
  profiles = checkedCustomWorkflows(),
) {
  const revision = [
    profiles.revision,
    process.env[mediaDefaultProfileKeys.edit],
    process.env[mediaDefaultProfileKeys.image],
    process.env[mediaDefaultProfileKeys.video],
    JSON.stringify(loras),
  ].join("|");
  const entries = inferredModels.get(info) || new Map<boolean, CachedModels>();
  inferredModels.set(info, entries);
  const kept = entries.get(configuredOnly);
  if (kept?.revision === revision && kept.stats === stats) return kept.models;
  const models = inferModels(info, stats, {
    configuredOnly,
    loras,
    workflows: profiles.workflows,
    includeUnavailableBackends: !configuredOnly && info !== none,
  });
  entries.set(configuredOnly, { revision, stats, models });
  return models;
}

/**
 * The media catalogue across every worker: each worker's ComfyUI context (node list, stats and
 * model folders), the profiles it runs, and what to say when none answers. `store` keeps each
 * worker's last answer for while it is offline; `directCloud` adds the cloud profiles.
 */
export function createModelCatalogue({
  store,
  runtime,
  directCloud,
}: {
  store: Pick<Store, "workerModels" | "saveWorkerModels" | "profileOutcomes">;
  runtime?: Awaited<ReturnType<typeof loadRuntime>>;
  directCloud?: {
    profiles(workflows?: ReturnType<typeof loadCustomWorkflows>): Promise<ModelProfile[]>;
  };
}) {
  // Each worker's latest ComfyUI answer (node list and stats), by worker id.
  const contextCaches = new Map<string, Context>();
  type ContextFailure = { error: unknown; at: number };
  // Refreshing the runtime workers gives the upscale runner a new identity, even at the same URL.
  const upscaleContexts = new WeakMap<Worker, { context?: Context; failure?: ContextFailure }>();
  const contextFor = (id: string | undefined, worker = workerById(id)) => {
    return worker && isStandaloneUpscaleWorker(worker)
      ? upscaleContexts.get(worker)?.context
      : id === undefined
        ? undefined
        : contextCaches.get(id);
  };

  // One fetch of a worker's context at a time: callers that arrive meanwhile share it.
  const shareContextRequest = sharedRequests<Worker | string | undefined, Context>();
  const catalogueReadTimeoutMs = 5000;
  // Each worker's latest failed context read, reused briefly so admission, routing and
  // eligibility do not each wait out the deadline of a hung worker in turn.
  const contextFailures = new Map<string | undefined, ContextFailure>();

  /**
   * Worker `backend`'s node list, stats and model folders, cached for 30 seconds. A
   * request already on its way is shared, so a burst of callers (a page load's
   * models, workflows and upscale status) asks ComfyUI once. `force` always
   * skips the cache and a recent failure; callers still share a request already in flight.
   */
  function loadComfyContext(backend: string | undefined, { force = false } = {}) {
    const worker = workerById(backend);
    const standalone = worker && isStandaloneUpscaleWorker(worker);
    const cached = contextFor(backend, worker);
    const fresh = !force && cached?.info && Date.now() - cached.fetchedAt < 30000;
    if (fresh) return Promise.resolve(cached);
    const failure = standalone
      ? upscaleContexts.get(worker)?.failure
      : contextFailures.get(backend);
    if (!force && failure && Date.now() - failure.at < catalogueReadTimeoutMs)
      return Promise.reject(failure.error);
    return shareContextRequest(standalone ? worker : backend, () =>
      fetchComfyContext(backend, worker),
    );
  }

  async function fetchComfyContext(
    backend: string | undefined,
    worker: Worker | null,
  ): Promise<Context> {
    const signal = AbortSignal.timeout(catalogueReadTimeoutMs);
    if (worker && isRadianceWorker(worker)) return fetchRadianceContext(worker, signal);
    if (worker && isStandaloneUpscaleWorker(worker)) {
      try {
        const info = await standaloneInfo(worker.id);
        if (workerById(worker.id) !== worker) throw new Error("The upscale worker changed.");
        noteComfyReachable(backend);
        const result = { info, stats: {}, fetchedAt: Date.now() };
        upscaleContexts.set(worker, { context: result });
        return result;
      } catch (error) {
        if (workerById(worker.id) === worker) {
          upscaleContexts.set(worker, { failure: { error, at: Date.now() } });
          noteComfyFetchError(backend, error);
        }
        throw error;
      }
    }
    const [info, stats] = await Promise.all([
      // The node list is megabytes and may take seconds to cross between sites once it starts.
      comfy<NodeInfo>(backend, "/object_info", { answerWithin: catalogueReadTimeoutMs }),
      comfy<WorkerStats>(backend, "/system_stats", { signal }).catch(() => ({})),
    ]).catch((error) => {
      contextFailures.set(backend, { error, at: Date.now() });
      throw error;
    });
    contextFailures.delete(backend);
    // Model-type detection is synchronous; fetch what it needs from a remote ComfyUI first.
    await primeModelMetadata(
      backend,
      {
        unet: optionsFor<string>(info, "UNETLoader", "unet_name"),
        checkpoint: optionsFor<string>(info, "CheckpointLoaderSimple", "ckpt_name"),
      },
      { signal },
    ).catch(() => null);
    const result = { info, stats, fetchedAt: Date.now() };
    if (worker) {
      contextCaches.set(worker.id, result);
      store.saveWorkerModels(worker.id, worker.url, { info, stats });
    }
    return result;
  }

  /** A Radiance worker's context: its two nodes, listing the models it serves, and their states. */
  async function fetchRadianceContext(worker: Worker, signal: AbortSignal) {
    let models;
    const library = installedLoras();
    try {
      models = retainRadianceSongGuides(
        await new RadianceClient(worker.url).models(signal),
        store.workerModels(worker.id, worker.url)?.stats?.radiance,
      );
      noteComfyReachable(worker.id);
    } catch (error) {
      contextFailures.set(worker.id, { error, at: Date.now() });
      noteComfyFetchError(worker.id, error);
      throw error;
    }
    contextFailures.delete(worker.id);
    // Radiance's native per-model inventory endpoint would load a cold model.
    const result = {
      info: radianceInfo(models, await library),
      stats: { radiance: models },
      fetchedAt: Date.now(),
    };
    contextCaches.set(worker.id, result);
    store.saveWorkerModels(worker.id, worker.url, { info: result.info, stats: result.stats });
    return result;
  }

  /**
   * The installed model files as the model library worker's node list names them: its latest, else
   * its last stored one wherever it was observed (null when never). Every worker loads models from
   * that shared folder, so they stay listed while its ComfyUI is parked or has moved; nothing here
   * waits on a worker. `current` says whether it answered within 30 seconds; `refresh` asks it
   * again in the background when it has not.
   */
  function libraryInventory({ refresh = false } = {}) {
    const library = modelLibraryWorker();
    if (!library) return { info: null, current: false };
    const cached = contextFor(library.id);
    const current = Boolean(cached && cached.info && Date.now() - cached.fetchedAt < 30000);
    if (refresh && !current) loadComfyContext(library.id).catch(() => null);
    return {
      info: cached?.info || (store.workerModels(library.id)?.info as NodeInfo | undefined) || null,
      current,
    };
  }
  const shareInventory = sharedRequests<string, string[]>();
  const installedLoras = () => {
    if (!dedicatedModelLibrary())
      return Promise.resolve(
        optionsFor<string>(libraryInventory().info, "LoraLoader", "lora_name"),
      );
    return shareInventory("loras", async () => {
      const inventory = await refreshWorkerModels({ signal: AbortSignal.timeout(2000) }).catch(
        workerInventory,
      );
      return installedWorkerFiles(inventory).loras || [];
    });
  };

  /** What to say when worker `backend`'s ComfyUI does not answer. */
  function comfyDownMessage(backend: string | undefined, detail = "") {
    const worker = workerById(backend);
    if (!worker) return noWorkerMessage("image");
    const name = isDefaultBackend(backend) ? "ComfyUI" : worker.name;
    return `Can't reach ${name}. Start it, then try again.${detail ? ` (${detail})` : ""}`;
  }

  /**
   * A worker's catalogue. Without `force`, a worker that has answered before serves its last answer
   * at once and, once that is 30 seconds old, is asked again in the background: reading the
   * catalogue never waits on a worker's node list, which a large remote ComfyUI takes seconds to send.
   */
  async function backendModels(
    backend: string,
    force: boolean,
    profiles: ReturnType<typeof checkedCustomWorkflows>,
  ) {
    // A stopped extra worker fails slowly (a name that no longer resolves, a refused connection), so
    // it is not asked again while its failure is recent (backends.js). The default worker is always
    // asked: its absence is what the studio's offline screen shows.
    if (!isDefaultBackend(backend) && workerReachable(backend) === false)
      throw new Error(`${workerById(backend)?.name || "That worker"} did not answer just now.`);
    const forget = () => contextCaches.delete(backend);
    try {
      const cached = contextFor(backend);
      const known = !force && cached?.info ? cached : undefined;
      if (known && Date.now() - known.fetchedAt >= 30000) loadComfyContext(backend).catch(forget);
      const context = known || (await loadComfyContext(backend, { force }));
      if (isStandaloneUpscaleWorker(workerById(backend)))
        return { ...context, models: offlineModelResult() };
      const models = inferred(context.info, context.stats, undefined, profiles);
      // What this worker has, so a job for one of its profiles goes to it (routeJob).
      noteWorkerProfiles(backend, models.profiles || []);
      return { ...context, models };
    } catch (error) {
      forget();
      throw error;
    }
  }

  /** The deployments an administrator can start for a worker (Settings › Workers). */
  function workerWorkloads(worker: Worker | null | undefined) {
    if (!worker || !runtime) return [];
    return runtime.controller.workloads
      .filter((workload) => workloadServesWorker(workload, worker))
      .map((workload) => workload.id);
  }

  /**
   * The catalogue across every worker (comfy/backends.ts), with whether each
   * capability's workers answered (`backends`), so MCP can refuse local video
   * while no video worker is up. Without `wait`, a worker not read since Studio started counts as
   * not answering (its stored observation stands in) and is read in the background. A predicate
   * waits only for matching workers.
   */
  async function mediaModels(
    force = false,
    { wait = true }: { wait?: boolean | ((worker: Worker) => boolean) } = {},
  ) {
    const workers = listWorkers();
    const workflows = checkedCustomWorkflows();
    const direct =
      (await step("models: cloud", () =>
        directCloud?.profiles(workflows.workflows).catch(() => []),
      )) || [];
    if (!workers.length && !direct.length)
      throw Object.assign(new Error(noWorkerMessage("image")), { noWorker: true });
    const stopped = await step("models: parked", () => parkedWorkers(runtime?.controller, workers));
    const library = installedLoras();
    // A stopped worker has no pod to answer, so it isn't asked (or logged as not answering).
    const settled = await step("models: read workers", () =>
      Promise.allSettled(
        workers.map((worker) =>
          stopped.has(worker.id)
            ? Promise.reject(new Error("stopped"))
            : (typeof wait === "function" ? wait(worker) : wait) || contextFor(worker.id)?.info
              ? backendModels(worker.id, force, workflows)
              : (backendModels(worker.id, false, workflows).catch(() => null),
                Promise.reject(new Error("unread"))),
        ),
      ),
    );
    const answered = workers
      .map((worker, index) => ({
        worker,
        result: settled[index].status === "fulfilled" ? settled[index].value : null,
      }))
      .filter(
        (entry): entry is { worker: Worker; result: Awaited<ReturnType<typeof backendModels>> } =>
          entry.result !== null,
      );
    const loras = await library;
    const configured = inferred(none, none, { configuredOnly: true, loras }, workflows);
    const catalogues = workers
      .map((worker): CataloguedWorker => {
        const online = answered.find((entry) => entry.worker.id === worker.id);
        if (online) return online;
        forgetWorkerProfiles(worker.id);
        const observed = store.workerModels(worker.id, worker.url) as
          | Pick<Context, "info" | "stats">
          | undefined;
        const parkedRadiance = stopped.has(worker.id) && isRadianceWorker(worker);
        const cached =
          observed?.info &&
          inferred(
            observed.info,
            observed.stats,
            parkedRadiance ? { loras } : undefined,
            workflows,
          );
        // A parked Radiance can reload its observed models. Its current profiles may also refer
        // to retired models that are no longer served by the fleet.
        const profiles = (
          parkedRadiance && cached
            ? cached.profiles
            : [
                ...(cached?.profiles || []).filter((profile) => !profile.id.startsWith("custom:")),
                ...configured.profiles,
              ]
        )
          .filter((profile) => allowedProfile(worker, profile))
          .map((profile) => ({
            ...profile,
            ready: undefined,
            failing: undefined,
            availability: stopped.has(worker.id) ? ("parked" as const) : ("offline" as const),
            readiness: "unknown",
          }));
        return { worker, result: { models: { ...(cached || configured), profiles } } };
      })
      .sort(
        (left, right) =>
          Number(answered.some((item) => item.worker.id === right.worker.id)) -
          Number(answered.some((item) => item.worker.id === left.worker.id)),
      );
    const backends = workerAvailability(
      new Set(answered.map(({ worker }) => worker.id)),
      workers,
      stopped,
    );
    const primary = answered.find(({ worker }) => isDefaultBackend(worker.id))?.result ||
      answered.find(({ worker }) => !isStandaloneUpscaleWorker(worker))?.result ||
      catalogues.find(({ worker }) => !isStandaloneUpscaleWorker(worker))?.result || {
        models: offlineModelResult(),
      };
    const models: CatalogueModels = {
      ...mergeWorkerModels(
        catalogues.map(({ worker, result }) => ({ worker, models: result.models })),
        inferred(none, none, undefined, workflows),
      ),
      backends,
    };
    models.profiles = (models.profiles || []).map((profile) => {
      // Every worker shares the catalogue, so only one whose capabilities run the profile lists it.
      const listing = catalogues.filter(
        ({ worker, result }) =>
          allowedProfile(worker, profile) &&
          result.models.profiles?.some((candidate) => candidate.id === profile.id),
      );
      const current = profile.backendOptions?.length
        ? listing.filter(({ worker }) => matchesWorkerBackend(worker, profile, profile.backend))
        : listing;
      const ready = current.filter(({ result }) =>
        result.models.profiles.some(
          (candidate) => candidate.id === profile.id && candidate.ready !== false,
        ),
      );
      return {
        ...(profile.backendOptions?.length
          ? profileWithBackendOptions(profile, profile.backendOptions)
          : profile),
        workerIds: (profile.backendOptions && ready.length ? ready : current).map(
          ({ worker }) => worker.id,
        ),
      };
    });
    if (direct.length) {
      const ids = new Set(direct.map((profile) => profile.id));
      models.profiles = [...models.profiles.filter((profile) => !ids.has(profile.id)), ...direct];
    }
    for (const kind of mediaKinds) {
      models[`${kind}Models`] = models.profiles
        .filter((profile) => profile.kind === kind)
        .map((profile) => ({ label: profile.label, value: profile.id }));
      if (!models.profiles.some((profile) => profile.id === models.defaults?.[`${kind}Model`]))
        models.defaults = {
          ...models.defaults,
          [`${kind}Model`]: models.profiles.find((profile) => profile.kind === kind)?.id || "",
        };
    }
    models.capabilities = {
      ...models.capabilities,
      image: models.profiles.some((profile) => profile.kind === "image"),
      video: models.profiles.some((profile) => profile.kind === "video"),
    };
    if (!answered.length && workers.length)
      models.reason = workers.every((worker) => stopped.has(worker.id))
        ? "Configured workers are stopped: an administrator can start them in Settings › Workers."
        : "Configured workers are offline. Selected jobs wait until their worker is available.";
    models.workers = workers.map((worker) => {
      const available = answered.some((entry) => entry.worker.id === worker.id);
      const workloads = workerWorkloads(worker);
      return {
        id: worker.id,
        name: worker.name,
        capabilities: worker.capabilities,
        available,
        ...(!available && stopped.has(worker.id) ? { parked: true } : {}),
        // The deployments an administrator can start for it (Settings › Workers).
        ...(workloads.length ? { workloads } : {}),
      };
    });
    return { primary, models };
  }

  /** /api/models with no worker answering: nothing to run, with the plain reason. */
  function unavailableModels() {
    if (!listWorkers().length)
      return {
        ...inferred(),
        reason: noWorkerMessage("image"),
        backends: workerAvailability(),
      };
    return offlineModelResult();
  }

  /** The media catalogue. */
  const catalogueModels = () => mediaModels(false).then((result) => result.models);

  let profileHealthAt = -Infinity;
  let profileHealth: ReturnType<typeof recentProfileRuns> = new Map();
  /** The composer badges recent failures and MCP's automatic pick passes them over. */
  function withFailing<T extends { profiles?: ModelProfile[] }>(models: T): T {
    if (!models?.profiles?.length) return models;
    const now = Date.now();
    if (now - profileHealthAt > 60_000) {
      profileHealthAt = now;
      try {
        profileHealth = recentProfileRuns(store, now);
      } catch (error) {
        logWarning(
          `Profile health couldn't be counted: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return {
      ...models,
      profiles: models.profiles.map((profile) =>
        profileHealth.get(profile.id)?.failing ? { ...profile, failing: true } : profile,
      ),
    };
  }

  return {
    catalogueModels,
    comfyDownMessage,
    installedLoras,
    libraryInventory,
    loadComfyContext,
    mediaModels,
    unavailableModels,
    withFailing,
    workerWorkloads,
  };
}

/**
 * The profiles Dream may run from an account's catalogue (modelsForAccount): every ready one
 * the composer offers except those on a worker stopped on purpose. A worker whose node list did not
 * arrive in time still counts, as Dream asks whether each kind's worker answers before using this.
 * Each kind's default is the catalogue's where Dream may run it, else its first such profile.
 */
export function dreamCatalogue<
  T extends Pick<ModelProfile, "id" | "kind" | "availability" | "ready">,
>(models: { profiles?: T[]; defaults?: DefaultModels }) {
  const profiles = (models.profiles || []).filter(
    (profile) => profile.ready !== false && profile.availability !== "parked",
  );
  const defaults: DefaultModels = {};
  for (const kind of mediaKinds) {
    const key = defaultKey(kind);
    const own = profiles.filter((profile) => profile.kind === kind);
    defaults[key] = (own.find((profile) => profile.id === models.defaults?.[key]) || own[0])?.id;
  }
  return { profiles, defaults };
}

/**
 * Each kind's default image and video profile for the account, on the side Studio's default model
 * runs (Settings › Where Work Runs): that default where the account may use it and it can run, else
 * that side's first on Radiance, else its first that can. A side with none that can run (no cloud
 * profile for the account, or local ones not installed or their workers Offline or Stopped) gives
 * way to the other, and `defaultNotes` says so; with neither, the deployment's default stays and
 * its jobs wait. A profile the person picks always wins over these. Video profiles carry Studio's
 * Video Length (`videoPreference`).
 */
export function withPreferredDefaults<
  T extends { profiles?: ModelProfile[]; defaults?: DefaultModels },
>(models: T) {
  const defaults = { ...models.defaults };
  const defaultNotes: Partial<Record<(typeof mediaKinds)[number], string>> = {};
  for (const kind of mediaKinds) {
    const key = defaultKey(kind);
    const wanted = process.env[mediaDefaultProfileKeys[kind]] || defaults[key];
    const cloudFirst = isCloudProfile(
      (models.profiles || []).find((profile) => profile.id === wanted) ?? { id: wanted },
    );
    const runnable = (models.profiles || []).filter(
      (profile) =>
        profile.kind === kind &&
        profile.ready !== false &&
        !["offline", "parked"].includes(profile.availability || ""),
    );
    const pick = (cloud: boolean) => {
      const side = runnable.filter((profile) => isCloudProfile(profile) === cloud);
      return (
        side.find((profile) => profile.id === wanted) ||
        side.find((profile) => profile.backend === "radiance") ||
        side[0]
      );
    };
    const preferred = pick(cloudFirst);
    const other = preferred ? undefined : pick(!cloudFirst);
    const selected = preferred || other;
    if (selected) defaults[key] = selected.id;
    if (other)
      defaultNotes[kind] = cloudFirst
        ? `No cloud ${kind} model is available, so this runs locally.`
        : `No local ${kind} model is running, so this runs in the cloud.`;
  }
  const { videoSeconds } = workDefaults();
  const profiles = videoSeconds
    ? models.profiles?.map((profile) =>
        profile.kind === "video" ? { ...profile, videoPreference: { videoSeconds } } : profile,
      )
    : models.profiles;
  return { ...models, ...(profiles && { profiles }), defaults, defaultNotes };
}

export function modelsForAccount<
  P extends ModelAccessFields,
  T extends { profiles?: P[]; loras?: unknown[] },
>(models: T & { profiles?: P[] }, req: AccountRequest) {
  if (!req.studioAccount) return models;
  const lorasOn = mayUseFeature(req.studioAccount, "loras");
  const allowed = lorasOn ? loraAllowed(req.studioAccount) : () => false;
  const applyLoraAccess = <P extends ModelAccessFields>(profile: P): P => {
    const own = lorasOn
      ? Array.isArray(profile.options?.loras)
        ? {
            ...profile,
            options: { ...profile.options, loras: profile.options.loras.filter(allowed) },
          }
        : profile
      : {
          ...profile,
          capabilities: { ...profile.capabilities, lora: false },
          options: { ...profile.options, loras: [] },
        };
    return profile.backendOptions?.length
      ? {
          ...own,
          backendOptions: profile.backendOptions.map((option) =>
            option.profile ? { ...option, profile: applyLoraAccess(option.profile) } : option,
          ),
        }
      : own;
  };
  const profiles = visibleGenerationProfiles(models.profiles || [], req.studioAccount).map(
    applyLoraAccess,
  );
  return {
    ...models,
    loras: lorasOn ? (models.loras || []).filter(allowed) : [],
    profiles,
  };
}

export function accountMayUseLoras(req: AccountRequest) {
  return !req.studioAccount || mayUseFeature(req.studioAccount, "loras");
}

/**
 * Which LoRA names an account may see and use: one the catalogue marks uncensored needs Uncensored
 * Models, as an uncensored profile does. Without an account (single-user mode) every LoRA is allowed.
 */
export function loraAllowed(access: Parameters<typeof mayUseFeature>[0]) {
  if (!access || mayUseFeature(access, "uncensoredModels")) return () => true;
  const hidden = uncensoredLoraNames();
  return (name: unknown) => typeof name !== "string" || !hidden.has(name);
}

// Every family's display name, from the catalogue that defines the family.
export const familyLabels = Object.fromEntries(
  Object.entries(families).map(([id, family]) => [id, family.label]),
);
