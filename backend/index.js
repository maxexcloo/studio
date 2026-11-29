// First: the settings (.env), so every module below reads them.
import "./env.js";
// Then: refuses to start on data migrate-runtime has not brought current.
import "./storage-check.js";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import express from "express";
import sharp from "sharp";

import { cardKinds, characterImageIds } from "../shared/characters.ts";
import {
  isCloudProfile,
  loraDefaultStrength,
  loraName,
  loraStrengthRange,
  loraStrengthSpread,
} from "../shared/profiles.ts";
import { clientOf } from "./access.js";
import { ownerIdForRequest, recordsForRequest } from "./account-ownership.js";
import {
  accountRoles,
  mayUseFeature,
  mayUseGenerationProfile,
  promptWriter,
} from "./account-policy.js";
import { accountPreferences } from "./account-preferences.js";
import {
  accountAccessForId,
  gatewayAccountAccess,
  gatewayAdminTools,
  listAccounts,
  noteGatewayIdentity,
  verifyAccountMcpToken,
} from "./account-store.js";
import { listenForAgentSignIn } from "./agent-sign-in.js";
import { dreamVideoProfile } from "./animate-profile.js";
import { createAssistantContext } from "./assistant-context.js";
import { promptAssistantOff, registerAssistantRoutes } from "./assistant-routes.js";
import { isSlider } from "./assistant.js";
import { registerCardReferenceRoutes } from "./card-references.js";
import {
  addPickedReference,
  cardOf,
  refusal as cardRefusal,
  createCard,
  deleteCard,
  listCards,
  registerCardRoutes,
} from "./cards.js";
import { createCharacterSheets } from "./character-sheets.js";
import { configuredBackends, setParkedCheck } from "./comfy/backends.js";
import {
  comfy,
  comfyOn,
  host,
  networkListening,
  optionsFor,
  port,
  setListeningPort,
} from "./comfy/comfy.js";
import { registerComfyMediaRoutes } from "./comfy/media-routes.js";
import { cancelPrompt } from "./comfy/queue.js";
import { forgetComfyRun } from "./comfy/traces.js";
import { logEvent, logWarning } from "./crash-log.js";
import { getCustomWorkflow, loadCustomWorkflows, userWorkflowsDir } from "./custom-workflows.js";
import { appVersion, dataDir, projectRoot } from "./data-dir.js";
import { registerDeploymentRoutes } from "./deployment-routes.js";
import {
  dreamLimits,
  dreamOverrides,
  dreamTimingMinutes,
  flagEnabled,
} from "./deployment-settings.js";
import { createGenerationAdmission } from "./domain/admission.ts";
import { createCaptioner } from "./domain/captions.ts";
import { createChatNotes } from "./domain/chat-notes.ts";
import { registerCompareRoutes } from "./domain/compare.ts";
import { createDreamDigest } from "./domain/dream-digest.ts";
import { registerDreamRoutes } from "./domain/dream-routes.ts";
import { createDream } from "./domain/dream.ts";
import { createEnricher } from "./domain/enrich.ts";
import { createFaceCheck } from "./domain/face-check.ts";
import { createFaceRedo } from "./domain/face-redo.ts";
import { registerIdlePassRoutes } from "./domain/idle-work.ts";
import { createImageSearch, createImageVectors } from "./domain/image-search.ts";
import { createInbox } from "./domain/inbox.ts";
import { createIssues } from "./domain/issues.ts";
import { createProjects } from "./domain/projects.ts";
import { createReflection, registerReflectionRoutes } from "./domain/reflection.ts";
import { createReview } from "./domain/review.ts";
import { registerMaintenanceRoutes, registerQueueRoutes } from "./domain/routes.ts";
import { Store, queuePriority } from "./domain/store.ts";
import { createPromptSuggester } from "./domain/suggested-prompts.ts";
import {
  createNextStepWork,
  createSuggestions,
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
import { routeLabel, track, tracked, watchEventLoop } from "./event-loop.js";
import { registerGalleryImportRoute } from "./gallery/import.js";
import { registerLinkImportRoute } from "./gallery/links.js";
import { listedRecord, makePendingItems } from "./gallery/records.js";
import { registerRecreateRoute } from "./gallery/recreate.js";
import {
  registerGalleryDeleteRoute,
  registerGalleryErrorRoutes,
  registerGalleryHistoryRoutes,
  registerGalleryReadRoutes,
} from "./gallery/routes.js";
import {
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
  importedImageFile,
  isGalleryHidden,
  onGalleryFilesDeleted,
  outputFileSize,
  putGalleryItems,
  recordsFromComfyHistory,
  removeGalleryItems,
  resultNumbers,
  setGalleryRatings,
  unseenDreamItem,
  unseenDreamReadiness,
  updateGalleryJob,
  visibleGallery,
  visibleGenerationItems,
} from "./gallery/store.js";
import { registerVideoEditRoutes } from "./gallery/video-edits.js";
import { gatedPath } from "./gated-path.js";
import { createGenerationQueue } from "./generation-queue.js";
import { createGenerationSubmission } from "./generation-routes.js";
import { composeWorkflowPrompt } from "./graphs.js";
import { hfFetch } from "./hf-access.js";
import { compressJson, serveApp } from "./http-assets.js";
import { createJobRecovery } from "./job-recovery.js";
import { registerJobRoutes } from "./job-routes.js";
import { jobs, setTerminalJob } from "./jobs.js";
import { modelFileReferences, profileDefinitions } from "./library/file-users.js";
import { importStore } from "./library/imports.js";
import { fillVideoSizes } from "./library/library.js";
import { registerLibraryRoutes } from "./library/routes.js";
import { optionalLoraPolicyIssue } from "./lora/catalogue.js";
import {
  catalogueLoraInfo,
  familiesFromMetadata,
  loraCatalogue,
  loraInfos,
  uncensoredLoraNames,
} from "./lora/info.js";
import { recommendedNegative } from "./lora/prompts.js";
import { registerLoraRoutes } from "./lora/routes.js";
import { loadLoraLibrary } from "./lora/stacks.js";
import { registerMcpRoutes } from "./mcp/mcp.js";
import { registerChatChoiceRoutes } from "./mcp/project.js";
import { createMcpDomainRequest, resolveSignedMcpResult } from "./mcp/studio-requests.js";
import { isMediaUrl, mediaFile, mediaParams } from "./media-paths.js";
import { ingestRecords, noteIngested, removeComfyFiles } from "./media-store.js";
import { startMediaWarmup } from "./media-warmup.js";
import {
  createModelCatalogue,
  dreamCatalogue,
  modelsForAccount,
  withPreferredDefaults,
} from "./model/catalogue.js";
import { registerModelDownloadRoutes } from "./model/download-routes.js";
import { buildProfile, offlineModelResult } from "./model/models.js";
import { registerModelRoutes } from "./model/routes.js";
import {
  accountForRequest,
  multiUserEnabled,
  registerMultiUserAuthRoutes,
} from "./multi-user-auth.js";
import { enforceMultiUserRequest } from "./multi-user-gate.js";
import { galleryKey } from "./persistence/gallery-rows.ts";
import { mcpOwnership } from "./persistence/mcp-ownership.ts";
import {
  ownerDocumentName,
  readRuntimeDocument,
  runtimeDatabase,
  runtimeTransaction,
  writeRuntimeDocument,
} from "./persistence/runtime.ts";
import { registerPreferenceRoutes } from "./preference-routes.js";
import { registerPresetRoutes } from "./preset-routes.js";
import { registerProfileEditorRoutes, repointProfiles } from "./profile/editor.js";
import { draftCheckpointProfile } from "./profile/import-draft.js";
import { registerProfileRoutes } from "./profile/routes.js";
import { seedSamples } from "./profile/seed.js";
import { guideStore, profileStore } from "./profile/store.js";
import { registerPromptHistoryRoutes } from "./prompt-history-routes.js";
import { createPromptStage } from "./prompt-stage.js";
import { promptStyleStore } from "./prompt-styles.js";
import { configuredCliProxy } from "./providers/cliproxy.ts";
import { cloudHeld, configuredCloudUsage } from "./providers/cloud-usage.ts";
import { createFaces } from "./providers/faces.ts";
import { studioCloudProfiles } from "./providers/profiles.ts";
import { createSiglip, siglipVersion } from "./providers/siglip.ts";
import { workerLoads } from "./queue-eta.js";
import { drainRadianceImages } from "./radiance-jobs.js";
import { registerReferenceRoutes } from "./reference-routes.js";
import {
  animatedPhoto,
  bytesForReferenceAccount,
  galleryStill,
  publicGalleryBuffer,
  referenceAssetForAccount,
} from "./references.js";
import { hostAllowed, requestGuard } from "./request-guard.js";
import { registerResultSetRoutes, setPrompts } from "./result-sets.js";
import { adminRefusal, requireAdmin, routeErrors } from "./route-access.js";
import { registerMigrationRoutes } from "./runtime-migrations.js";
import { loadRuntime, registerRuntimeStatus } from "./runtime/bootstrap.ts";
import { servesText } from "./runtime/controller.ts";
import { createLocalText, createServicesObserver, parkedWorkers } from "./runtime/services.ts";
import { installShutdown } from "./shutdown.js";
import { registerStatusRoutes } from "./status-routes.js";
import { registerUpscaleRoutes } from "./upscale/routes.js";
import { createUsageStatistics, registerUsageStatisticsRoutes } from "./usage-statistics.ts";
import { defaultSides, dreamWorkSettings } from "./work-defaults.js";
import {
  dedicatedModelLibrary,
  installedWorkerFiles,
  refreshWorkerModels,
} from "./worker-models.js";
import {
  defaultWorker,
  defaultWorkerId,
  isRadianceWorker,
  listWorkers,
  modelLibraryWorker,
  noWorkerMessage,
  useWorkloadWorkers,
  workerById,
} from "./workers.js";
import { flushWorkflowPreferences } from "./workflow-catalogue.js";
import { registerWorkflowRoutes } from "./workflow-routes.js";

let drainServer = async () => {};
installShutdown({ drain: () => drainServer() });

watchEventLoop();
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
  res.once(
    "close",
    track(() => routeLabel(req.method, req.originalUrl)),
  );
  next();
});
// Before anything reads a body: other websites and rebound hostnames stop here (request-guard.js).
app.use(requestGuard({ network: networkListening }));
// Once per start and safe to repeat: the samples seed an empty data folder, then the catalogue
// takes in the model manifest (profile/seed.js, library/catalogue.js).
for (const [name, migrate] of [
  ["seed", () => seedSamples({ dataDir, workflowsDir: userWorkflowsDir, store: profileStore() })],
  ["catalogue", () => loraCatalogue().migrate()],
]) {
  try {
    migrate();
  } catch (error) {
    logWarning(`The ${name} store couldn't take in the older files yet: ${error.message}`);
  }
}
// GPU deployments Studio scales (runtime/bootstrap.ts); the control MCP tools and Settings › Workers drive it.
const runtime = await loadRuntime(process.env, {
  dataDir,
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
  useWorkloadWorkers(runtime.controller.workloads);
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
    ).workers,
  gatewayAdminTools,
  baseUrl: () => `http://127.0.0.1:${port}`,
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
});
app.use(express.json({ limit: "25mb" }));
const cloudProvider = configuredCliProxy();
const directCloud =
  cloudProvider &&
  studioCloudProfiles({
    provider: cloudProvider,
    workflows: loadCustomWorkflows,
    buildProfile,
    accountForOwner: accountAccessForId,
    mayUseProfile: mayUseGenerationProfile,
    composePrompt: composeWorkflowPrompt,
    reference: async (account, id) =>
      (await bytesForReferenceAccount(account || undefined, id)).buffer,
  });
// Gallery pages and model lists travel compressed to phones and tablets; this computer skips the work.
app.use(compressJson({ skip: (req) => clientOf(req).thisComputer }));
const store = new Store(runtimeDatabase(dataDir), (job) => dream.ceilingError(job));
// The media catalogue across every worker, and each worker's ComfyUI context (model/catalogue.js).
const catalogue = createModelCatalogue({ store, runtime, directCloud });
const {
  catalogueModels,
  comfyDownMessage,
  installedLoras,
  libraryInventory,
  loadComfyContext,
  mediaModels,
  presetModels,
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
      }).filter((item) => !item.url && !isRadianceWorker(workerById(item.settings?.comfyBackend))),
    job: (id) => galleryItems({ jobId: id }),
    save: putGalleryItems,
    replace: (id, outputs) => {
      forgetGalleryItems(galleryItems({ jobId: id }).filter((item) => !item.url));
      putGalleryItems(
        outputs.filter((item) => !hasGalleryItems({ named: [item.url], status: "done" })),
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
async function ingestRecoveredRecords(backend, records, promptIds = []) {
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
      ...new Set([...promptIds, ...records.map((item) => item.promptId).filter(Boolean)]),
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
function requireSignedIn(req, res, next) {
  if (!gatedPath(req.path)) return next();
  if (multiUserEnabled) return enforceMultiUserRequest(req, res, next, { accountForRequest });
  if (clientOf(req).thisComputer) return next();
  res.status(403).json({
    ok: false,
    reason: "this-computer",
    error:
      "Only this computer can open this single-user Studio. Use account mode (STUDIO_MULTI_USER=1) for other devices.",
  });
}

app.use(requireSignedIn);
const runtimeRequester = (req) =>
  req.studioAccount?.userId ? `account:${req.studioAccount.userId}` : "local";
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
const presetRoutes = registerPresetRoutes(app, { models: presetModels });
// The Library (library/routes.js): imports, their records and grades, and what is installed with its provenance.
const unique = (...lists) => [
  ...new Set(lists.flat().filter((name) => typeof name === "string" && name)),
];
/** The model files a ComfyUI node list offers, by folder. */
const installedFiles = (info) => ({
  loras: optionsFor(info, "LoraLoader", "lora_name"),
  checkpoints: optionsFor(info, "CheckpointLoaderSimple", "ckpt_name"),
  diffusion_models: unique(
    optionsFor(info, "UNETLoader", "unet_name"),
    optionsFor(info, "UnetLoaderGGUF", "unet_name"),
  ),
  text_encoders: unique(
    optionsFor(info, "CLIPLoader", "clip_name"),
    optionsFor(info, "CLIPLoaderGGUF", "clip_name"),
  ),
  vae: optionsFor(info, "VAELoader", "vae_name"),
  clip_vision: optionsFor(info, "CLIPVisionLoader", "clip_name"),
  SEEDVR2: unique(
    optionsFor(info, "SeedVR2LoadDiTModel", "model"),
    optionsFor(info, "SeedVR2LoadVAEModel", "model"),
  ),
  ultralytics_bbox: optionsFor(info, "UltralyticsDetectorProvider", "model_name")
    .filter((name) => name.startsWith("bbox/"))
    .map((name) => name.slice("bbox/".length)),
});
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
  // The Library's list: the model library's last known files at once, refreshed in the background.
  latestInstalled: async () => {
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
  },
  // Lookup says which ready profiles a link's base model fits.
  readyProfiles: async () =>
    ((await mediaModels(false)).models.profiles || []).filter(
      (profile) =>
        profile.ready !== false || profile.backendOptions?.some((option) => option.ready),
    ),
  profiles: async () =>
    ((await presetModels()).profiles || []).map((profile) => ({
      id: profile.id,
      label: profile.displayName || profile.label || profile.id,
      kind: profile.kind,
      family: profile.family || "",
      familyName: profile.familyName || "",
      model: profile.defaults?.model || profile.model || "",
    })),
  familiesOf: (name) => familiesFromMetadata({ base_model: String(name || "") }),
  gguf: async () => Boolean((await loadComfyContext(defaultWorkerId())).info?.UnetLoaderGGUF),
  // The assistant registers below; the Library asks for it only when describing an image.
  assistant: () => assistantEngine,
  repoint: async (from, to) => repointProfiles(from.file, to.file),
  references: (model, options) => modelFileReferences(model, presetModels, options),
  profileDefinitions,
});

// The node lists a profile's graphs are checked against: a ComfyUI worker's, with Radiance's nodes.
const profileObjectInfo = async (kind) => {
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
registerWorkflowRoutes(app, { loadComfyContext, profileObjectInfo });
registerProfileEditorRoutes(app, {
  objectInfo: profileObjectInfo,
  accountName: (account) => account?.userId || "",
});
// Library › Profiles: versions, revert, approve, guides and the export bundle (profile/routes.js).
registerProfileRoutes(app, {
  profiles: () => profileStore(),
  guides: () => guideStore(),
  promptStyles: () => promptStyleStore(),
  objectInfo: profileObjectInfo,
  accountName: (account) => account?.userId || "",
  accountLabel: (id) => listAccounts().find((account) => account.id === id)?.username,
  // Radiance reads a converted model's entry (studio_worker/convert.py) when its pod starts, so a
  // running one restarts; a stopped one reads it when it next starts.
  onConverted: async (by) => {
    const workload = runtime?.controller.workloads.find((item) => item.backend === "radiance");
    if (workload)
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

// The prompt assistant (assistant-routes.js): account-scoped, behind the Prompt Assistant feature,
// reading what an account may use (assistant-context.js).
const assistant = createAssistantContext({ catalogueModels, installedLoras });
// The gateway lists only running models; those of stopped workloads serving text are choices too.
const workloadModels = () =>
  (runtime?.controller.workloads || [])
    .filter((item) => servesText(item) && item.model)
    .map((item) => item.model);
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

registerGalleryReadRoutes(app, {
  store,
  near: (text) => imageSearch.near(text),
  similar: (item, strictness) => imageSearch.similar(item, strictness),
});

registerLoraRoutes(app, { installedLoras });

// Taste profiles (domain/taste.ts) learn from likes and dislikes, compare votes and iterations on a result.
// A gone or disabled account's prompts never reach the text model.
const tasteWriter = (ownerId) =>
  ownerId && !accountAccessForId(ownerId)?.authenticated ? null : assistantEngine;
/** What the owner's text work may use (account-policy.js `promptWriter`). */
const textWriter = (ownerId = "") =>
  promptWriter(ownerId ? accountAccessForId(ownerId) : undefined);
// Text takes the cloud route whenever no local text worker runs (assistant.js), so a configured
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
const itemsRated = (ownerId, items, issue = "", strict = false, teach = true) => {
  dream.rated(ownerId, items);
  if (!teach) return;
  const contributes = dream.tasteFilter(ownerId);
  const ratings = items.filter(contributes);
  const liked = ratings.filter((item) => item.rating === "liked");
  const undone = { liked: "unlike", disliked: "undislike" };
  const done = { liked: "like", disliked: issue ? "report" : "dislike" };
  taste.record(
    ownerId,
    [
      ...ratings.flatMap((item) =>
        [undone[item.was], done[item.rating]].filter(Boolean).map((kind) => ({
          ...tasteSignal(kind, item.jobId, itemValues(item)),
          ...(kind === "report" && { issue }),
        })),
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
// A manual or chat iteration teaches taste.
// Animating one of the account's photos, from the app or MCP but not Dream, likes that photo.
const jobAdmitted = (job) => {
  if (job.priority !== queuePriority.dream && (job.parentJobId || job.parentItemId))
    taste.record(job.ownerId, [tasteSignal("iterate", job.id, job.input)]);
  const photo = job.priority === queuePriority.dream ? null : animatedPhoto(job);
  if (photo) itemsRated(job.ownerId, setGalleryRatings([photo.id], "liked", job.ownerId));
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
    logWarning(`Couldn't prune expired usage statistics: ${error.message}`);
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
registerLinkImportRoute(app, {
  importLink: libraryRoutes.importLink,
  uploaded: (item) => void imageSearch.completed([item]),
});

registerDeploymentRoutes(app, { assistantEngine, mediaModels, unavailableModels, workloadModels });

const generationRoutes = createGenerationSubmission({
  store,
  loadComfyContext,
  mediaModels,
  comfyDownMessage,
  prompting: assistant.guide,
});

const resultItem = (ownerId, id) => {
  const item = galleryItem(id, ownerId);
  return item && !isGalleryHidden(item) ? item : undefined;
};

// The queue's writing stage (prompt-stage.js): prompts the assistant writes for a generation.
const promptStage = createPromptStage({
  engine: assistantEngine,
  account: (ownerId) => {
    const account = ownerId ? accountAccessForId(ownerId) : undefined;
    return ownerId && !account?.authenticated ? null : account;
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
// The generation queue (generation-queue.js): local workers, the direct cloud and upscales.
const queueRuntime = createGenerationQueue({
  assistantEngine,
  catalogue,
  cloudProvider,
  completed: (items) => {
    void enrichCompleted(items);
    void imageSearch.completed(items);
    void faceCheck.completed(items);
    void characterSheets.completed(items);
    if (items.some((item) => item.dream)) dream.wake();
  },
  directCloud,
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
  separateRuns: (input) => {
    const workflow = getCustomWorkflow(input.profileId, input.profileBackend);
    return input.kind === "image" && Boolean(workflow) && !workflow.controls?.count;
  },
  admitted: jobAdmitted,
});
// Make Sheet (character-sheets.js): a character's design sheet, cut into its views once made.
const characterSheets = createCharacterSheets({
  admit: admitGeneration,
  profiles: (account) => assistant.profiles({ studioAccount: account }),
  account: (ownerId) => {
    if (!multiUserEnabled) return undefined;
    const account = ownerId ? accountAccessForId(ownerId) : null;
    return account?.authenticated ? account : null;
  },
});
characterSheets.register(app);
app.post("/api/generate", async (req, res) => {
  const result = await admitGeneration(req.body || {}, req.studioAccount);
  res.status(result.status).json(result.payload);
});
registerQueueRoutes(app, {
  store,
  queue: generationQueue,
  admit: admitGeneration,
  media: (ownerId, jobId) =>
    galleryJobItems(jobId)
      .filter((item) => (item.ownerId || "") === ownerId && !isGalleryHidden(item))
      .map(listedRecord),
  ownsItem: (ownerId, id) => {
    const item = galleryItem(id);
    return Boolean(item && (item.ownerId || "") === ownerId && !isGalleryHidden(item));
  },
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
const comparisons = registerCompareRoutes(app, {
  store,
  admit: admitGeneration,
  cancel: (ownerId, jobId) => generationQueue.cancel(ownerId, jobId),
  read: () => readRuntimeDocument(dataDir, "comparisons") ?? [],
  write: (records) => writeRuntimeDocument(dataDir, "comparisons", records),
  ratings: (ownerId) =>
    readRuntimeDocument(dataDir, ownerDocumentName("comparison-ratings", ownerId)) ?? {},
  rate: (ownerId, id, rating) =>
    runtimeTransaction(dataDir, () => {
      const name = ownerDocumentName("comparison-ratings", ownerId);
      const ratings = readRuntimeDocument(dataDir, name) ?? {};
      if (rating === null) delete ratings[id];
      else ratings[id] = rating;
      writeRuntimeDocument(dataDir, name, ratings);
    }),
  gallery: (req, { jobIds = [], itemIds = [], unseenSourceId }) => {
    // A dislike hides a variant from the gallery but not from its comparison.
    const items = visibleGallery({ jobIds }, { disliked: true }).concat(
      visibleGallery({ ids: itemIds }, { disliked: true }).filter(
        (item) => !jobIds.includes(item.jobId),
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
    const cut = sides.length === max && sides.at(-1).dream.pair.id;
    return sides.filter((item) => hasGalleryMedia(item) && item.dream.pair.id !== cut);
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
    inbox.picked(ownerId, projectId, axis, choice, by),
  card: (ownerId, comparisonId) => {
    const found = cardOf(ownerId, comparisonId);
    if (!found) return null;
    const { kind, card, view } = found;
    return { kind, id: card.id, name: card.name, ...(view ? { view } : {}) };
  },
  pickedReference: (ownerId, comparisonId, itemId) => {
    try {
      addPickedReference(ownerId, comparisonId, itemId);
    } catch (error) {
      logWarning(`Generate References: the pick of ${comparisonId} was not kept: ${error.message}`);
    }
  },
});
registerCardReferenceRoutes(app, {
  profiles: (account) => assistant.profiles({ studioAccount: account }),
  queue: comparisons.queue,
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
  request: (jobId) => mcpRecords.prompt(jobId)?.request || "",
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
const explicitFor = (ownerId) =>
  !ownerId || mayUseFeature(accountAccessForId(ownerId), "uncensoredModels");
/** The account's cards of each kind, or null where it may not use Characters. */
const accountCards = (ownerId) => {
  if (cardRefusal(ownerId ? accountAccessForId(ownerId) : undefined)) return null;
  return Object.fromEntries(Object.keys(cardKinds).map((kind) => [kind, listCards(kind, ownerId)]));
};
// Suggestions (domain/suggestions.ts): composer ideas and viewer next steps from taste.
const suggestions = createSuggestions({
  taste,
  writer: tasteWriter,
  online: textOnline,
  explicit: explicitFor,
  cards: accountCards,
  item: (ownerId, jobId, itemId) =>
    (itemId ? unseenDreamItem(ownerId, itemId, jobId) : undefined) ??
    filterVisibleGallery(
      jobId ? galleryJobItems(jobId, ownerId) : [galleryItem(itemId, ownerId)].filter(Boolean),
    ).find((item) => !itemId || item.id === itemId),
  image: async (item, upscaled) =>
    (await assistantEngine?.supportsVision(textWriter(item.ownerId)))
      ? smallImage(item, upscaled)
      : null,
  save: (item, field, steps) => updateGalleryJob(galleryKey(item), { [field]: steps }),
  ideas: () => flagEnabled("STUDIO_PROMPT_IDEAS"),
  nextSteps: () => flagEnabled("STUDIO_NEXT_STEPS"),
  draftReferences: async (ownerId, ids) => {
    if (!ids.length) return [];
    const account = ownerId ? accountAccessForId(ownerId) : undefined;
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
      ownerId ? accountAccessForId(ownerId) : undefined,
      profileId ?? (item?.settings?.profileId || ""),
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
  refusal: (req) =>
    req.studioAccount && !mayUseFeature(req.studioAccount, "promptAssistant")
      ? promptAssistantOff
      : "",
});
// Dream (domain/dream.ts): idle-time results from each account's taste and resolved settings.
// It only queues work; it never places GPU workloads.
const projects = createProjects({ cards: accountCards, dataDir });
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
  owners: () => (multiUserEnabled ? listAccounts().map((account) => account.id) : [""]),
  // A group's Dream feature gates its routes and idle work alike.
  access: (ownerId) => {
    const account = ownerId ? accountAccessForId(ownerId) : undefined;
    if (ownerId && !mayUseFeature(account, "dream")) return null;
    return { account, uncensored: !account || mayUseFeature(account, "uncensoredModels") };
  },
  catalogue: async (_ownerId, account) => {
    const models = modelsForAccount((await mediaModels(false)).models, { studioAccount: account });
    return { ...dreamCatalogue(models), preferred: defaultSides(models.profiles) };
  },
  cloudHeld: cloudLocalOnly,
  returnsAfterSwap: (resource) => {
    if (!resource.startsWith("worker:")) return false;
    const worker = workerById(resource.slice("worker:".length));
    return Boolean(worker && runtime?.controller.returnsAfterSwap(worker.url));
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
    const reach = (state) => (["offline", "parked"].includes(state) ? state : "online");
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
  // As submit validation (validation.js) recommends it.
  negative: (profile, input) =>
    recommendedNegative(assistant.guide(profile), {
      cfg: profile.capabilities?.cfg === false ? undefined : (input.cfg ?? profile.defaults?.cfg),
      takesNegative: profile.capabilities?.negativePrompt !== false,
      stack: input.loras || [],
      infos: Object.fromEntries(
        (input.loras || []).map(({ name }) => [name, catalogueLoraInfo(name)]),
      ),
    }),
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
  // As submit validation (validation.js) would judge them: another family's LoRA is dropped.
  loraName: (name) => loraName(name, catalogueLoraInfo(name)),
  fitLoras: (profile, loras) =>
    loras.flatMap((lora) => {
      const info = catalogueLoraInfo(lora.name);
      const { min, max } = loraStrengthRange(info);
      // The LoRA picker's default for a LoRA added without a strength.
      const strength = Math.min(max, Math.max(min, lora.strength ?? loraDefaultStrength(info)));
      return info?.hidden || optionalLoraPolicyIssue({ name: lora.name, strength }, info, profile)
        ? []
        : [{ ...lora, strength }];
    }),
  loraStrengths: (name, current) => loraStrengthSpread(catalogueLoraInfo(name), current),
  loraSlider: (name) => isSlider({ name, info: catalogueLoraInfo(name) }),
  visibleSliders: async (ownerId, profile, caption, negative, names) =>
    (
      await assistantEngine?.matchLoras({
        profile,
        prompt: caption,
        negative,
        loras: names.map((name) => ({ name, info: catalogueLoraInfo(name) })),
        limit: names.length,
        writer: textWriter(ownerId),
        signal: AbortSignal.any([stopping.signal, AbortSignal.timeout(10_000)]),
      })
    )?.loras.map(({ name }) => name) ?? [],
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
        loras: item.settings?.loras || [],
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
    const { probeVideo } = await import("./video-previews.js");
    return (await probeVideo(file))?.durationMs;
  },
  videoProfile: async (_ownerId, account, choice) => {
    const models = modelsForAccount((await mediaModels(false)).models, { studioAccount: account });
    return dreamVideoProfile(dreamCatalogue(models).profiles, {
      ...choice,
      defaultId: defaultSides(models.profiles).video[choice.backend] || models.defaults?.videoModel,
      localRunning: models.backends?.video?.available !== false,
      localParked: models.backends?.video?.parked === true,
    });
  },
  cards: accountCards,
  inbox: {
    propose: (ownerId, account) => inbox.propose(ownerId, account),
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
  cards: accountCards,
  createCard,
  deleteCard,
  reference: (account, itemId) => referenceAssetForAccount(account, itemId),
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
      return Object.fromEntries(
        ["models", "loras", "tags"].map((kind) => [kind, [...(own[kind] ?? []), ...learnt[kind]]]),
      );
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
const galleryIdle = () => flagEnabled("STUDIO_GALLERY_WHILE_BUSY") || studioIdle();
// A gone or disabled account's gallery never reaches the text model.
function promptAssistantOwner(ownerId) {
  if (!multiUserEnabled) return true;
  return Boolean(ownerId && accountAccessForId(ownerId)?.authenticated);
}
// Prompts and next steps written for the owner also need its group's Prompt Assistant feature.
function promptWriterOwner(ownerId) {
  if (!multiUserEnabled) return true;
  return Boolean(ownerId && mayUseFeature(accountAccessForId(ownerId), "promptAssistant"));
}
/** A small (≤512 px) JPEG of a gallery image (a video's first frame) for the text model. */
async function smallImage(item, upscaled = false) {
  const version = upscaled ? item.upscale : undefined;
  if (upscaled && (version?.status !== "done" || !version.url)) return null;
  const buffer = version
    ? (
        await publicGalleryBuffer({
          id: version.url,
          url: version.url,
          outputName: version.outputName,
        })
      ).buffer
    : await galleryStill(item);
  const data = await sharp(buffer)
    .rotate()
    .resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();
  return { mime: "image/jpeg", data: data.toString("base64") };
}
// The gallery as idle work walks it (domain/idle-work.ts).
const idleItems = (since, after, ownerId) =>
  eachGalleryItem({ since, status: "done", ownerId }, after && galleryKey(after));
// Gallery captions (domain/captions.ts) let search match what an image shows.
const runtimeLoad = (name) => () => readRuntimeDocument(dataDir, name) ?? null;
const captioner = createCaptioner({
  enabled: () => flagEnabled("STUDIO_GALLERY_CAPTIONS"),
  writer: assistantEngine,
  text: textWriter,
  idle: galleryIdle,
  allowed: promptAssistantOwner,
  items: idleItems,
  changes: galleryChangeCount,
  // Dream's pool too, so a Dream verdict's taste signal carries what the image shows.
  visible: hasGalleryMedia,
  image: smallImage,
  save: (item, caption) => updateGalleryJob(galleryKey(item), { caption }),
  enrich: (item, signal) => enricher.caption(item, signal),
  load: runtimeLoad("captions"),
  persist: (document) => writeRuntimeDocument(dataDir, "captions", document),
});
registerIdlePassRoutes(app, "/api/gallery/captions", { work: captioner, requireAdmin });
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
  idle: galleryIdle,
  allowed: promptAssistantOwner,
  items: idleItems,
  changes: galleryChangeCount,
  visible: hasGalleryMedia,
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
  idle: galleryIdle,
  items: idleItems,
  changes: galleryChangeCount,
  // Dream's repeat check also uses images that have not been shown in the gallery.
  visible: (item) => (item.dream ? hasGalleryMedia(item) : filterVisibleGallery([item]).length > 0),
  image: galleryStill,
  load: runtimeLoad("image-search"),
  persist: (document) => writeRuntimeDocument(dataDir, "image-search", document),
});
registerIdlePassRoutes(app, "/api/gallery/embeddings", { work: imageSearch, requireAdmin });
// Face check (domain/face-check.ts): results made with a character, compared by face with its image.
const faceCheck = createFaceCheck({
  enabled: () => flagEnabled("STUDIO_FACE_CHECK"),
  // Studio's Hugging Face fetch (mirror, token and proxy) only for Hugging Face; GitHub plainly.
  faces: createFaces({
    dataDir,
    fetch: (url, init) =>
      url.startsWith("https://huggingface.co/") ? hfFetch(url, init) : fetch(url, init),
  }),
  idle: galleryIdle,
  items: idleItems,
  changes: galleryChangeCount,
  visible: (item) => filterVisibleGallery([item]).length > 0,
  characters: (ownerId) =>
    listCards("characters", ownerId).map((card) => ({
      id: card.id,
      referenceIds: characterImageIds(card),
    })),
  image: galleryStill,
  reference: async (ownerId, assetId) =>
    (await bytesForReferenceAccount(ownerId ? { userId: ownerId } : undefined, assetId)).buffer,
  save: (item, identity) => {
    updateGalleryJob(galleryKey(item), { identity });
    if (identity.drifted) void faceRedo(item, identity);
  },
  load: runtimeLoad("face-check"),
  persist: (document) => writeRuntimeDocument(dataDir, "face-check", document),
});
registerIdlePassRoutes(app, "/api/gallery/faces", { work: faceCheck, requireAdmin });
// Face redo (domain/face-redo.ts): a drifted result made with a character runs once more, new seed.
const faceRedo = createFaceRedo({
  enabled: () => flagEnabled("STUDIO_FACE_REDO"),
  account: (ownerId) => {
    if (!multiUserEnabled) return undefined;
    const account = ownerId ? accountAccessForId(ownerId) : null;
    return account?.authenticated ? account : null;
  },
  job: (ownerId, jobId) => store.job(ownerId, jobId),
  sessionJobs: (ownerId, sessionId) => store.jobs(ownerId, sessionId),
  admit: admitGeneration,
});
onGalleryFilesDeleted((items) => imageSearch.forget(items));
// The title the owner already has for the same prompt (another result of its run, Run Again).
const sameTitle = (item) =>
  findGalleryItem({ ownerId: item.ownerId ?? "", prompt: item.prompt, titled: true })?.title;
// Gallery titles (domain/titles.ts): a few words from the prompt, shown as the item's title.
const titler = createTitler({
  enabled: () => flagEnabled("STUDIO_GALLERY_TITLES"),
  writer: assistantEngine,
  text: textWriter,
  idle: galleryIdle,
  allowed: promptAssistantOwner,
  items: idleItems,
  titled: sameTitle,
  changes: galleryChangeCount,
  visible: (item) => filterVisibleGallery([item]).length > 0,
  save: (item, title) => updateGalleryJob(galleryKey(item), { title }),
});
// Suggested prompts (domain/suggested-prompts.ts) for items without one, such as uploads; Recreate uses them.
const suggester = createPromptSuggester({
  enabled: () => flagEnabled("STUDIO_SUGGESTED_PROMPTS"),
  writer: assistantEngine,
  text: textWriter,
  idle: galleryIdle,
  allowed: promptWriterOwner,
  items: idleItems,
  changes: galleryChangeCount,
  visible: (item) => filterVisibleGallery([item]).length > 0,
  image: smallImage,
  save: (item, suggestedPrompt) => updateGalleryJob(galleryKey(item), { suggestedPrompt }),
  explicit: explicitFor,
});
// Completion kicks this bounded worker for steps enrich left; it retries recent results without
// walking the old gallery.
const nextSteps = createNextStepWork({
  enabled: () => Boolean(assistantEngine) && flagEnabled("STUDIO_NEXT_STEPS"),
  suggestions,
  idle: galleryIdle,
  allowed: promptWriterOwner,
  items: (since, after) =>
    eachGalleryItem(
      {
        since: Math.max(since ?? 0, Date.now() - 24 * 60 * 60_000),
        status: "done",
        uploaded: false,
        unlistedFirst: true,
      },
      after && galleryKey(after),
    ),
  changes: galleryChangeCount,
  visible: (item) =>
    item.dream?.state === "unseen"
      ? Boolean(item.url && hasGalleryMedia(item))
      : filterVisibleGallery([item]).length > 0,
});
// Enrich (domain/enrich.ts): one image read for the caption, title, review, next steps and
// suggested prompt a result still needs; each task's own work above is the backfill.
const enricher = createEnricher({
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
  save: (item, enriched) => updateGalleryJob(galleryKey(item), enriched),
  failed: (reason) => logWarning(`Couldn't enrich a new result: ${reason}`),
});
/**
 * What a result without a prompt or caption shows, captioned now (with whatever else its read
 * still needs), for an action that works from it.
 */
async function describeNow(item) {
  await enricher.caption(item, new AbortController().signal).catch(() => {
    throw new Error("Studio couldn't describe this image. Write a prompt for it in Generate.");
  });
  return galleryItem(item.id, item.ownerId)?.caption?.text || "";
}
/** New results' Background AI: one read each, then what it left to each task's own work. */
async function enrichCompleted(items) {
  const done = await enricher.completed(items);
  void titler.completed(items.filter((item) => !done.get(item)?.title));
  const images = items.filter((item) => item.type === "image" && !done.get(item)?.caption);
  if (images.length) captioner.prioritiseRecent(images);
  nextSteps.prioritiseRecent(items.filter((item) => !done.get(item)?.nextSteps));
}

const backgroundWork = [
  generationQueue,
  dream,
  captioner,
  selfReview,
  imageSearch,
  faceCheck,
  titler,
  suggester,
  nextSteps,
];

registerUpscaleRoutes(app, {
  loadComfyContext,
  queue: generationQueue,
  store,
});

registerJobRoutes(app, { store, queue: generationQueue });
// MCP calls Studio's routes in process (mcp/studio-requests.js).
const mcpDomainRequest = createMcpDomainRequest({
  app,
  admit: admitGeneration,
  ownsItem: (ownerId, id) => {
    const item = galleryItem(id);
    return Boolean(item && (item.ownerId || "") === ownerId && !isGalleryHidden(item));
  },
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
  res
    .status(404)
    .json({ ok: false, error: "Unknown API route. If Studio was updated, restart it." }),
);

if (fs.existsSync(dist)) serveApp(app, dist);
app.use(routeErrors);

// dev.mjs sets the port of Vite, which serves the page.
const devPort = process.env.STUDIO_DEV_PORT;
// A reverse proxy pools idle upstream connections (Traefik for 90 seconds) and sends the next
// request on one without checking it. Node closes idle sockets after 5 seconds by default, so a
// POST after a short pause raced that close and the proxy answered 502 (Go retries only GETs).
const server = http.createServer(app);
server.keepAliveTimeout = 120_000;
server.headersTimeout = 121_000;
server.once("error", (error) => {
  console.error(
    error.code === "EADDRINUSE"
      ? `\n  Port ${port} is already in use. Stop what uses it, or set another PORT.\n`
      : `\n  Studio couldn't start: ${error.message}\n`,
  );
  process.exit(1);
});
const agentSignIn = multiUserEnabled ? listenForAgentSignIn() : undefined;
let warmup;
let galleryRecovery;
let jobRecovery;
let stopMediaWarmup;
server.listen(Number(port), host, () => {
  const listening = server.address().port;
  // Phone links in Settings use the bound address.
  setListeningPort(listening);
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
  void (async () => {
    // No workers is a setup of its own: say so.
    if (!listWorkers().length) {
      logWarning("No workers are set up yet. Set STUDIO_WORKERS or STUDIO_KUBERNETES_NAMESPACES.");
      return;
    }
    // Starting before ComfyUI is fine, but say so instead of leaving people to guess.
    const comfyUrl = defaultWorker()?.url || "";
    const answering = await fetch(`${comfyUrl}/system_stats`, {
      signal: AbortSignal.timeout(3000),
    }).then(
      (response) => response.ok,
      () => false,
    );
    if (!answering)
      logWarning(`ComfyUI isn't answering at ${comfyUrl} yet. The studio connects once it starts.`);
  })().catch(() => {});
  // Tells a parent process (the server tests) where this one listens.
  process.send?.({ type: "ready", version: appVersion, url: `http://${shownHost}:${pagePort}` });
  for (const work of backgroundWork) work.start();
  jobRecovery = setInterval(() => void tracked("Job recovery", recoverRunningJobs), 5000).unref();
  galleryRecovery = setTimeout(
    () =>
      recoverGalleryFromHistory()
        .catch(() => null)
        // Videos imported before their size was read get it now.
        .then(() => fillVideoSizes())
        .catch(() => null),
    1200,
  ).unref();
  stopMediaWarmup = startMediaWarmup();
  // Allow initial requests through before building the worker catalogues.
  if (listWorkers().length)
    warmup = setTimeout(
      () => void tracked("Catalogue warm-up", () => catalogue.mediaModels()).catch(() => {}),
      1000,
    ).unref();
});

drainServer = async () => {
  const closed = new Promise((resolve, reject) => {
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
