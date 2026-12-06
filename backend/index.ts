// First: the settings (.env), so every module below reads them.
import "./env.ts";
// Then: refuses to start on data migrate-runtime has not brought current.
import "./persistence/storage-check.ts";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import express, { type Request, type RequestHandler } from "express";
import sharp from "sharp";

import { comparisonMemberIds } from "../shared/compare.ts";
import {
  isCloudProfile,
  loraDefaultStrength,
  loraJob,
  loraName,
  loraStrengthRange,
  loraStrengthSpread,
} from "../shared/profiles.ts";
import { ownerIdForRequest, recordsForRequest } from "./account/account-ownership.ts";
import {
  accountRoles,
  mayUseFeature,
  mayUseGenerationProfile,
  promptWriter,
} from "./account/account-policy.ts";
import { accountPreferences } from "./account/account-preferences.ts";
import {
  accountAccessForId,
  gatewayAccountAccess,
  gatewayAdminTools,
  listAccounts,
  noteGatewayIdentity,
  verifyAccountMcpToken,
} from "./account/account-store.ts";
import {
  accountForRequest,
  multiUserEnabled,
  registerMultiUserAuthRoutes,
} from "./account/multi-user-auth.ts";
import { enforceMultiUserRequest } from "./account/multi-user-gate.ts";
import { registerPreferenceRoutes } from "./account/preference-routes.ts";
import { refusal as cardRefusal, listCharacters, registerCardRoutes } from "./characters/cards.ts";
import { registerCivitaiBrowseRoutes } from "./civitai/browse.ts";
import { registerPresetRoutes } from "./civitai/preset-routes.ts";
import { configuredBackends, setParkedCheck } from "./comfy/backends.ts";
import { comfy, comfyOn, optionsFor } from "./comfy/comfy.ts";
import { type RecoveryItem, createJobRecovery } from "./comfy/job-recovery.ts";
import { jobs, setTerminalJob } from "./comfy/jobs.ts";
import { registerComfyMediaRoutes } from "./comfy/media-routes.ts";
import { cancelPrompt } from "./comfy/queue.ts";
import { forgetComfyRun } from "./comfy/traces.ts";
import { createGenerationAdmission } from "./domain/admission.ts";
import { animatedSourceId, dreamVideoProfile } from "./domain/animate-profile.ts";
import { createCaptioner } from "./domain/captions.ts";
import { createChatNotes } from "./domain/chat-notes.ts";
import { type ComparisonRecord, registerCompareRoutes } from "./domain/compare.ts";
import { createDreamDigest } from "./domain/dream-digest.ts";
import { registerDreamRoutes } from "./domain/dream-routes.ts";
import { createDream } from "./domain/dream.ts";
import { type EnrichItem, createEnricher } from "./domain/enrich.ts";
import { defaultSides, dreamWorkSettings } from "./domain/generation-defaults.ts";
import { registerIdlePassRoutes } from "./domain/idle-work.ts";
import { createImageSearch, createImageVectors } from "./domain/image-search.ts";
import { createInbox } from "./domain/inbox.ts";
import { createIssues } from "./domain/issues.ts";
import { registerJobRoutes } from "./domain/job-routes.ts";
import { createProjects } from "./domain/projects.ts";
import { workerLoads } from "./domain/queue-eta.ts";
import { createReflection, registerReflectionRoutes } from "./domain/reflection.ts";
import { registerResultSetRoutes, setPrompts } from "./domain/result-sets.ts";
import { createReview } from "./domain/review.ts";
import { registerMaintenanceRoutes, registerQueueRoutes } from "./domain/routes.ts";
import { type OwnedJob, Store, queuePriority } from "./domain/store.ts";
import { createPromptSuggester } from "./domain/suggested-prompts.ts";
import {
  createNextStepWork,
  createSuggestions,
  hasResultMenus,
  registerSuggestionRoutes,
} from "./domain/suggestions.ts";
import {
  createTaste,
  itemValues,
  preferenceSignal,
  registerTasteRoutes,
  setPreferenceSignals,
  tasteLines,
  tasteSignal,
} from "./domain/taste.ts";
import { createTitler } from "./domain/titles.ts";
import { importedImageFile, outputFileSize } from "./gallery/files.ts";
import { registerGalleryImportRoute } from "./gallery/import.ts";
import { registerLinkImportRoute } from "./gallery/links.ts";
import { ingestRecords, noteIngested, removeComfyFiles } from "./gallery/media-store.ts";
import { startMediaWarmup } from "./gallery/media-warmup.ts";
import { failedQueueItem, listedRecord, makePendingItems } from "./gallery/records.ts";
import { registerRecreateRoute } from "./gallery/recreate.ts";
import {
  registerGalleryDeleteRoute,
  registerGalleryErrorRoutes,
  registerGalleryHistoryRoutes,
  registerGalleryReadRoutes,
} from "./gallery/routes.ts";
import {
  type GalleryRatingChange,
  checkGalleryMedia,
  checkListedGalleryMedia,
  cleanupGalleryState,
  countGalleryItems,
  deleteOwnedGalleryItems,
  eachGalleryItem,
  filterVisibleGallery,
  findGalleryItem,
  forgetGalleryItems,
  galleryChangeCount,
  galleryItem,
  galleryItems,
  galleryJobItems,
  galleryRevisionValue,
  hasGalleryItems,
  hasGalleryMedia,
  isGalleryHidden,
  onGalleryFilesDeleted,
  putGalleryItems,
  recordsFromComfyHistory,
  removeGalleryItems,
  resultNumbers,
  setGalleryRatings,
  unseenDreamItem,
  unseenDreamReadiness,
  updateGalleryJob,
  visibleForResultMetadata,
  visibleGallery,
  visibleGenerationItems,
} from "./gallery/store.ts";
import { registerVideoEditRoutes } from "./gallery/video-edits.ts";
import { fillVideoMetadata } from "./gallery/video-metadata.ts";
import { createGenerationQueue } from "./generation-queue.ts";
import {
  customImageBatchSize,
  loadCustomWorkflows,
  userWorkflowsDir,
} from "./generation/custom-workflows.ts";
import { createGenerationSubmission } from "./generation/generation-routes.ts";
import { composeWorkflowPrompt } from "./generation/graphs.ts";
import { filledNegative } from "./generation/validation.ts";
import { clientOf } from "./http/access.ts";
import { listenForAgentSignIn } from "./http/agent-sign-in.ts";
import { listensBeyondThisComputer } from "./http/client-trust.ts";
import { compressJson, serveApp } from "./http/http-assets.ts";
import { configuredPort } from "./http/listener.ts";
import { gatedPath, hostAllowed, requestGuard } from "./http/request-guard.ts";
import { adminRefusal, requireAdmin, routeErrors } from "./http/route-access.ts";
import { modelFileReferences, profileDefinitions } from "./library/file-users.ts";
import { importStore } from "./library/imports.ts";
import { registerLibraryRoutes } from "./library/routes.ts";
import { optionalLoraIssue, optionalLoraPolicyIssue } from "./lora/catalogue.ts";
import {
  catalogueLoraInfo,
  familiesFromMetadata,
  loraCatalogue,
  loraInfos,
  uncensoredLoraNames,
} from "./lora/info.ts";
import { withLoraTriggers } from "./lora/prompts.ts";
import { registerLoraRoutes } from "./lora/routes.ts";
import { loadLoraLibrary } from "./lora/stacks.ts";
import { registerMcpRoutes } from "./mcp/mcp.ts";
import { registerChatChoiceRoutes } from "./mcp/project.ts";
import { createMcpDomainRequest, resolveSignedMcpResult } from "./mcp/studio-requests.ts";
import {
  createModelCatalogue,
  dreamCatalogue,
  modelsForAccount,
  withPreferredDefaults,
} from "./model/catalogue.ts";
import { registerModelDownloadRoutes } from "./model/download-routes.ts";
import { hfFetch } from "./model/hf-access.ts";
import { buildProfile, offlineModelResult, profileModelFiles } from "./model/models.ts";
import { registerModelRoutes } from "./model/routes.ts";
import {
  dedicatedModelLibrary,
  installedWorkerFiles,
  refreshWorkerModels,
} from "./model/worker-models.ts";
import { appVersion, dataDir, projectRoot } from "./persistence/data-dir.ts";
import { galleryKey } from "./persistence/gallery-rows.ts";
import { mcpOwnership } from "./persistence/mcp-ownership.ts";
import { isMediaUrl, mediaFile, mediaParams } from "./persistence/media-paths.ts";
import { registerMigrationRoutes } from "./persistence/runtime-migrations.ts";
import {
  ownerDocumentName,
  readRuntimeDocument,
  runtimeDatabase,
  runtimeTransaction,
  writeRuntimeDocument,
} from "./persistence/runtime.ts";
import { registerProfileEditorRoutes, repointProfiles } from "./profile/editor.ts";
import { draftCheckpointProfile } from "./profile/import-draft.ts";
import { registerProfileRoutes } from "./profile/routes.ts";
import { seedSamples } from "./profile/seed.ts";
import { guideStore, profileStore } from "./profile/store.ts";
import { flushWorkflowPreferences } from "./profile/workflow-catalogue.ts";
import { registerWorkflowRoutes } from "./profile/workflow-routes.ts";
import { createAssistantContext } from "./prompting/assistant-context.ts";
import {
  describeExternalImage,
  promptAssistantOff,
  registerAssistantRoutes,
} from "./prompting/assistant-routes.ts";
import { isTargeted, matchVideoLoras } from "./prompting/assistant.ts";
import { registerPromptHistoryRoutes } from "./prompting/prompt-history-routes.ts";
import { createPromptStage } from "./prompting/prompt-stage.ts";
import { promptStyleStore } from "./prompting/prompt-styles.ts";
import { configuredCliProxy } from "./providers/cliproxy.ts";
import { cloudHeld, configuredCloudUsage } from "./providers/cloud-usage.ts";
import { studioCloudProfiles } from "./providers/profiles.ts";
import { drainRadianceImages } from "./providers/radiance-jobs.ts";
import { createSiglip, siglipVersion } from "./providers/siglip.ts";
import { registerReferenceRoutes } from "./reference/reference-routes.ts";
import {
  bytesForReferenceAccount,
  galleryStill,
  referenceAssetForAccount,
  smallImage,
} from "./reference/references.ts";
import { loadRuntime, registerRuntimeStatus } from "./runtime/bootstrap.ts";
import { servesText } from "./runtime/controller.ts";
import { logEvent, logWarning } from "./runtime/crash-log.ts";
import { registerDeploymentRoutes } from "./runtime/deployment-routes.ts";
import {
  dreamLimits,
  dreamOverrides,
  dreamTimingMinutes,
  flagEnabled,
} from "./runtime/deployment-settings.ts";
import { routeLabel, track, tracked, watchEventLoop } from "./runtime/event-loop.ts";
import { createLocalText, createServicesObserver, parkedWorkers } from "./runtime/services.ts";
import { installShutdown } from "./runtime/shutdown.ts";
import { registerStatusRoutes } from "./runtime/status-routes.ts";
import {
  createUsageStatistics,
  registerUsageStatisticsRoutes,
} from "./runtime/usage-statistics.ts";
import {
  defaultWorker,
  defaultWorkerId,
  isRadianceWorker,
  listWorkers,
  modelLibraryWorker,
  noWorkerMessage,
  useWorkloadWorkers,
  workerById,
} from "./runtime/workers.ts";
import { registerUpscaleRoutes } from "./upscale/routes.ts";

let drainServer = async () => {};
installShutdown({ drain: () => drainServer() });

watchEventLoop();
let requestsInFlight = 0;
const foregroundBusy = () => requestsInFlight > 0;
// libvips' operation cache keeps recent images for reuse Studio's one-off resizes never get.
sharp.cache(false);
const app = express();
const stopping = new AbortController();
// Routes match exactly as written. Express otherwise matches /API/… to /api/… while every gate
// checks the lowercase prefix, so a capitalised path would reach handlers ungated.
app.set("case sensitive routing", true);
app.use((req, res, next) => {
  // Retry-After tells the page this request went unhandled, so it may send it again (api.ts).
  if (stopping.signal.aborted)
    return res
      .status(503)
      .set({ Connection: "close", "Retry-After": "1" })
      .json({ error: "Studio is stopping." });
  const done = track(() => routeLabel(req.method, req.originalUrl));
  const foreground =
    req.path.startsWith("/api/") && !["/api/ready", "/api/ping"].includes(req.path);
  if (foreground) requestsInFlight += 1;
  res.once("close", () => {
    done();
    if (foreground) requestsInFlight -= 1;
  });
  // Defaults a route may tighten (result links send no referrer and allow no framing).
  res.set({
    "Content-Security-Policy": "frame-ancestors 'self'",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Content-Type-Options": "nosniff",
  });
  next();
});
// Before anything reads a body: other websites and rebound hostnames stop here (request-guard.ts).
const host = process.env.HOST || "127.0.0.1";
const networkListening = listensBeyondThisComputer(host);
let boundPort = configuredPort;
app.use(requestGuard({ network: networkListening }));
// Once per start and safe to repeat: the samples seed an empty data folder, then the catalogue
// takes in the model manifest (profile/seed.ts, library/catalogue.ts).
for (const [name, migrate] of [
  ["seed", () => seedSamples({ dataDir, workflowsDir: userWorkflowsDir, store: profileStore() })],
  ["catalogue", () => loraCatalogue().migrate()],
] as const) {
  try {
    migrate();
  } catch (error) {
    logWarning(
      `The ${name} start-up step failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
// GPU deployments Studio scales (runtime/bootstrap.ts); the control MCP tools and Settings › Workers drive it.
const runtime = await loadRuntime(process.env, {
  dataDir,
  onWorkloadsChanged: useWorkloadWorkers,
  textModels: async () => assistantEngine?.listModelDetails() ?? [],
  mediaModels: async () => {
    const listed =
      (await mediaModels(false, { wait: false }).catch(() => null))?.models?.profiles ?? [];
    return listed.flatMap((profile) => {
      if (profile.kind !== "image" && profile.kind !== "video") return [];
      const option = profile.backendOptions?.find((item) => item.id === "radiance")?.profile;
      const source = option ?? (profile.backend === "radiance" ? profile : null);
      const radianceModel = String(source?.model || source?.defaults?.model || "");
      if (!source || !radianceModel) return [];
      const defaults = source.defaults ?? {};
      return [
        {
          id: profile.id,
          label: profile.displayName || profile.label || profile.id,
          kind: profile.kind,
          radianceModel,
          ...(typeof defaults.width === "number" ? { width: defaults.width } : {}),
          ...(typeof defaults.height === "number" ? { height: defaults.height } : {}),
          ...(typeof defaults.steps === "number" ? { steps: defaults.steps } : {}),
          ...(typeof defaults.frames === "number" ? { frames: defaults.frames } : {}),
          ...(typeof defaults.fps === "number" ? { fps: defaults.fps } : {}),
          ...(typeof defaults.duration === "number" ? { duration: defaults.duration } : {}),
          ...(typeof defaults.cfg === "number" ? { cfg: defaults.cfg } : {}),
        },
      ];
    });
  },
});
if (runtime) {
  setParkedCheck(async (id) => (await parkedWorkers(runtime.controller, listWorkers())).has(id));
}
// The local text route while a workload serving text runs; without a runtime, text takes the cloud route.
const localText = runtime ? createLocalText({ controller: runtime.controller }) : undefined;
// Grok's weekly usage, for Status; near its limit Dream and chats run new work locally.
const cloudUsage = configuredCloudUsage();
const cloudLocalOnly = async () => cloudHeld(await cloudUsage?.());
const mcp = registerMcpRoutes(app, {
  dataDir,
  runtime: runtime?.controller,
  workerStatus: async () =>
    (
      await observeServices({
        allowed: [],
        administrator: true,
        loads: workerLoads(generationQueue),
      })
    ).workers ?? [],
  gatewayAdminTools,
  baseUrl: () => `http://127.0.0.1:${boundPort}`,
  allowedHost: (req) => hostAllowed(req.headers.host, { network: networkListening }),
  accountMode: multiUserEnabled,
  authenticateAccountToken: verifyAccountMcpToken,
  authenticateGatewayIdentity: gatewayAccountAccess,
  noteGatewayIdentity,
  resolveSignedResult: resolveSignedMcpResult,
  domainRequest: (...args) => mcpDomainRequest(...args),
  cloudVideoFailures: (since) =>
    store
      .failedJobs("provider:cliproxyapi:", new Date(since).toISOString())
      .filter((job) => job.input.kind === "video")
      .map((job) => ({ reason: job.reason, at: Date.parse(job.updatedAt) })),
  cloudHeld: cloudLocalOnly,
  chatTaste: (ownerId) => tasteLines(taste.area(ownerId, "chats")),
  accountPreferences,
});
function activeAccount(ownerId: string) {
  const account = accountAccessForId(ownerId);
  return account?.authenticated ? account : null;
}

const cloudProvider = configuredCliProxy();
const directCloud =
  cloudProvider &&
  studioCloudProfiles({
    provider: cloudProvider,
    workflows: loadCustomWorkflows,
    buildProfile,
    accountForOwner: activeAccount,
    mayUseProfile: mayUseGenerationProfile,
    composePrompt: composeWorkflowPrompt,
    reference: async (account, id) =>
      (await bytesForReferenceAccount(account || undefined, id)).buffer,
  });
// Gallery pages and model lists travel compressed to phones and tablets; this computer skips the work.
app.use(compressJson({ skip: (req) => clientOf(req).thisComputer }));
const store = new Store(runtimeDatabase(dataDir), (job) => dream.ceilingError(job));
// The media catalogue across every worker, and each worker's ComfyUI context (model/catalogue.ts).
const catalogue = createModelCatalogue({ store, runtime, directCloud });
const {
  catalogueModels,
  comfyDownMessage,
  installedLoras,
  libraryInventory,
  loadComfyContext,
  mediaModels,
  unavailableModels,
} = catalogue;

const recoverRunningJobs = createJobRecovery({
  backends: configuredBackends,
  finishJob: (id, patch) => {
    setTerminalJob(id, patch);
  },
  gallery: {
    // Every pending tile, but failed and cancelled ones only from the last day: older runs are past
    // the 500 entries of worker history recovery reads, and re-reading them every pass adds up.
    tiles: () =>
      galleryItems({
        status: ["pending", "failed", "cancelled"],
        since: Date.now() - 86_400_000,
      }).filter((item) => {
        const worker = item.settings?.comfyBackend;
        return (
          !item.url &&
          !isRadianceWorker(workerById(typeof worker === "string" ? worker : undefined))
        );
      }),
    job: (id) => galleryItems({ jobId: id }),
    save: putGalleryItems,
    replace: (id, outputs) => {
      forgetGalleryItems(galleryItems({ jobId: id }).filter((item) => !item.url));
      putGalleryItems(
        outputs.filter(
          (item) => !item.url || !hasGalleryItems({ named: [item.url], status: "done" }),
        ),
      );
    },
  },
  jobs,
  recordsFromHistory: recordsFromComfyHistory,
  request: comfy,
  // Dream's pool included: an orphaned Dream job otherwise runs forever, holding its worker.
  visible: (items) => items.filter(hasGalleryMedia),
  cancel: (backend, promptId) => cancelPrompt(promptId, comfyOn(backend)),
  ingest: (backend, records, promptId) =>
    ingestRecoveredRecords(backend, records, promptId ? [promptId] : []),
});

/**
 * Recovered ComfyUI outputs move into Studio media and
 * leave ComfyUI. ComfyUI's copies go only after the caller has put the records
 * in the gallery and it is on disk.
 */
async function ingestRecoveredRecords(
  backend: string,
  records: RecoveryItem[],
  promptIds: string[] = [],
) {
  if (!records.length) return records;
  const moved = await ingestRecords(backend, records);
  // A history record carries the size asked for; the saved file's own size is what the run drew.
  moved.records = await Promise.all(
    moved.records.map(async (record) => {
      const params = mediaParams(record.url);
      const file = params && mediaFile(params.filename, params.subfolder);
      const size = file ? await outputFileSize(file, record.type) : null;
      return size?.width ? { ...record, width: size.width, height: size.height } : record;
    }),
  );
  if (moved.comfyFiles.length) {
    const ids = [
      ...new Set([
        ...promptIds,
        ...records.map((item) => item.promptId).filter((id): id is string => Boolean(id)),
      ]),
    ];
    setTimeout(
      () =>
        (async () => {
          // Nothing that did not make it into the gallery loses its ComfyUI copy.
          if (
            !moved.records.every(
              (record) =>
                !record.url || !isMediaUrl(record.url) || hasGalleryItems({ named: [record.url] }),
            )
          )
            return;
          noteIngested(records.map((item) => item.jobId));
          await removeComfyFiles(backend, moved.comfyFiles);
          if (ids.length) await forgetComfyRun(backend, { promptIds: ids }).catch(() => false);
        })().catch(() => null),
      0,
    );
  }
  return moved.records;
}

async function recoverGalleryFromHistory() {
  // Recovery follows only jobs already recorded in this runtime's gallery.
  await recoverRunningJobs();
  cleanupGalleryState(store);
}

/**
 * The gate for everyone else. Account mode needs an account; single-user mode
 * answers only this computer (a proxy always counts as someone else).
 */
const requireSignedIn: RequestHandler = (req, res, next) => {
  if (!gatedPath(req.path)) return next();
  if (multiUserEnabled) return enforceMultiUserRequest(req, res, next, { accountForRequest });
  if (clientOf(req).thisComputer) return next();
  res.status(403).json({
    reason: "this-computer",
    error:
      "Only this computer can open this single-user Studio. Use account mode (STUDIO_MULTI_USER=1) for other devices.",
  });
};

app.use(requireSignedIn);
// Bodies are read only once the gate lets a request through.
app.use(express.json({ limit: "25mb" }));
const runtimeRequester = (req: Request & NonNullable<Parameters<typeof ownerIdForRequest>[0]>) => {
  const owner = ownerIdForRequest(req);
  return owner ? `account:${owner}` : "local";
};
registerRuntimeStatus(
  app,
  runtime,
  (req, res, next) => {
    if (requireAdmin(req, res)) next();
  },
  runtimeRequester,
);
const observeServices = createServicesObserver({
  workers: listWorkers,
  controller: runtime?.controller,
});
// Grantable profiles come from the same discovery as /api/models, across image and video backends.
// Cloud profiles are granted by the Cloud Models feature, so they are listed apart. Their IDs don't
// wait on a worker's node list, which takes seconds after a restart.
const discoveredProfiles = async () => {
  const models = await mediaModels(false, { wait: false })
    .then((result) => result.models)
    .catch(() => offlineModelResult());
  return models.profiles || [];
};
registerMultiUserAuthRoutes(app, {
  availableProfiles: async () =>
    (await discoveredProfiles())
      .filter((profile) => !isCloudProfile(profile))
      .map((profile) => profile.id),
  cloudProfiles: async () =>
    (await discoveredProfiles()).filter(isCloudProfile).map((profile) => profile.id),
});

registerModelRoutes(app, { catalogue });

registerModelDownloadRoutes(app, { loadComfyContext });
const presetRoutes = registerPresetRoutes(app, { models: catalogueModels });
// The Library (library/routes.ts): imports, their records and grades, and what is installed with its provenance.
const unique = (...lists: unknown[][]) => [
  ...new Set(
    lists.flat().filter((name): name is string => typeof name === "string" && Boolean(name)),
  ),
];
/** The model files a ComfyUI node list offers, by folder. */
const installedFiles = (info: Parameters<typeof optionsFor>[0]) => ({
  loras: optionsFor<string>(info, "LoraLoader", "lora_name"),
  checkpoints: optionsFor<string>(info, "CheckpointLoaderSimple", "ckpt_name"),
  diffusion_models: unique(
    optionsFor<string>(info, "UNETLoader", "unet_name"),
    optionsFor<string>(info, "UnetLoaderGGUF", "unet_name"),
  ),
  text_encoders: unique(
    optionsFor<string>(info, "CLIPLoader", "clip_name"),
    optionsFor<string>(info, "CLIPLoaderGGUF", "clip_name"),
  ),
  vae: optionsFor<string>(info, "VAELoader", "vae_name"),
  clip_vision: optionsFor<string>(info, "CLIPVisionLoader", "clip_name"),
  SEEDVR2: unique(
    optionsFor<string>(info, "SeedVR2LoadDiTModel", "model"),
    optionsFor<string>(info, "SeedVR2LoadVAEModel", "model"),
  ),
  ultralytics_bbox: optionsFor<string>(info, "UltralyticsDetectorProvider", "model_name")
    .filter((name) => name.startsWith("bbox/"))
    .map((name) => name.slice("bbox/".length)),
});
// The model library's last known files, refreshed in the background when unavailable.
const latestInstalled = async () => {
  if (dedicatedModelLibrary()) {
    const inventory = await refreshWorkerModels({ signal: AbortSignal.timeout(5000) }).catch(
      () => null,
    );
    if (inventory) return { files: installedWorkerFiles(inventory), current: true };
  }
  const { info, current } = libraryInventory({ refresh: true });
  if (!info)
    throw new Error(
      modelLibraryWorker()
        ? "Installed files are unknown until the model library's worker first answers."
        : noWorkerMessage("models"),
    );
  return { files: installedFiles(info), current };
};
const libraryRoutes = registerLibraryRoutes(app, {
  presets: presetRoutes,
  catalogue: loraCatalogue,
  draftProfile: (record, options) =>
    draftCheckpointProfile(record, options, {
      engine: assistantEngine,
      info: () => profileObjectInfo("image"),
    }),
  families: (baseModel) => familiesFromMetadata({ base_model: String(baseModel || "") }),
  loraInfo: (names, options) => loraInfos(defaultWorkerId(), names, options),
  installed: async () =>
    dedicatedModelLibrary()
      ? installedWorkerFiles(await refreshWorkerModels())
      : installedFiles((await loadComfyContext(defaultWorkerId())).info),
  latestInstalled,
  // Lookup says which ready profiles a link's base model fits.
  readyProfiles: async () =>
    ((await catalogueModels()).profiles || []).filter(
      (profile) =>
        profile.ready !== false || profile.backendOptions?.some((option) => option.ready),
    ),
  profiles: async () =>
    ((await catalogueModels()).profiles || []).map((profile) => ({
      id: profile.id,
      label: profile.displayName || profile.label || profile.id,
      kind: profile.kind,
      family: profile.family || "",
      familyName: profile.familyName || "",
      model: String(profile.defaults?.model || profile.model || ""),
      modelFiles: profileModelFiles(profile),
    })),
  familiesOf: (name) => familiesFromMetadata({ base_model: String(name || "") }),
  gguf: async () => Boolean((await loadComfyContext(defaultWorkerId())).info?.UnetLoaderGGUF),
  // The assistant registers below; the Library asks for it only when describing an image.
  assistant: () => assistantEngine,
  repoint: async (from, to) => repointProfiles(from.file, to.file),
  references: (model, options) => modelFileReferences(model, catalogueModels, options),
  profileDefinitions,
});

// The node lists a profile's graphs are checked against: a ComfyUI worker's, with Radiance's nodes.
const profileObjectInfo = async (kind?: string) => {
  const capability = kind === "video" ? "video" : "image";
  const radiance = listWorkers().find(
    (worker) => isRadianceWorker(worker) && worker.capabilities.includes(capability),
  );
  const library = defaultWorker();
  const [info, radianceInfo] = await Promise.all([
    loadComfyContext(library?.id || "").then(
      (context) => context.info,
      (error) => {
        const saved = library && store.workerModels(library.id, library.url)?.info;
        if (!saved && !radiance) throw error;
        return saved;
      },
    ),
    radiance &&
      loadComfyContext(radiance.id).then(
        (context) => context.info,
        () => null,
      ),
  ]);
  return { ...info, ...radianceInfo };
};
registerWorkflowRoutes(app, { catalogueModels, loadComfyContext, profileObjectInfo });
registerProfileEditorRoutes(app, {
  objectInfo: profileObjectInfo,
  accountName: (account) => account?.userId || "",
});
const radianceWorkload = () =>
  runtime?.controller.workloads.find((item) => item.backend === "radiance");
// Library › Profiles: versions, revert, approve, guides and the export bundle (profile/routes.ts).
registerProfileRoutes(app, {
  profiles: () => profileStore(),
  guides: () => guideStore(),
  promptStyles: () => promptStyleStore(),
  objectInfo: profileObjectInfo,
  accountName: (account) => account?.userId || "",
  accountLabel: (id) => listAccounts().find((account) => account.id === id)?.username,
  dualGpu: () => (radianceWorkload()?.gpus ?? 0) >= 2,
  // Radiance reads a converted model's entry (studio_worker/convert.py) when its pod starts, so a
  // running one restarts; a stopped one reads it when it next starts.
  onConverted: async (by) => {
    const workload = radianceWorkload();
    if (runtime && workload)
      await runtime.controller
        .restart(workload.id, `${by || "Studio"}: serving a converted model`)
        .catch(() => null);
  },
  exportOptions: () => ({
    dataDir,
    workflowsDir: userWorkflowsDir,
    manifestFile: loraCatalogue().manifestFile?.() || "",
    studioVersion: appVersion,
  }),
});

// The prompt assistant (assistant-routes.ts): account-scoped, behind the Prompt Assistant feature,
// reading what an account may use (assistant-context.ts).
const assistant = createAssistantContext({ catalogueModels, installedLoras });
// The gateway lists only running models; those of stopped workloads serving text are choices too.
const workloadModels = () =>
  (runtime?.controller.workloads || []).flatMap((item) =>
    servesText(item) && item.model ? [item.model] : [],
  );
const assistantEngine = registerAssistantRoutes(app, {
  localText,
  shutdown: stopping.signal,
  workloadModels,
  frame: (req, id) => assistant.image(req.studioAccount, id),
  caption: (req, id) => assistant.caption(req.studioAccount, id),
  sourceResult: (account, id) => resultItem(ownerIdForRequest({ studioAccount: account }), id),
  profiles: assistant.profiles,
  guide: assistant.guide,
  loras: assistant.loras,
  liked: assistant.liked,
  taste: (req) => taste.area(ownerIdForRequest(req), "writing"),
});

const readComparisons = () =>
  (readRuntimeDocument(dataDir, "comparisons") as ComparisonRecord[] | undefined) ?? [];
let comparisonMembership: Map<string, ReturnType<typeof comparisonMemberIds>> | undefined;
registerGalleryReadRoutes(app, {
  comparisonMembers(ownerId) {
    comparisonMembership ??= new Map(
      [...Map.groupBy(readComparisons(), (record) => record.ownerId)].map(([owner, records]) => [
        owner,
        comparisonMemberIds(records),
      ]),
    );
    return comparisonMembership.get(ownerId);
  },
  store,
  near: (text) => imageSearch.near(text),
  similar: (item, strictness) => imageSearch.similar(item, strictness),
  resultLink: mcp.resultLink,
});

registerLoraRoutes(app, { installedLoras });

// Taste profiles (domain/taste.ts) learn from likes and dislikes, compare votes and iterations on a result.
// A gone or disabled account's prompts never reach the text model.
const tasteWriter = (ownerId?: string) =>
  ownerId && !accountAccessForId(ownerId)?.authenticated ? null : assistantEngine;
/** What the owner's text work may use (account-policy.ts `promptWriter`). */
const textWriter = (ownerId = "") =>
  promptWriter(ownerId ? accountAccessForId(ownerId) : undefined);
// Text takes the cloud route whenever no local text worker runs (assistant.ts), so a configured
// gateway is always reachable; a stopped or parked local worker never makes text unavailable.
const textOnline = async () => Boolean(assistantEngine);
const taste = createTaste({
  dataDir,
  areas: (ownerId) => accountPreferences(ownerId).tasteAreas,
  writer: tasteWriter,
  promptWriter: textWriter,
  online: textOnline,
  updates: () => flagEnabled("STUDIO_TASTE_UPDATES"),
  galleryLikes: (ownerId, query) =>
    galleryItems({ ownerId, rating: "liked", status: "done", notDream: true, ...query }),
});
/**
 * Hears which of an account's items were rated, by hand or by animating a photo: each with its
 * new `rating` and the one it had (`was`). A dislike with an `issue` came from Report Issue.
 */
const itemsRated = (
  ownerId: string,
  items: GalleryRatingChange[],
  issue = "",
  strict = false,
  teach = true,
) => {
  dream.rated(ownerId, items);
  if (!teach) return;
  const contributes = dream.tasteFilter(ownerId);
  const ratings = items.filter(contributes);
  const liked = ratings.filter((item) => item.rating === "liked");
  const undone = { liked: "unlike", disliked: "undislike" } as const;
  const done = { liked: "like", disliked: issue ? "report" : "dislike" } as const;
  taste.record(
    ownerId,
    [
      ...ratings.flatMap((item) =>
        [item.was && undone[item.was], item.rating && done[item.rating]].flatMap((kind) =>
          kind
            ? [
                {
                  ...tasteSignal(kind, item.jobId, itemValues(item)),
                  ...(kind === "report" && { issue }),
                },
              ]
            : [],
        ),
      ),
      ...setPreferenceSignals(
        liked,
        [...new Set(liked.map((item) => item.resultSet?.id).filter(Boolean))].flatMap((setId) =>
          galleryItems({ ownerId, setId }).filter(contributes),
        ),
        itemValues,
      ),
    ],
    strict,
  );
};
// Animating someone's own finished image likes it, whatever its rating was.
const likeAnimated = (job: OwnedJob) => {
  const id = animatedSourceId(job);
  const source = id ? galleryItem(id, job.ownerId) : undefined;
  if (source?.type === "image" && source.status === "done" && source.rating !== "liked")
    itemsRated(job.ownerId, setGalleryRatings([source.id], "liked", job.ownerId));
};
// A manual or chat iteration teaches taste.
const jobAdmitted = (job: OwnedJob) => {
  if (job.priority !== queuePriority.dream && (job.parentJobId || job.parentItemId))
    taste.record(job.ownerId, [tasteSignal("iterate", job.id, job.input)]);
  if (job.priority !== queuePriority.dream && job.input.kind === "video") likeAnimated(job);
  captioner.interrupt();
  selfReview.interrupt();
  imageSearch.interrupt();
  titler.interrupt();
  suggester.interrupt();
  nextSteps.interrupt();
};
registerGalleryHistoryRoutes(app, {
  rated: (req, items, issue) => itemsRated(ownerIdForRequest(req), items, issue),
});

registerPreferenceRoutes(app);
const usageStatistics = createUsageStatistics(runtimeDatabase(dataDir));
usageStatistics.prune();
setInterval(() => {
  try {
    usageStatistics.prune();
  } catch (error) {
    logWarning(
      `Couldn't prune expired usage statistics: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}, 60 * 60_000).unref();
registerUsageStatisticsRoutes(app, usageStatistics);
registerPromptHistoryRoutes(app);

// An upload is searchable at once, like a finished generation.
registerReferenceRoutes(app, { uploaded: (item) => void imageSearch.completed([item]) });
registerCardRoutes(app);
registerVideoEditRoutes(app, { store });
registerRecreateRoute(app, { store, describe: describeNow });
registerGalleryImportRoute(app, { uploaded: (item) => void imageSearch.completed([item]) });
const describeImage = (
  account: Parameters<typeof describeExternalImage>[1],
  image: Parameters<typeof describeExternalImage>[2],
) => describeExternalImage(assistantEngine, account, image);
registerCivitaiBrowseRoutes(app, {
  catalogue: () => loraCatalogue().entries({ throttleMs: 5000 }),
  describeImage,
  installed: async () => (await latestInstalled()).files,
});
registerLinkImportRoute(app, {
  describeImage,
  importLink: libraryRoutes.importLink,
  uploaded: (item) => void imageSearch.completed([item]),
});

registerDeploymentRoutes(app, { assistantEngine, mediaModels, unavailableModels, workloadModels });

const generationRoutes = createGenerationSubmission({
  controller: runtime?.controller,
  store,
  loadComfyContext,
  mediaModels,
  comfyDownMessage,
  prompting: assistant.guide,
});

const resultItem = (ownerId: string, id: string) => {
  const item = galleryItem(id, ownerId);
  return item && !isGalleryHidden(item) ? item : undefined;
};

// The queue's writing stage (prompt-stage.ts): prompts the assistant writes for a generation.
const promptStage = createPromptStage({
  engine: assistantEngine,
  account: (ownerId) => {
    return ownerId ? activeAccount(ownerId) : undefined;
  },
  profiles: (account) => assistant.profiles({ studioAccount: account }),
  guide: assistant.guide,
  dream: () => dream,
  frame: assistant.image,
  caption: assistant.caption,
  setPrompts: (job) => setPrompts(store, job, resultItem),
  resultItem,
  taste: (ownerId) => taste.area(ownerId, "writing"),
});
// The generation queue (generation-queue.ts): local workers, the direct cloud and upscales.
const queueRuntime = createGenerationQueue({
  assistantEngine,
  catalogue,
  ...(cloudProvider && directCloud
    ? { cloudProvider, directCloud }
    : { cloudProvider: undefined, directCloud: undefined }),
  completed: (items) => {
    void enrichCompleted(items);
    void imageSearch.completed(items);
    if (items.some((item) => item.dream)) dream.wake();
  },
  dream: () => dream,
  dreamImageSwitchMinutes: () => dreamTimingMinutes("imageSwitchMinutes"),
  generationRoutes,
  promptStage,
  recoverRunningJobs,
  runtime,
  store,
});
const { dreamResource, generationQueue, queueResourceFor, validateGenerationInput } = queueRuntime;
registerStatusRoutes(app, {
  cloudUsage,
  controller: runtime?.controller,
  observeServices,
  queue: generationQueue,
});
const admitGeneration = createGenerationAdmission({
  store,
  queue: generationQueue,
  resourceFor: queueResourceFor,
  dreamResource,
  // Numbered as queued, so a chat names a result before it starts.
  pendingItems: (id, input) => resultNumbers.numbered(makePendingItems(id, input)),
  revision: galleryRevisionValue,
  validate: validateGenerationInput,
  imageBatchSize: (input) => (input.kind === "image" ? customImageBatchSize(input) : undefined),
  admitted: jobAdmitted,
});
app.post("/api/generate", async (req, res) => {
  const result = await admitGeneration(
    req.body || {},
    multiUserEnabled ? (accountForRequest(req) ?? undefined) : undefined,
  );
  res.status(result.status).json(result.payload);
});
const ownsItem = (ownerId: string, id: string) => {
  const item = galleryItem(id);
  return Boolean(item && (item.ownerId || "") === ownerId && !isGalleryHidden(item));
};
registerQueueRoutes(app, {
  store,
  queue: generationQueue,
  admit: admitGeneration,
  workerName: (resource) =>
    resource.startsWith("worker:") ? workerById(resource.slice("worker:".length))?.name : undefined,
  media: (ownerId, jobIds) =>
    galleryItems({ ownerId, jobIds })
      .filter((item) => !isGalleryHidden(item))
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map(listedRecord),
  hasMedia: hasGalleryMedia,
  failedItem: failedQueueItem,
  ownsItem,
  removeRetryTiles: (ownerId, jobIds) =>
    removeGalleryItems(galleryItems({ ownerId, jobIds, status: "failed" }, { ordered: false })),
});
registerMaintenanceRoutes(app, { store, queue: generationQueue, adminRefusal });
registerResultSetRoutes(app, {
  store,
  admit: admitGeneration,
  item: resultItem,
  defaultImageProfile: async (_ownerId, account) => {
    const { models } = await mediaModels(false);
    const { profiles, defaults } = withPreferredDefaults(
      modelsForAccount(models, { studioAccount: account }),
    );
    return profiles.find(
      (profile) => profile.kind === "image" && profile.id === defaults.imageModel,
    );
  },
});
registerMigrationRoutes(app, {
  dataDir,
  adminRefusal,
});
type CompareRatings = ReturnType<
  NonNullable<Parameters<typeof registerCompareRoutes>[1]["ratings"]>
>;
const comparisonRatings = (name: string) =>
  (readRuntimeDocument(dataDir, name) as CompareRatings | undefined) ?? {};
registerCompareRoutes(app, {
  store,
  admit: admitGeneration,
  validate: validateGenerationInput,
  profile: async (profileId, account) => {
    const { models } = await mediaModels(false);
    return modelsForAccount(models, { studioAccount: account ?? undefined }).profiles.find(
      ({ id }) => id === profileId,
    );
  },
  cancel: (ownerId, jobId) => generationQueue.cancel(ownerId, jobId),
  read: readComparisons,
  write(records) {
    writeRuntimeDocument(dataDir, "comparisons", records);
    comparisonMembership = undefined;
  },
  ratings: (ownerId) => comparisonRatings(ownerDocumentName("comparison-ratings", ownerId)),
  rate: (ownerId, id, rating) =>
    runtimeTransaction(dataDir, () => {
      const name = ownerDocumentName("comparison-ratings", ownerId);
      const ratings = comparisonRatings(name);
      if (rating === null) delete ratings[id];
      else ratings[id] = rating;
      writeRuntimeDocument(dataDir, name, ratings);
    }),
  gallery: (req, { jobIds = [], itemIds = [], unseenSourceId }) => {
    // A dislike hides a variant from the gallery but not from its comparison.
    const items = visibleGallery({ jobIds }, { disliked: true }).concat(
      visibleGallery({ ids: itemIds }, { disliked: true }).filter(
        (item) => !item.jobId || !jobIds.includes(item.jobId),
      ),
    );
    if (unseenSourceId) {
      const source = unseenDreamItem(ownerIdForRequest(req), unseenSourceId);
      if (source) items.push(source);
    }
    return recordsForRequest(items, req);
  },
  dreamSides: (req, limit) => {
    // A pair has at most three sides; one cut off by the read is left out.
    const max = limit && limit * 3;
    const sides = galleryItems({
      ownerId: ownerIdForRequest(req),
      dreamState: ["kept", "discarded"],
      dreamPair: true,
      limit: max,
    });
    const cut = sides.length === max && sides.at(-1)?.dream?.pair?.id;
    return sides.filter((item) => hasGalleryMedia(item) && item.dream?.pair?.id !== cut);
  },
  pendingItems: makePendingItems,
  numbered: (items) => resultNumbers.numbered(items),
  voted: (ownerId, image, others, projectId) => {
    const contributes = dream.tasteFilter(ownerId, projectId);
    if (!contributes(image) || !others.every(contributes)) return;
    const winner = { jobId: image.jobId, values: itemValues(image) };
    taste.record(ownerId, [
      tasteSignal("compare", image.jobId, winner.values),
      ...others.map((item) =>
        preferenceSignal(winner, { jobId: item.jobId, values: itemValues(item) }),
      ),
    ]);
  },
  // A pick proposes the project's new styles in Dream's Inbox; nothing changes until accepted.
  picked: ({ ownerId, projectId, axis }, choice, by) =>
    projectId && axis ? inbox.picked(ownerId, projectId, axis, choice, by) : null,
});
registerTasteRoutes(app, { taste, adminRefusal });
registerChatChoiceRoutes(app, { dataDir });
const mcpRecords = mcpOwnership(runtimeDatabase(dataDir));
// Recurring issues (domain/issues.ts) propose rules in Dream's Inbox.
const issues = createIssues({
  dataDir,
  taste,
  recent: (ownerId, since) =>
    galleryItems({ ownerId, type: "image", status: "done", since, limit: 400 }),
  request: (jobId) => (jobId ? String(mcpRecords.prompt(jobId)?.request || "") : ""),
  writer: tasteWriter,
  promptWriter: textWriter,
  updates: () => flagEnabled("STUDIO_TASTE_UPDATES"),
});
// Image Search is built further down; requests reach it only once Studio has started.
registerReflectionRoutes(app, {
  reflection: createReflection({
    gallery: (ownerId, query) => galleryItems({ ownerId, ...query }),
    likeness: (a, b) => imageSearch.likeness(a, b),
  }),
});

/** Whether what the owner is offered may be worded explicitly: Uncensored Models, always in single-user mode. */
const explicitFor = (ownerId?: string) =>
  !ownerId || mayUseFeature(accountAccessForId(ownerId), "uncensoredModels");
/** The account's characters, or null where it may not use Characters. */
const accountCharacters = (ownerId?: string) =>
  cardRefusal(ownerId ? activeAccount(ownerId) : undefined) ? null : listCharacters(ownerId);
// Suggestions (domain/suggestions.ts): composer ideas from taste and next steps from each result.
const suggestions = createSuggestions({
  taste,
  writer: tasteWriter,
  online: textOnline,
  explicit: explicitFor,
  item: (ownerId, jobId, itemId) =>
    (itemId ? unseenDreamItem(ownerId, itemId, jobId) : undefined) ??
    filterVisibleGallery(
      jobId
        ? galleryJobItems(jobId, ownerId)
        : [galleryItem(itemId, ownerId)].filter((item) => item !== undefined),
    ).find((item) => !itemId || item.id === itemId),
  image: async (item, upscaled) =>
    (await assistantEngine?.supportsVision(textWriter(item.ownerId)))
      ? smallImage(item, upscaled)
      : null,
  save: (item, steps) => updateGalleryJob(galleryKey(item), steps),
  preparingSteps: (item) => enricher.preparingSteps(item),
  ideas: () => flagEnabled("STUDIO_PROMPT_IDEAS"),
  draftReferences: async (ownerId, ids) => {
    if (!ids.length) return [];
    const account = ownerId ? activeAccount(ownerId) : undefined;
    const vision = await assistantEngine?.supportsVision(textWriter(ownerId));
    return Promise.all(
      ids.map(async (id) => {
        const image = vision ? await assistant.image(account, id).catch(() => null) : null;
        return image ? { image } : { caption: assistant.caption(account, id) };
      }),
    );
  },
  target: (ownerId, item, profileId) =>
    assistant.target(
      ownerId ? activeAccount(ownerId) : undefined,
      profileId ?? String(item?.settings?.profileId || ""),
      Boolean(item && profileId),
    ),
  promptWriter: textWriter,
  fixed: (kind) =>
    promptStyleStore()
      .usable(kind)
      .filter((style) => !style.custom)
      .map((style) => style.label),
});
registerSuggestionRoutes(app, {
  suggestions,
  refusal: (account) =>
    account && !mayUseFeature(account, "promptAssistant") ? promptAssistantOff : "",
});
// Dream (domain/dream.ts): idle-time results from each account's taste and resolved settings.
// It only queues work; it never places GPU workloads.
const projects = createProjects({ characters: accountCharacters, dataDir });
const chatNotes = createChatNotes({ dataDir });
const dream = createDream({
  dataDir,
  idleMinutes: (kind) =>
    dreamTimingMinutes(kind === "image" ? "imageIdleMinutes" : "videoIdleMinutes"),
  // Where Dream runs and its video length are Studio's for every account (Settings › Where Work Runs).
  overrides: () => ({ ...dreamOverrides(), ...dreamWorkSettings() }),
  limits: dreamLimits,
  store,
  taste,
  projects: (ownerId) => projects.list(ownerId),
  chats: (ownerId) => projects.chats(ownerId),
  notes: (ownerId) => chatNotes.list(ownerId),
  animateModifiers: (ownerId) => accountPreferences(ownerId).animateModifiers ?? [],
  owners: () => (multiUserEnabled ? listAccounts().map((account) => account.id) : [""]),
  // A group's Dream feature gates its routes and idle work alike.
  access: (ownerId) => {
    const account = ownerId ? (activeAccount(ownerId) ?? undefined) : undefined;
    if (ownerId && !mayUseFeature(account, "dream")) return null;
    return { account, uncensored: !account || mayUseFeature(account, "uncensoredModels") };
  },
  catalogue: async (_ownerId, account, readyOnly = true) => {
    const models = modelsForAccount((await mediaModels(false)).models, { studioAccount: account });
    const catalogue = dreamCatalogue(models);
    return {
      ...catalogue,
      profiles: readyOnly ? catalogue.profiles : models.profiles,
      preferred: defaultSides(models.profiles),
    };
  },
  cloudHeld: cloudLocalOnly,
  keepsWaitingWork: (resource) => {
    if (!resource.startsWith("worker:")) return false;
    const worker = workerById(resource.slice("worker:".length));
    return Boolean(worker && runtime?.controller.keepsWaitingWork(worker.url));
  },
  online: async (kind, backend) => {
    if (backend === "cloud") {
      const profiles = (await directCloud?.profiles().catch(() => [])) || [];
      return {
        text: (await textOnline()) ? "online" : "offline",
        media: profiles.some((profile) => profile.kind === kind && profile.ready !== false)
          ? "online"
          : "offline",
      };
    }
    const { services } = await observeServices({ allowed: [kind] });
    const reach = (state?: string) =>
      state === "offline" || state === "parked" ? state : "online";
    return {
      text: (await textOnline()) ? "online" : "offline",
      media: reach(services[kind]?.state),
    };
  },
  // One Dream job per image worker, so idle GPUs all take part; background work routes to the free one.
  slots: () =>
    Math.max(1, listWorkers().filter((worker) => worker.capabilities.includes("image")).length),
  writer: assistantEngine,
  text: textWriter,
  guide: assistant.guide,
  negative: (profile, input) => {
    const cfg = input.cfg ?? profile.defaults?.cfg;
    return filledNegative(
      assistant.guide(profile),
      { capabilities: profile.capabilities ?? {} },
      profile.capabilities?.cfg === false || typeof cfg !== "number" ? undefined : cfg,
      Array.isArray(input.loras) ? input.loras : undefined,
    );
  },
  gallery: (ownerId, query) => galleryItems({ ownerId, ...query }),
  unseenReadiness: unseenDreamReadiness,
  count: (ownerId, query) => countGalleryItems({ ownerId, ...query }),
  items: (ownerId, ids) => resultNumbers.numbered(galleryItems({ ownerId, ids })),
  visible: filterVisibleGallery,
  visibleGenerations: (ownerId, query) => visibleGenerationItems({ ownerId, ...query }),
  likeness: (a, b) => imageSearch.likeness(a, b),
  // Only the owner's own record: updateGalleryJob alone matches any account's item.
  mark: (ownerId, itemId, mark, rating) => {
    if (!galleryItem(itemId, ownerId)) throw new Error("That Dream result is unavailable.");
    updateGalleryJob(itemId, { dream: mark, rating });
  },
  rate: (ownerId, itemId, rating, teach) =>
    itemsRated(ownerId, setGalleryRatings([itemId], rating, ownerId), "", true, teach),
  remove: (ownerId, itemIds) => deleteOwnedGalleryItems(ownerId, itemIds),
  loraLibrary: (ownerId) => {
    const account = ownerId ? accountAccessForId(ownerId) : undefined;
    if (account && !mayUseFeature(account, "loras")) return null;
    return loadLoraLibrary(ownerId);
  },
  uncensoredLoras: uncensoredLoraNames,
  // As submit validation (validation.ts) would judge them: another family's LoRA is dropped.
  loraName: (name) => loraName(name, catalogueLoraInfo(name)),
  loraJob: (name) => loraJob(name, catalogueLoraInfo(name)),
  fitLoras: (profile, loras) =>
    loras.flatMap((lora) => {
      const info = catalogueLoraInfo(lora.name);
      const { min, max } = loraStrengthRange(info);
      // The LoRA picker's default for a LoRA added without a strength.
      const strength = Math.min(max, Math.max(min, lora.strength ?? loraDefaultStrength(info)));
      return info?.hidden ||
        optionalLoraIssue([lora], { [lora.name]: info }) ||
        optionalLoraPolicyIssue({ name: lora.name, strength }, info, profile)
        ? []
        : [{ ...lora, strength }];
    }),
  loraStrengths: (name, current) => loraStrengthSpread(catalogueLoraInfo(name), current),
  matchVideoLoras: (profile, prompt, avoid, names) =>
    matchVideoLoras({
      profile,
      prompt,
      avoid,
      loras: names.map((name) => ({ name, info: catalogueLoraInfo(name) })),
    }),
  loraDescription: (name) => catalogueLoraInfo(name).description,
  loraTargeted: (name) => isTargeted({ name, info: catalogueLoraInfo(name) }),
  // With the trigger words a run adds, since a concept's trigger puts its target in the shot.
  visibleLoras: async (ownerId, profile, text, negative, names) => {
    const infos = Object.fromEntries(names.map((name) => [name, catalogueLoraInfo(name)]));
    const stack = names.map((name) => ({ name, strength: 1 }));
    return (
      (
        await assistantEngine?.matchLoras({
          profile,
          prompt: withLoraTriggers(text, stack, infos),
          negative: typeof negative === "string" ? negative : undefined,
          loras: names.map((name) => ({ name, info: infos[name] })),
          limit: names.length,
          writer: textWriter(ownerId),
          signal: AbortSignal.any([stopping.signal, AbortSignal.timeout(10_000)]),
        })
      )?.loras.map(({ name }) => name) ?? []
    );
  },
  // Library imports and their Inspiration are administration, shared across Studio, so only an
  // administrator's Dream, or single-user mode's, draws on them. A saved Civitai image is listed
  // once, by its gallery copy; files that are not installed drop out where Dream fits the LoRAs to
  // the profile.
  inspiration: (account) => {
    if (account && account.role !== accountRoles.administrator) return [];
    const saved = visibleGallery({ idPrefix: "civitai:" })
      .filter((item) => item.civitai && importedImageFile(item) && item.type !== "video")
      .map((item) => ({
        prompt: item.prompt || "",
        profileId: item.settings?.profileId || "",
        loras: Array.isArray(item.settings?.loras) ? item.settings.loras : [],
      }));
    const imported = importStore()
      .list()
      .filter(
        (record) =>
          ["ready", "needs-files"].includes(record.state) && record.input?.kind !== "civitai-image",
      )
      .map((record) => ({
        prompt: record.preset?.prompt || "",
        profileId:
          record.resources?.find(
            (resource) =>
              ["checkpoint", "diffusion_model"].includes(resource.role) &&
              ["installed", "substitute"].includes(resource.status),
          )?.profileId ||
          record.suggestion?.profileId ||
          "",
        loras: (record.resources || [])
          .filter((resource) => resource.role === "lora" && resource.status === "installed")
          .map((resource) => ({
            name: resource.localName || resource.want?.file || "",
            strength: resource.strength ?? 1,
          })),
      }));
    return [...saved, ...imported].filter((item) => item.prompt.trim());
  },
  reference: (account, itemId, frame) =>
    referenceAssetForAccount(account, itemId, frame ? { frame } : undefined),
  videoDuration: async (item) => {
    const media = mediaParams(item.url);
    const file = media && mediaFile(media.filename, media.subfolder);
    if (!file) return;
    const { probeVideo } = await import("./gallery/video-previews.ts");
    return (await probeVideo(file))?.durationMs;
  },
  videoProfile: async (_ownerId, account, choice) => {
    const models = modelsForAccount((await mediaModels(false)).models, { studioAccount: account });
    const profiles = choice.extendBackend ? models.profiles : dreamCatalogue(models).profiles;
    return dreamVideoProfile(profiles, {
      ...choice,
      defaultId: defaultSides(models.profiles).video[choice.backend] || models.defaults?.videoModel,
      localRunning: models.backends?.video?.available !== false,
      localParked: models.backends?.video?.parked === true,
    });
  },
  characters: accountCharacters,
  inbox: {
    propose: (ownerId) => inbox.propose(ownerId),
    drafts: (ownerId) => inbox.drafts(ownerId),
  },
  admit: admitGeneration,
  cancel: (ownerId, jobId) => generationQueue.cancel(ownerId, jobId),
});
// Dream › Projects' Inbox (domain/inbox.ts): what Dream proposes while idle, applied once accepted.
const inbox = createInbox({
  dataDir,
  projects,
  taste,
  issues: (ownerId) => issues.read(ownerId).issues,
  writer: assistantEngine,
  text: dream.text,
  online: textOnline,
  likeness: (a, b) => imageSearch.likeness(a, b),
  dream,
  items: (ownerId, ids) => resultNumbers.numbered(galleryItems({ ownerId, ids })),
  notes: chatNotes,
});
registerDreamRoutes(app, {
  dream,
  projects,
  inbox,
  digest: createDreamDigest({
    decided: (ownerId, since) =>
      galleryItems({ ownerId, dreamState: ["kept", "discarded"], dreamDecidedSince: since }),
    taste: (ownerId) => {
      const { learnt, preferences } = taste.read(ownerId);
      const own = preferences.favourites ?? {};
      return {
        models: [...(own.models ?? []), ...learnt.models],
        loras: [...(own.loras ?? []), ...learnt.loras],
        tags: [...(own.tags ?? []), ...learnt.tags],
      };
    },
    projects: (ownerId) => projects.list(ownerId),
    exploring: (ownerId) => dream.exploring(ownerId),
    profiles: async () => (await mediaModels(false)).models.profiles || [],
    loraName: (name) => loraName(name, catalogueLoraInfo(name)),
  }),
  notes: chatNotes,
  listed: (items) => resultNumbers.numbered(items).map(listedRecord),
});
// Dream yields to idle background work, so review and captions can run before it reaches its caps.
const studioIdle = () => !store.hasOpenOwnWork();
// Gallery work (captions, image search, titles, suggested prompts, next steps) may run while busy.
// A gone or disabled account's gallery never reaches the text model.
function promptAssistantOwner(ownerId?: string) {
  if (!multiUserEnabled) return true;
  return Boolean(ownerId && accountAccessForId(ownerId)?.authenticated);
}
// Prompts and next steps written for the owner also need its group's Prompt Assistant feature.
function promptWriterOwner(ownerId?: string) {
  if (!multiUserEnabled) return true;
  return Boolean(ownerId && mayUseFeature(accountAccessForId(ownerId), "promptAssistant"));
}
// The gallery as idle work walks it (domain/idle-work.ts).
const idleItems = (since?: number, after?: Parameters<typeof galleryKey>[0], ownerId?: string) =>
  eachGalleryItem({ since, status: "done", ownerId }, after ? galleryKey(after) : undefined);
// Gallery captions (domain/captions.ts) let search match what an image shows.
const runtimeLoad = (name: string) => () => readRuntimeDocument(dataDir, name) ?? null;
const captioner = createCaptioner({
  enabled: () => flagEnabled("STUDIO_GALLERY_CAPTIONS"),
  writer: assistantEngine,
  text: textWriter,
  idle: studioIdle,
  requestsInFlight: foregroundBusy,
  allowed: promptAssistantOwner,
  items: idleItems,
  changes: galleryChangeCount,
  // Dream's pool too, so a Dream verdict's taste signal carries what the image shows.
  visible: checkGalleryMedia,
  image: smallImage,
  save: (item, caption) => updateGalleryJob(galleryKey(item), { caption }),
  enrich: (item, signal) => enricher.caption(item, signal),
  load: runtimeLoad("captions"),
  persist: (document) => writeRuntimeDocument(dataDir, "captions", document),
});
const idlePassAccess = {
  requireAdmin,
  ...(multiUserEnabled && {
    accounts: {
      own: ownerIdForRequest,
      has: (ownerId: string) => Boolean(accountAccessForId(ownerId)),
    },
  }),
};
registerIdlePassRoutes(app, "/api/gallery/captions", { work: captioner, ...idlePassAccess });
registerIdlePassRoutes(app, "/api/gallery/captions/me", {
  work: captioner,
  requireAdmin,
  owner: ownerIdForRequest,
});
// Self-review (domain/review.ts): recent Dream project results scored against their project's brief.
const selfReview = createReview({
  enabled: () => flagEnabled("STUDIO_SELF_REVIEW"),
  writer: assistantEngine,
  text: textWriter,
  idle: studioIdle,
  requestsInFlight: foregroundBusy,
  allowed: promptAssistantOwner,
  items: idleItems,
  changes: galleryChangeCount,
  visible: checkGalleryMedia,
  projects: (ownerId) => projects.list(ownerId),
  explicit: explicitFor,
  image: smallImage,
  save: (item, review) => updateGalleryJob(galleryKey(item), { review }),
});
// Image search (domain/image-search.ts): SigLIP 2 on the CPU, so search finds what images show.
const imageSearch = createImageSearch({
  enabled: () => flagEnabled("STUDIO_IMAGE_SEARCH"),
  encoder: createSiglip({ dataDir, fetch: hfFetch }),
  vectors: createImageVectors(runtimeDatabase(dataDir), siglipVersion),
  idle: studioIdle,
  requestsInFlight: foregroundBusy,
  items: idleItems,
  changes: galleryChangeCount,
  // Dream's repeat check also uses images that have not been shown in the gallery.
  visible: (item) =>
    "dream" in item && item.dream ? checkGalleryMedia(item) : checkListedGalleryMedia(item),
  image: galleryStill,
  load: runtimeLoad("image-search"),
  persist: (document) => writeRuntimeDocument(dataDir, "image-search", document),
});
registerIdlePassRoutes(app, "/api/gallery/embeddings", { work: imageSearch, ...idlePassAccess });
onGalleryFilesDeleted((items) => imageSearch.forget(items));
// The title the owner already has for the same prompt (another result of its run, Run Again).
const sameTitle = (item: { ownerId?: string; prompt?: string }) =>
  findGalleryItem({ ownerId: item.ownerId ?? "", prompt: item.prompt, titled: true })?.title;
// Gallery titles (domain/titles.ts): a few words from the prompt, shown as the item's title.
const titler = createTitler({
  enabled: () => flagEnabled("STUDIO_GALLERY_TITLES"),
  writer: assistantEngine,
  text: textWriter,
  idle: studioIdle,
  requestsInFlight: foregroundBusy,
  allowed: promptAssistantOwner,
  items: idleItems,
  titled: sameTitle,
  changes: galleryChangeCount,
  visible: (item) => visibleForResultMetadata(item, true),
  save: (item, title) => updateGalleryJob(galleryKey(item), { title }),
  load: runtimeLoad("titles"),
  persist: (document) => writeRuntimeDocument(dataDir, "titles", document),
});
registerIdlePassRoutes(app, "/api/gallery/titles", { work: titler, ...idlePassAccess });
// Suggested prompts (domain/suggested-prompts.ts) for items without one, such as uploads; Recreate uses them.
const suggester = createPromptSuggester({
  enabled: () => flagEnabled("STUDIO_SUGGESTED_PROMPTS"),
  writer: assistantEngine,
  text: textWriter,
  idle: studioIdle,
  requestsInFlight: foregroundBusy,
  allowed: promptWriterOwner,
  items: idleItems,
  changes: galleryChangeCount,
  visible: checkListedGalleryMedia,
  image: smallImage,
  save: (item, suggestedPrompt) => updateGalleryJob(galleryKey(item), { suggestedPrompt }),
  explicit: explicitFor,
});
// Completion kicks this bounded worker for steps enrich left; it retries recent results without
// walking the old gallery.
const nextSteps = createNextStepWork({
  enabled: () => Boolean(assistantEngine) && flagEnabled("STUDIO_NEXT_STEPS"),
  suggestions,
  idle: studioIdle,
  requestsInFlight: foregroundBusy,
  allowed: promptWriterOwner,
  items: (since, after, ownerId) =>
    eachGalleryItem(
      {
        ownerId,
        since: Math.max(since ?? 0, Date.now() - 24 * 60 * 60_000),
        status: "done",
        uploaded: false,
        withoutResultMenus: true,
        unlistedFirst: true,
      },
      after && galleryKey(after),
    ),
  changes: galleryChangeCount,
  visible: (item) => visibleForResultMetadata(item, true),
});
registerIdlePassRoutes(app, "/api/gallery/suggestions", { work: nextSteps, ...idlePassAccess });
// Enrich (domain/enrich.ts): one image read for the caption, title, review, suggestions and
// suggested prompt a result still needs; each task's own work above is the backfill.
const enricher = createEnricher<EnrichItem>({
  writer: assistantEngine,
  captions: captioner,
  titles: titler,
  reviews: selfReview,
  prompts: suggester,
  steps: { take: nextSteps.take, task: suggestions.enrichTask },
  titled: sameTitle,
  explicit: explicitFor,
  text: textWriter,
  image: smallImage,
  save: (item, enriched) => updateGalleryJob(galleryKey(item), { ...enriched }),
  failed: (reason) => logWarning(`Couldn't enrich a new result: ${reason}`),
});
/**
 * What a result without a prompt or caption shows, captioned now (with whatever else its read
 * still needs), for an action that works from it.
 */
async function describeNow(item: Parameters<typeof enricher.caption>[0]) {
  await enricher.caption(item, new AbortController().signal).catch(() => {
    throw new Error("Studio couldn't describe this image. Write a prompt for it in Generate.");
  });
  return galleryItem(item.id, item.ownerId)?.caption?.text || "";
}
/** New results' Background AI: one read each, then what it left to each task's own work. */
async function enrichCompleted(items: Parameters<typeof enricher.completed>[0]) {
  const done = await enricher.completed(items);
  void titler.completed(items.filter((item) => !done.get(item)?.title));
  const images = items.filter((item) => item.type === "image" && !done.get(item)?.caption);
  if (images.length) captioner.prioritiseRecent(images);
  nextSteps.prioritiseRecent(
    items.filter((item) => !hasResultMenus({ ...item, ...done.get(item) })),
  );
}

const backgroundWork = [
  generationQueue,
  dream,
  captioner,
  selfReview,
  imageSearch,
  titler,
  suggester,
  nextSteps,
];

registerUpscaleRoutes(app, {
  controller: runtime?.controller,
  loadComfyContext,
  queue: generationQueue,
  store,
});

registerJobRoutes(app, { store, queue: generationQueue });
// MCP calls Studio's routes in process (mcp/studio-requests.ts).
const mcpDomainRequest = createMcpDomainRequest({
  app,
  admit: admitGeneration,
  ownsItem,
});
registerGalleryErrorRoutes(app);

registerGalleryDeleteRoute(app, {
  // Deleting a finished Studio result teaches the taste profile that its owner passed it over.
  deleted: (req, items) => {
    const ownerId = ownerIdForRequest(req);
    taste.record(
      ownerId,
      items
        .filter(dream.tasteFilter(ownerId))
        .filter((item) => item.status === "done" && item.jobId)
        .map((item) => tasteSignal("delete", item.jobId, itemValues(item))),
    );
  },
});

registerComfyMediaRoutes(app);

const dist = path.join(projectRoot, "dist");
// An unknown API route must fail as JSON, never fall through to the app page.
app.all("/api/*splat", (_req, res) =>
  res.status(404).json({ error: "Unknown API route. If Studio was updated, restart it." }),
);

if (fs.existsSync(dist)) serveApp(app, dist);
app.use(routeErrors);

// dev.ts sets the port of Vite, which serves the page.
const devPort = process.env.STUDIO_DEV_PORT;
// A reverse proxy pools idle upstream connections (Traefik for 90 seconds) and sends the next
// request on one without checking it. Node closes idle sockets after 5 seconds by default, so a
// POST after a short pause raced that close and the proxy answered 502 (Go retries only GETs).
const server = http.createServer(app);
server.keepAliveTimeout = 120_000;
server.headersTimeout = 121_000;
server.once("error", (error) => {
  console.error(
    "code" in error && error.code === "EADDRINUSE"
      ? `\n  Port ${configuredPort} is already in use. Stop what uses it, or set another PORT.\n`
      : `\n  Studio couldn't start: ${error.message}\n`,
  );
  process.exit(1);
});
const agentSignIn = multiUserEnabled ? listenForAgentSignIn() : undefined;
await imageSearch.warm();
let warmup: ReturnType<typeof setTimeout> | undefined;
let galleryRecovery: ReturnType<typeof setTimeout> | undefined;
let jobRecovery: ReturnType<typeof setInterval> | undefined;
let stopMediaWarmup: ReturnType<typeof startMediaWarmup> | undefined;
server.listen(configuredPort, host, () => {
  const address = server.address();
  if (!address || typeof address === "string") return;
  const listening = address.port;
  boundPort = listening;
  // localhost rather than 127.0.0.1: same server, but browsers only allow passkeys
  // on a name, never on an address.
  const shownHost =
    host === "0.0.0.0" || host === "::" || host === "127.0.0.1" ? "localhost" : host;
  const pagePort = devPort || listening;
  logEvent("Studio started", { version: appVersion || "development", port: listening });
  // A container's own addresses mean nothing to whoever reads its log.
  if (process.env.NODE_ENV !== "production") {
    console.log(
      `Open http://${shownHost.includes(":") ? `[${shownHost}]` : shownHost}:${pagePort}`,
    );
    // Listening beyond this computer: say where a phone can open it.
    if (multiUserEnabled && networkListening && (host === "0.0.0.0" || host === "::"))
      for (const entry of Object.values(os.networkInterfaces()).flatMap((entries) => entries || []))
        if (entry.family === "IPv4" && !entry.internal)
          console.log(`    ➜  Network   http://${entry.address}:${pagePort}`);
  }
  if (!listWorkers().length)
    logWarning("No workers are set up yet. Set STUDIO_WORKERS or STUDIO_KUBERNETES_NAMESPACES.");
  // Tells a parent process (the server tests) where this one listens.
  process.send?.({ type: "ready", version: appVersion, url: `http://${shownHost}:${pagePort}` });
  for (const work of backgroundWork) work.start();
  jobRecovery = setInterval(() => {
    if (!foregroundBusy()) void tracked("Job recovery", recoverRunningJobs);
  }, 5000).unref();
  galleryRecovery = setTimeout(
    () =>
      recoverGalleryFromHistory()
        .catch(() => null)
        .then(() => fillVideoMetadata())
        .catch(() => null),
    1200,
  ).unref();
  stopMediaWarmup = startMediaWarmup();
  // Allow initial requests through before building the worker catalogues.
  function warmCatalogue() {
    if (foregroundBusy()) {
      warmup = setTimeout(warmCatalogue, 1000).unref();
      return;
    }
    void tracked("Catalogue warm-up", () => catalogue.mediaModels()).catch(() => {});
  }
  if (listWorkers().length) warmup = setTimeout(warmCatalogue, 1000).unref();
});

drainServer = async () => {
  const closed = new Promise<void>((resolve, reject) => {
    if (!server.listening) return resolve();
    server.close((error) => (error ? reject(error) : resolve()));
  });
  agentSignIn?.close();
  stopping.abort();
  // MCP calls waiting inline for images reply with their links instead of outliving the grace.
  mcp?.endWaits();
  for (const work of backgroundWork) work.stop();
  runtime?.stop();
  stopMediaWarmup?.();
  clearTimeout(warmup);
  clearTimeout(galleryRecovery);
  clearInterval(jobRecovery);
  server.closeIdleConnections();
  // Bound the wait for slow responses and clients still uploading a request body.
  const disconnect = setTimeout(() => server.closeAllConnections(), 2000);
  const deadline = Date.now() + 20_000;
  await Promise.all([
    closed.finally(() => clearTimeout(disconnect)),
    generationQueue.waitForSubmissions(deadline),
  ]);
  await drainRadianceImages(deadline);
  flushWorkflowPreferences();
  // The runtime database's one connection; nothing may write after this.
  store.close();
};
